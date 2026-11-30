import createCore, {
  OcgDuelMode,
  OcgLocation,
  OcgMessageType as M,
  OcgPosition,
  OcgProcessResult,
  OcgQueryFlags,
  type OcgQueryFlags as QueryFlags,
  OcgResponseType as R,
  type OcgCoreSync,
  type OcgDuelHandle,
  type OcgMessage,
  type OcgNewCardInfo,
  type OcgResponse,
} from 'ocgcore-wasm';
import { freePlaces } from './ai';
import { aiContext } from './ai-context';
import { buildDuel, Recorder, SearchAI, type Recipe } from './search';
import { describe, parseCards, toCoreCard, type Card } from './cards';
import type { Board, BoardCard, ChainMode, Deck, DuelEvent, FromWorker, LogLine, Side, Speed, Spot, ToWorker } from './protocol';

/**
 * Runs one duel: EDOPro's engine (ygopro-core, compiled to WebAssembly) with the official card scripts, the greedy AI
 * for one player, and the human's choices passed in from the page. Everything stays on this device.
 */
let lib: OcgCoreSync | null = null;
let cards: Map<number, Card> = new Map();
let scripts: Record<string, string> = {};
let handle: OcgDuelHandle | null = null;
let ai: SearchAI | null = null;
/** Every answer given in this duel, in order (the AI replays them in its private copies). */
let recorder: Recorder | null = null;
/** The engine's latest "select a card to …" hint for the AI, which tells it why it is picking. */
let aiHint: number | null = null;
let human: 0 | 1 = 0;
let turnPlayer = 0;
let turn = 0;
let phase = 0;
let lp: [number, number] = [8000, 8000];
let pending: OcgMessage | null = null;
let log: LogLine[] = [];
let events: DuelEvent[] = [];
let chainMode: ChainMode = 'auto';
let speed: Speed = 'normal';
/** The chain being built: each link's card and controller, for the log and for Auto chain prompts. */
let chain: { code: number; controller: number }[] = [];
/** The AI did something since the human last had a chance to respond (for Auto chain prompts). */
/** Something new happened (a summon, Set, activation or attack, by either player) since the human was last asked. */
let fresh = false;
/** A new phase began since the human last had a chance to act (each phase start is a chance, as in a real duel). */
let phaseFresh = false;

const post = (m: FromWorker) => postMessage(m);
/** The question the human has been asked and not yet answered; an answer is only taken while there is one. */
let waiting: Extract<FromWorker, { kind: 'prompt' }> | null = null;
/** The engine is working (between an answer and the next question). */
let busy = false;
const name = (code: number) => (code ? (cards.get(code)?.name ?? `Card ${code}`) : 'a face-down card');
const who = (player: number): LogLine['who'] => (player === human ? 'you' : 'ai');
const subject = (player: number) => (player === human ? 'You' : 'The AI');
const spot = (c: { controller: number; location: number; sequence: number }): Spot => ({ side: c.controller === human ? 0 : 1, location: c.location, sequence: c.sequence });
const say = (text: string, w: LogLine['who'], kind: LogLine['kind']) => log.push({ text, who: w, kind });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BEAT: Record<Speed, number> = { normal: 650, fast: 220, instant: 0 };

/** Why a card moved, from the engine's reason bits (the same values EDOPro uses). */
const REASON = { DESTROY: 0x1, RELEASE: 0x2, MATERIAL: 0x8, BATTLE: 0x20, EFFECT: 0x40, COST: 0x80, DISCARD: 0x4000, RETURN: 0x20000, DRAW: 0x2000000 } as const;
const PHASE_NAME: Record<number, string> = { 1: 'Draw Phase', 2: 'Standby Phase', 4: 'Main Phase 1', 8: 'Battle Phase', 256: 'Main Phase 2', 512: 'End Phase' };

async function loadData(base: string) {
  if (lib) return;
  post({ kind: 'loading', what: 'the duel engine' });
  const core = createCore({ sync: true });
  post({ kind: 'loading', what: 'card data' });
  const [rows, s] = await Promise.all([
    fetch(`${base}data/cards.json`).then((r) => r.json()),
    fetch(`${base}data/scripts.json`).then((r) => r.json()),
  ]);
  cards = parseCards(rows);
  scripts = s;
  lib = await core;
}

const QUERY = (OcgQueryFlags.CODE | OcgQueryFlags.POSITION | OcgQueryFlags.ATTACK | OcgQueryFlags.DEFENSE | OcgQueryFlags.OVERLAY_CARD) as QueryFlags;

function board(): Board {
  const side = (p: 0 | 1): Side => {
    const q = (location: OcgLocation) => lib!.duelQueryLocation(handle!, { flags: QUERY, controller: p, location });
    const mine = p === human;
    const seen = (c: ReturnType<typeof q>[number], hidden: boolean): BoardCard | null =>
      c
        ? {
            code: hidden ? 0 : (c.code ?? 0),
            position: c.position ?? OcgPosition.FACEUP_ATTACK,
            atk: c.attack,
            def: c.defense,
            overlays: c.overlayCards?.length || undefined,
          }
        : null;
    const facedown = (c: ReturnType<typeof q>[number]) => !!c && ((c.position ?? 0) & OcgPosition.FACEDOWN) !== 0;
    const list = (location: OcgLocation, hidden: (c: ReturnType<typeof q>[number]) => boolean) =>
      q(location)
        .map((c) => seen(c, hidden(c)))
        .filter((c): c is BoardCard => !!c);
    return {
      lp: lp[p],
      hand: list(OcgLocation.HAND, () => !mine),
      monsters: q(OcgLocation.MZONE).slice(0, 7).map((c) => seen(c, !mine && facedown(c))),
      spells: q(OcgLocation.SZONE).slice(0, 6).map((c) => seen(c, !mine && facedown(c))),
      gy: list(OcgLocation.GRAVE, () => false),
      banished: list(OcgLocation.REMOVED, (c) => facedown(c) && !mine),
      extra: list(OcgLocation.EXTRA, () => !mine),
      deck: lib!.duelQueryCount(handle!, p, OcgLocation.DECK),
    };
  };
  return { sides: [side(human), side((1 - human) as 0 | 1)], turn, turnPlayer: turnPlayer === human ? 0 : 1, phase };
}

/** The code of the card at a place right now (0 if none or hidden), for naming cards in the log. */
function codeAt(c: { controller: number; location: number; sequence: number }): number {
  try {
    return lib!.duelQuery(handle!, { flags: OcgQueryFlags.CODE as QueryFlags, controller: c.controller as 0 | 1, location: c.location as OcgLocation, sequence: c.sequence, overlaySequence: 0 })?.code ?? 0;
  } catch {
    return 0;
  }
}

/** Where a card went and why, as a log line; null for moves the log doesn't need (draws, summons, sets). */
function narrateMove(m: Extract<OcgMessage, { type: M.MOVE }>): string | null {
  const { from, to, reason } = m;
  if (reason & REASON.DRAW) return null;
  if (from.location === to.location && from.controller === to.controller) return null;
  const owner = to.controller;
  const visible = m.card && !(to.position & OcgPosition.FACEDOWN && owner !== human && to.location !== OcgLocation.GRAVE);
  const card = visible ? name(m.card) : 'a card';
  const by = reason & REASON.COST ? ' as a cost' : '';
  if (to.location & OcgLocation.OVERLAY) return `${card} was attached as Xyz Material`;
  switch (to.location) {
    case OcgLocation.GRAVE:
      if (reason & REASON.DESTROY) return `${card} was destroyed${reason & REASON.BATTLE ? ' by battle' : ''}`;
      if (reason & REASON.DISCARD) return `${card} was discarded${by}`;
      if (reason & REASON.RELEASE) return `${card} was Tributed${by}`;
      if (reason & REASON.MATERIAL) return `${card} was used as material`;
      return `${card} was sent to the GY${by}`;
    case OcgLocation.REMOVED:
      return `${card} was banished${to.position & OcgPosition.FACEDOWN ? ' face-down' : ''}${by}`;
    case OcgLocation.HAND:
      if (from.location === OcgLocation.DECK) return `${subject(owner)} added ${card} from the Deck to the hand`;
      if (from.location === OcgLocation.GRAVE) return `${subject(owner)} added ${card} from the GY to the hand`;
      if (from.location === OcgLocation.REMOVED) return `${subject(owner)} added banished ${card} to the hand`;
      return `${card} returned to the hand`;
    case OcgLocation.DECK:
      return `${card} was returned to the Deck`;
    case OcgLocation.EXTRA:
      return `${card} returned to the Extra Deck`;
    default:
      if (from.location === OcgLocation.GRAVE && (to.location === OcgLocation.SZONE || to.location === OcgLocation.MZONE)) return `${card} left the GY for the field`;
      return null;
  }
}

/** Log lines and page events for one engine message. */
function narrate(m: OcgMessage) {
  switch (m.type) {
    case M.NEW_TURN:
      say(`Turn ${turn}: ${m.player === human ? 'your' : 'the AI’s'} turn`, 'duel', 'turn');
      events.push({ t: 'turn', mine: m.player === human, n: turn });
      return;
    case M.NEW_PHASE:
      if (PHASE_NAME[m.phase]) say(PHASE_NAME[m.phase], 'duel', 'phase');
      events.push({ t: 'phase', phase: m.phase });
      return;
    case M.SUMMONING:
      return say(`${subject(m.controller)} Normal Summoned ${name(m.code)}`, who(m.controller), 'summon');
    case M.SPSUMMONING:
      return say(`${subject(m.controller)} Special Summoned ${name(m.code)}`, who(m.controller), 'summon');
    case M.FLIPSUMMONING:
      return say(`${subject(m.controller)} Flip Summoned ${name(m.code)}`, who(m.controller), 'summon');
    case M.SET:
      return say(m.controller === human ? `You Set ${name(m.code)}` : 'The AI Set a card', who(m.controller), 'summon');
    case M.CHAINING: {
      chain.push({ code: m.code, controller: m.controller });
      const text = describe(cards, m.description);
      say(`Chain Link ${m.chain_size}: ${subject(m.controller)} activated ${name(m.code)} — ${text}`, who(m.controller), 'chain');
      events.push({ t: 'chain', link: m.chain_size, code: m.code, mine: m.controller === human, at: spot(m), text });
      return;
    }
    case M.CHAIN_SOLVING: {
      const link = chain[m.chain_size - 1];
      say(`Chain Link ${m.chain_size} resolves: ${link ? name(link.code) : 'effect'}`, link ? who(link.controller) : 'duel', 'resolve');
      events.push({ t: 'solving', link: m.chain_size });
      return;
    }
    case M.CHAIN_NEGATED:
    case M.CHAIN_DISABLED: {
      const link = chain[m.chain_size - 1];
      say(`Chain Link ${m.chain_size} (${link ? name(link.code) : 'effect'}) was negated${m.type === M.CHAIN_NEGATED ? '' : ': its effect does nothing'}`, 'duel', 'negate');
      events.push({ t: 'negated', link: m.chain_size });
      return;
    }
    case M.CHAIN_END:
      if (chain.length > 1) say('The chain has resolved', 'duel', 'resolve');
      chain = [];
      events.push({ t: 'chainEnd' });
      return;
    case M.MOVE: {
      const line = narrateMove(m);
      if (line) say(line, who(m.to.controller), 'move');
      return;
    }
    case M.POS_CHANGE: {
      const face = (m.prev_position & OcgPosition.FACEDOWN) && m.position & OcgPosition.FACEUP;
      return say(`${name(m.code)} ${face ? 'was flipped face-up' : m.position & 0x5 && m.position & 0x1 ? 'changed to Attack Position' : 'changed to Defense Position'}`, who(m.controller), 'summon');
    }
    case M.ATTACK: {
      const attacker = name(codeAt(m.card));
      const target = m.target ? name(codeAt(m.target)) : null;
      events.push({ t: 'attack', from: spot(m.card), to: m.target ? spot(m.target) : null });
      return say(`${attacker} attacks ${target ? target : 'directly'}`, who(m.card.controller), 'battle');
    }
    case M.BATTLE:
      if (!m.target) return;
      return say(`Battle: ${m.card.attack ?? '?'} ATK against ${m.target.position & 0x1 ? `${m.target.attack} ATK` : `${m.target.defense} DEF`}`, 'duel', 'battle');
    case M.DAMAGE:
      events.push({ t: 'lp', mine: m.player === human, amount: -m.amount });
      return say(`${subject(m.player)} took ${m.amount} damage`, who(m.player), 'lp');
    case M.RECOVER:
      events.push({ t: 'lp', mine: m.player === human, amount: m.amount });
      return say(`${subject(m.player)} gained ${m.amount} LP`, who(m.player), 'lp');
    case M.PAY_LPCOST:
      events.push({ t: 'lp', mine: m.player === human, amount: -m.amount });
      return say(`${subject(m.player)} paid ${m.amount} LP`, who(m.player), 'lp');
    case M.DRAW:
      return say(m.player === human ? `You drew ${m.drawn.map((d) => name(d.code)).join(', ')}` : `The AI drew ${m.drawn.length} card${m.drawn.length > 1 ? 's' : ''}`, who(m.player), 'info');
    case M.CONFIRM_CARDS:
      if (m.cards.length) say(`Revealed: ${m.cards.map((c) => name(c.code)).join(', ')}`, 'duel', 'info');
      return;
    case M.TOSS_COIN:
      return say(`Coin toss: ${m.results.map((h) => (h ? 'Heads' : 'Tails')).join(', ')}`, 'duel', 'info');
    case M.TOSS_DICE:
      return say(`Die roll: ${m.results.join(', ')}`, 'duel', 'info');
    default:
      return;
  }
}

/** Messages after which the AI has done something the human may want to answer (Auto chain prompts). */
function noteAI(m: OcgMessage) {
  // Your own plays count too: you may want to chain to them (protect a summon, or answer your own card's effect).
  if (m.type === M.SUMMONING || m.type === M.SPSUMMONING || m.type === M.FLIPSUMMONING || m.type === M.CHAINING || m.type === M.SET || m.type === M.ATTACK || m.type === M.CHAIN_SOLVED) fresh = true;
  if (m.type === M.NEW_PHASE && turnPlayer !== human) fresh = true;
}

const SELECTS = new Set<number>([
  M.SELECT_BATTLECMD,
  M.SELECT_IDLECMD,
  M.SELECT_EFFECTYN,
  M.SELECT_YESNO,
  M.SELECT_OPTION,
  M.SELECT_CARD,
  M.SELECT_CHAIN,
  M.SELECT_PLACE,
  M.SELECT_POSITION,
  M.SELECT_TRIBUTE,
  M.SORT_CHAIN,
  M.SELECT_COUNTER,
  M.SELECT_SUM,
  M.SELECT_DISFIELD,
  M.SORT_CARD,
  M.SELECT_UNSELECT_CARD,
  M.ROCK_PAPER_SCISSORS,
  M.ANNOUNCE_RACE,
  M.ANNOUNCE_ATTRIB,
  M.ANNOUNCE_CARD,
  M.ANNOUNCE_NUMBER,
]);

/**
 * Choices the human doesn't make by hand: where a card goes on the field, card order, and chain chances the chain
 * setting skips (Off: all but forced ones and your own triggers; Auto: the repeated ones where nothing new has happened).
 */
function autoAnswer(m: OcgMessage): OcgResponse | null {
  if (m.type === M.SELECT_CHAIN) {
    if (m.selects.length === 0) return { type: R.SELECT_CHAIN, index: null };
    if (m.forced || chainMode === 'on') return null;
    // Your own cards' trigger effects (a monster just summoned, a card just sent to the GY or banished) are always
    // asked about, whatever the setting: several triggers at once arrive as a chain prompt, not a yes/no question.
    // Hand traps and face-down Spells/Traps are the "chain" chances the setting is about.
    const trigger = m.spe_count > 0 || m.selects.some((c) => c.location !== OcgLocation.HAND && !(c.location === OcgLocation.SZONE && c.position & OcgPosition.FACEDOWN));
    if (trigger) return null;
    // The start of each phase, on either player's turn, is a window to activate: stop there unless chains are Off.
    if (phaseFresh && chainMode !== 'off') {
      phaseFresh = false;
      return null;
    }
    if (chainMode === 'off') return { type: R.SELECT_CHAIN, index: null };
    // Auto: ask whenever something new happened; pass only the repeated chances where nothing has changed.
    if (!fresh) return { type: R.SELECT_CHAIN, index: null };
    return null;
  }
  if (m.type === M.SELECT_PLACE || m.type === M.SELECT_DISFIELD) {
    // The human chooses where a card goes, unless there is only one place it can go.
    const all = freePlaces(m.field_mask, m.player, 32, m.type === M.SELECT_DISFIELD);
    if (all.length <= Math.max(1, m.count)) return { type: m.type === M.SELECT_PLACE ? R.SELECT_PLACE : R.SELECT_DISFIELD, places: all.slice(0, Math.max(1, m.count)) };
    return null;
  }
  if (m.type === M.SORT_CARD || m.type === M.SORT_CHAIN) return { type: R.SORT_CARD, order: null };
  return null;
}

/** Sends what happened so far, then waits a beat so the move can be seen (unless the speed is Instant). */
async function beat(pause = BEAT[speed]) {
  if (!log.length && !events.length) return;
  post({ kind: 'update', board: board(), log: flush(), events: flushEvents() });
  if (pause) await sleep(pause);
}

/** Runs the engine until the human has to choose, or the duel ends. */
async function pump() {
  if (!lib || !handle) return;
  for (let guard = 0; guard < 100000; guard++) {
    const status = lib.duelProcess(handle);
    let ask: OcgMessage | null = null;
    let again = false;
    let shown = false;
    let newPhase = false;
    for (const m of lib.duelGetMessage(handle)) {
      if (m.type === M.NEW_TURN) {
        turn++;
        turnPlayer = m.player;
        ai?.newTurn(turn);
      }
      if (m.type === M.NEW_PHASE) {
        phase = m.phase;
        phaseFresh = true;
        newPhase = true;
      }
      if (m.type === M.DAMAGE || m.type === M.PAY_LPCOST) lp[m.player as 0 | 1] = Math.max(0, lp[m.player as 0 | 1] - m.amount);
      if (m.type === M.RECOVER) lp[m.player as 0 | 1] += m.amount;
      if (m.type === M.LPUPDATE) lp[m.player as 0 | 1] = m.lp;
      if (m.type === M.RETRY) {
        again = true;
        ask = pending;
      }
      noteAI(m);
      if (m.type === M.HINT && m.hint_type === 3 && m.player !== human) aiHint = Number(m.hint);
      const before = log.length;
      narrate(m);
      if (log.length > before && log[log.length - 1].kind !== 'info' && log[log.length - 1].kind !== 'phase') shown = true;
      if (m.type === M.WIN) {
        post({ kind: 'update', board: board(), log: flush(), events: flushEvents() });
        const winner = m.player === human ? 'you' : m.player === 1 - human ? 'ai' : 'draw';
        post({ kind: 'end', winner, reason: winner === 'you' ? 'The AI’s Life Points hit 0, or it couldn’t draw.' : winner === 'ai' ? 'Your Life Points hit 0, or you couldn’t draw.' : 'Neither duelist won.' });
        return;
      }
      if (SELECTS.has(m.type)) ask = m;
    }
    if (status === OcgProcessResult.END) {
      post({ kind: 'update', board: board(), log: flush(), events: flushEvents() });
      post({ kind: 'end', winner: 'draw', reason: 'The duel ended.' });
      return;
    }
    // A question for you that the chain setting answers by itself (a chance you don't get asked about).
    const player = ask ? ('player' in ask ? ask.player : human) : -1;
    const auto = ask && player === human && !again ? autoAnswer(ask) : null;
    // Let each visible step of the duel show for a moment, so it plays out instead of jumping to the result; a new
    // phase gets a short pause so its banner can be read. The full pause is for following the AI's plays: your own
    // plays get a short one, and there is none right before a question you are shown, as you see the result there.
    const asking = !!ask && player === human && !auto;
    const yours = log.every((l) => l.who !== 'ai');
    if (shown) await beat(asking ? 0 : yours ? Math.min(BEAT[speed], 200) : BEAT[speed]);
    else if (newPhase && BEAT[speed] && !asking) {
      post({ kind: 'update', board: board(), log: flush(), events: flushEvents() });
      await sleep(Math.min(BEAT[speed], 350));
    }
    if (!ask) continue;
    pending = ask;
    if (player !== human) {
      const r = ai!.respond(ask, aiContext(lib, handle, (1 - human) as 0 | 1, { hint: aiHint, chain: chain.map((c) => c.controller), turnPlayer, lp }), { turn, turnPlayer });
      aiHint = null;
      if (r) recorder!.answer(handle, r);
      continue;
    }
    if (auto) {
      recorder!.answer(handle, auto);
      continue;
    }
    fresh = false;
    phaseFresh = false;
    post({ kind: 'update', board: board(), log: flush(), events: flushEvents() });
    waiting = { kind: 'prompt', msg: ask, me: human, retry: again };
    post(waiting);
    return;
  }
  post({ kind: 'error', message: 'The duel stopped responding.' });
}

function flush() {
  const out = log;
  log = [];
  return out;
}

function flushEvents() {
  const out = events;
  events = [];
  return out;
}

/** A random whole number below `n`, from the browser's secure random source. */
function randomBelow(n: number): number {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0] >= limit);
  return buf[0] % n;
}

/**
 * The deck shuffled `times` times (Fisher–Yates each time). The engine takes cards in the order they are added, each on
 * top of the last, so without this the opening hand is the last five cards of the deck list.
 */
export function shuffled(list: number[], times = 10): number[] {
  const out = [...list];
  for (let t = 0; t < times; t++)
    for (let i = out.length - 1; i > 0; i--) {
      const j = randomBelow(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
  return out;
}

/** Four random 64-bit numbers for the engine's own random choices (coin tosses, dice, random discards). */
function randomSeed(): [bigint, bigint, bigint, bigint] {
  const words = crypto.getRandomValues(new BigUint64Array(4));
  return [words[0] || 1n, words[1] || 2n, words[2] || 3n, words[3] || 4n];
}

async function start(base: string, mine: Deck, theirs: Deck, humanFirst: boolean) {
  await loadData(base);
  if (handle) lib!.destroyDuel(handle);
  human = humanFirst ? 0 : 1;
  turn = 0;
  phase = 0;
  lp = [8000, 8000];
  log = [];
  events = [];
  chain = [];
  fresh = false;
  phaseFresh = false;
  const missing = new Set<string>();
  // A card number with no script of its own (an alternate-art printing, or an official number for a card the database
  // still scripts under its pre-release number) plays as the card it points to, when that is the same card by name.
  const playable = (code: number) => {
    const c = cards.get(code);
    const to = c?.alias ? cards.get(c.alias) : undefined;
    return c && to && !scripts[`c${code}.lua`] && scripts[`c${to.code}.lua`] && to.name === c.name ? to.code : code;
  };
  const list: OcgNewCardInfo[] = [];
  const add = (team: 0 | 1, deck: Deck) => {
    for (const code of shuffled(deck.main, 10)) list.push({ team, duelist: 0, code: playable(code), controller: team, location: OcgLocation.DECK, sequence: 0, position: OcgPosition.FACEDOWN_DEFENSE });
    for (const code of deck.extra) list.push({ team, duelist: 0, code: playable(code), controller: team, location: OcgLocation.EXTRA, sequence: 0, position: OcgPosition.FACEDOWN_DEFENSE });
  };
  add(human, mine);
  add((1 - human) as 0 | 1, theirs);
  // The duel is built from a recipe (its random seed and the shuffled cards), so the AI can build the same duel again
  // in private copies to try its moves ahead.
  const recipe: Recipe = {
    seed: randomSeed(),
    cards: list,
    cardReader: (code) => {
      const c = cards.get(code);
      return c ? toCoreCard(c) : null;
    },
    scriptReader: (file) => scripts[file.split('/').pop()!] ?? null,
    baseScripts: ['constant.lua', 'utility.lua'].map((f) => [f, scripts[f]] as [string, string]),
  };
  const h = buildDuel(lib!, {
    ...recipe,
    scriptReader: (file) => {
      const base = file.split('/').pop()!;
      const text = scripts[base];
      // Normal Monsters have no effects and so no script: only effect cards count as missing.
      const code = Number(base.slice(1, -4));
      const normal = (cards.get(code)?.type ?? 0) & 0x10 && !((cards.get(code)?.type ?? 0) & 0x1000000);
      // The engine also asks for c0.lua and other numbers that are no card: only cards in the list count.
      if (text == null && /^c\d+\.lua$/.test(base) && cards.has(code) && !normal) missing.add(base);
      return text ?? null;
    },
  });
  if (!h) throw new Error('The duel engine could not start a duel.');
  handle = h;
  recorder = new Recorder(lib!, recipe);
  ai = new SearchAI(lib!, cards, (1 - human) as 0 | 1, recorder);
  ai.onThinking = () => post({ kind: 'alive' });
  aiHint = null;
  say('Both decks were shuffled 10 times.', 'duel', 'info');
  if (missing.size) {
    const names = [...missing].map((f) => cards.get(Number(f.slice(1, -4)))?.name ?? `card ${f.slice(1, -4)}`);
    say(`No script yet for ${names.join(', ')}: ${names.length > 1 ? 'they' : 'it'} won’t use ${names.length > 1 ? 'their' : 'its'} effects.`, 'duel', 'info');
  }
  await pump();
}

const fail = (err: unknown) => post({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
self.addEventListener('unhandledrejection', (e) => fail((e as PromiseRejectionEvent).reason));

/** Messages are handled one at a time: an answer never starts while the engine is still working on the last one. */
let queue: Promise<void> = Promise.resolve();
self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  // Settings take effect at once, even mid-turn.
  if (m.kind === 'settings') {
    chainMode = m.chain;
    speed = m.speed;
    return;
  }
  // A nudge while the engine works is nothing to do; while a question is open, it is sent again.
  if (m.kind === 'nudge') {
    if (!busy && waiting) {
      post({ kind: 'update', board: board(), log: flush(), events: flushEvents() });
      post(waiting);
    }
    return;
  }
  const run = async () => {
    if (m.kind === 'start') {
      chainMode = m.chain;
      speed = m.speed;
      waiting = null;
      await start(m.base, m.human, m.ai, m.humanFirst);
    } else if (m.kind === 'answer' && lib && handle) {
      // A second tap on the same choice (or an answer to a question already answered) is ignored: giving the engine
      // two answers to one question leaves it waiting forever.
      if (!waiting) return;
      waiting = null;
      recorder!.answer(handle, m.response);
      await pump();
    } else if (m.kind === 'surrender') post({ kind: 'end', winner: 'ai', reason: 'You surrendered.' });
  };
  queue = queue.then(async () => {
    busy = true;
    try {
      await run();
    } catch (err) {
      fail(err);
    } finally {
      busy = false;
    }
  });
};
