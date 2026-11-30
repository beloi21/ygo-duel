import {
  OcgDuelMode,
  OcgLocation,
  OcgMessageType as M,
  OcgProcessResult,
  OcgQueryFlags,
  OcgResponseType as R,
  SelectBattleCMDAction as B,
  SelectIdleCMDAction as I,
  type OcgCoreSync,
  type OcgDuelHandle,
  type OcgMessage,
  type OcgNewCardInfo,
  type OcgQueryFlags as QueryFlags,
  type OcgResponse,
} from 'ocgcore-wasm';
import { aiContext } from './ai-context';
import type { Card } from './cards';
import { SmartAI } from './smart-ai';

/** The engine's questions: a duel waits for an answer after one of these. */
export const SELECTS = new Set<number>([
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

/** What the AI tracks from the engine's messages: Life Points, whose turn, the chain, and the last "select" hint. */
export class Tracker {
  lp: [number, number] = [8000, 8000];
  turn = 0;
  turnPlayer = 0;
  chain: number[] = [];
  hint: [number | null, number | null] = [null, null];
  ended: number | null = null;

  copy(): Tracker {
    const t = new Tracker();
    t.lp = [...this.lp];
    t.turn = this.turn;
    t.turnPlayer = this.turnPlayer;
    t.chain = [...this.chain];
    t.hint = [...this.hint];
    t.ended = this.ended;
    return t;
  }

  see(m: OcgMessage) {
    if (m.type === M.NEW_TURN) {
      this.turn++;
      this.turnPlayer = m.player;
    }
    if (m.type === M.DAMAGE || m.type === M.PAY_LPCOST) this.lp[m.player as 0 | 1] = Math.max(0, this.lp[m.player as 0 | 1] - m.amount);
    if (m.type === M.RECOVER) this.lp[m.player as 0 | 1] += m.amount;
    if (m.type === M.LPUPDATE) this.lp[m.player as 0 | 1] = m.lp;
    if (m.type === M.CHAINING) this.chain.push(m.controller);
    if (m.type === M.CHAIN_END) this.chain = [];
    if (m.type === M.HINT && m.hint_type === 3) this.hint[m.player as 0 | 1] = Number(m.hint);
    if (m.type === M.WIN) this.ended = m.player;
  }
}

/** Everything needed to build the same duel again: the engine settings and the cards in the order they were added. */
export interface Recipe {
  seed: [bigint, bigint, bigint, bigint];
  cards: OcgNewCardInfo[];
  cardReader: Parameters<OcgCoreSync['createDuel']>[0]['cardReader'];
  scriptReader: (file: string) => string | null;
  baseScripts: [string, string][];
}

export function buildDuel(lib: OcgCoreSync, r: Recipe): OcgDuelHandle | null {
  const h = lib.createDuel({
    flags: OcgDuelMode.MODE_MR5,
    seed: r.seed,
    team1: { drawCountPerTurn: 1, startingDrawCount: 5, startingLP: 8000 },
    team2: { drawCountPerTurn: 1, startingDrawCount: 5, startingLP: 8000 },
    cardReader: r.cardReader,
    scriptReader: r.scriptReader,
    errorHandler: () => {},
  });
  if (!h) return null;
  for (const [name, text] of r.baseScripts) lib.loadScript(h, name, text);
  for (const c of r.cards) lib.duelNewCard(h, c);
  lib.startDuel(h);
  return h;
}

/**
 * Keeps every answer given in a duel, so the AI can rebuild the duel up to now in a private copy and try its options
 * there. The engine has no way to copy a duel, but it plays the same way every time from the same start and answers.
 */
export class Recorder {
  answers: OcgResponse[] = [];
  constructor(
    private lib: OcgCoreSync,
    private recipe: Recipe,
  ) {}

  answer(h: OcgDuelHandle, r: OcgResponse) {
    this.answers.push(r);
    this.lib.duelSetResponse(h, r);
  }

  /** A copy of the duel, waiting at the question being asked now; null if the copy doesn't come out the same. */
  fork(): { h: OcgDuelHandle; ask: OcgMessage; track: Tracker } | null {
    const h = buildDuel(this.lib, this.recipe);
    if (!h) return null;
    const track = new Tracker();
    let i = 0;
    let last: OcgMessage | null = null;
    for (let guard = 0; guard < 200000; guard++) {
      const status = this.lib.duelProcess(h);
      for (const m of this.lib.duelGetMessage(h)) {
        track.see(m);
        if (SELECTS.has(m.type)) last = m;
      }
      if (status === OcgProcessResult.END) break;
      if (status === OcgProcessResult.CONTINUE) continue;
      if (i < this.answers.length) {
        this.lib.duelSetResponse(h, this.answers[i++]);
        continue;
      }
      if (last) return { h, ask: last, track };
      break;
    }
    this.lib.destroyDuel(h);
    return null;
  }
}

const FLAGS = (OcgQueryFlags.CODE | OcgQueryFlags.POSITION | OcgQueryFlags.ATTACK | OcgQueryFlags.DEFENSE) as QueryFlags;
const FACEDOWN = 0xa;

/** How good the board is for `me`: Life Points, monsters (by ATK), Spells/Traps and cards in hand, each side. */
export function score(lib: OcgCoreSync, h: OcgDuelHandle, track: Tracker, me: 0 | 1, theirWeight = 1): number {
  if (track.ended != null) return track.ended === me ? 1e6 : track.ended === 1 - me ? -1e6 : 0;
  const side = (p: 0 | 1) => {
    let s = 0;
    for (const c of lib.duelQueryLocation(h, { flags: FLAGS, controller: p, location: OcgLocation.MZONE })) {
      if (!c?.code) continue;
      s += Number(c.position ?? 0) & FACEDOWN ? 1000 : 700 + Math.max(0, c.attack ?? 0) * 0.4;
    }
    s += lib.duelQueryLocation(h, { flags: FLAGS, controller: p, location: OcgLocation.SZONE }).filter((c) => c?.code).length * 650;
    s += lib.duelQueryCount(h, p, OcgLocation.HAND) * 700;
    s += Math.min(8, lib.duelQueryCount(h, p, OcgLocation.GRAVE)) * 60;
    s += Math.min(0, track.lp[p] - 2000) * 0.2 + track.lp[p] * 0.5;
    return s;
  };
  const them = (1 - me) as 0 | 1;
  if (track.lp[them] <= 0) return 1e6;
  if (track.lp[me] <= 0) return -1e6;
  return side(me) - side(them) * theirWeight;
}

/** The answers worth trying for a question, each different in what it does (copies of a card count once). */
function options(m: OcgMessage, turn: number): OcgResponse[] {
  const seen = new Set<string>();
  const out: OcgResponse[] = [];
  const add = (key: string, r: OcgResponse) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push(r);
  };
  if (m.type === M.SELECT_IDLECMD) {
    m.activates.forEach((c, index) => add(`a${c.code}:${c.location}:${c.description}`, { type: R.SELECT_IDLECMD, action: I.SELECT_ACTIVATE, index }));
    m.summons.forEach((c, index) => add(`n${c.code}`, { type: R.SELECT_IDLECMD, action: I.SELECT_SUMMON, index }));
    m.special_summons.forEach((c, index) => add(`s${c.code}:${c.location}`, { type: R.SELECT_IDLECMD, action: I.SELECT_SPECIAL_SUMMON, index }));
    m.monster_sets.forEach((c, index) => add(`m${c.code}`, { type: R.SELECT_IDLECMD, action: I.SELECT_MONSTER_SET, index }));
    m.spell_sets.forEach((c, index) => add(`t${c.code}`, { type: R.SELECT_IDLECMD, action: I.SELECT_SPELL_SET, index }));
    m.pos_changes.forEach((c, index) => add(`p${c.code}:${c.sequence}`, { type: R.SELECT_IDLECMD, action: I.SELECT_POS_CHANGE, index }));
    if (m.to_bp && turn > 1) add('bp', { type: R.SELECT_IDLECMD, action: I.TO_BP, index: null });
    if (m.to_ep) add('ep', { type: R.SELECT_IDLECMD, action: I.TO_EP, index: null });
  } else if (m.type === M.SELECT_BATTLECMD) {
    m.attacks.forEach((c, index) => add(`b${c.code}:${c.sequence}`, { type: R.SELECT_BATTLECMD, action: B.SELECT_BATTLE, index }));
    m.chains.forEach((c, index) => add(`c${c.code}:${c.description}`, { type: R.SELECT_BATTLECMD, action: B.SELECT_CHAIN, index }));
    if (m.to_m2) add('m2', { type: R.SELECT_BATTLECMD, action: B.TO_M2, index: null });
    if (m.to_ep) add('ep', { type: R.SELECT_BATTLECMD, action: B.TO_EP, index: null });
  } else if (m.type === M.SELECT_CHAIN) {
    if (!m.forced) add('pass', { type: R.SELECT_CHAIN, index: null });
    m.selects.forEach((c, index) => add(`c${c.code}:${c.location}:${c.description}`, { type: R.SELECT_CHAIN, index }));
  } else if (m.type === M.SELECT_CARD && m.min <= 1 && m.max === 1 && m.selects.length <= 12) {
    m.selects.forEach((c, index) => add(`k${c.code}:${c.controller}:${c.location}`, { type: R.SELECT_CARD, indicies: [index] }));
  } else if (m.type === M.SELECT_EFFECTYN) {
    add('y', { type: R.SELECT_EFFECTYN, yes: true });
    add('n', { type: R.SELECT_EFFECTYN, yes: false });
  } else if (m.type === M.SELECT_YESNO) {
    add('y', { type: R.SELECT_YESNO, yes: true });
    add('n', { type: R.SELECT_YESNO, yes: false });
  } else if (m.type === M.SELECT_OPTION) {
    m.options.forEach((_, index) => add(`o${index}`, { type: R.SELECT_OPTION, index }));
  }
  return out;
}

const same = (a: OcgResponse | null, b: OcgResponse) => !!a && JSON.stringify(a, (_, v) => (typeof v === 'bigint' ? String(v) : v)) === JSON.stringify(b, (_, v) => (typeof v === 'bigint' ? String(v) : v));

/**
 * The AI with look-ahead. At each choice that matters it rebuilds the duel in a private copy, tries each option there,
 * plays on with its usual rules (to the end of its turn, or until the opponent's play has resolved), scores the board,
 * and keeps the best option. The opponent passes in these copies: the AI never plays out your hidden cards. When time
 * runs out it keeps the best option tried so far, starting with its usual rule-based choice.
 */
export class SearchAI {
  readonly rules: SmartAI;
  /** Milliseconds the AI may think per choice, and in all during one turn (so a long combo turn doesn't drag). */
  budget = 2500;
  turnBudget = 12000;
  /** Called now and then while thinking (the page uses it to know the AI hasn't stopped). */
  onThinking: () => void = () => {};
  private lastPing = 0;
  private spent = 0;
  private thinking = 0;
  private turnChoices = 0;
  private turn = -1;

  constructor(
    private lib: OcgCoreSync,
    private cards: Map<number, Card>,
    private me: 0 | 1,
    private recorder: Recorder,
  ) {
    this.rules = new SmartAI(cards, me);
  }

  newTurn(turn: number) {
    this.rules.newTurn(turn);
    this.turn = turn;
    this.turnChoices = 0;
    this.spent = 0;
  }

  respond(msg: OcgMessage, ctx: Parameters<SmartAI['respond']>[1], track: { turn: number; turnPlayer: number }): OcgResponse | null {
    const before = this.rules.clone();
    const usual = this.rules.respond(msg, ctx);
    if (this.thinking) return usual;
    const myTurn = track.turnPlayer === this.me;
    // On its own turn it looks ahead at most choices; on the opponent's turn only when it can respond.
    const worth = myTurn ? msg.type !== M.SELECT_PLACE && msg.type !== M.SELECT_POSITION : msg.type === M.SELECT_CHAIN && msg.selects.length > 0;
    if (!worth || ++this.turnChoices > 80) return usual;
    const tries = options(msg, track.turn);
    if (tries.length < 2) return usual;
    // The usual choice first, so the best so far is never worse than the rules alone.
    tries.sort((a, b) => Number(same(usual, b)) - Number(same(usual, a)));
    const left = this.turnBudget - this.spent;
    if (left < 200) return usual;
    const started = now();
    const deadline = started + Math.min(this.budget, left);
    let best: { r: OcgResponse; v: number } | null = null;
    this.thinking++;
    try {
      for (const r of tries) {
        if (now() > deadline) break;
        if (now() - this.lastPing > 1000) {
          this.lastPing = now();
          this.onThinking();
        }
        const v = this.tryOption(r, before, myTurn, deadline);
        if (v == null) continue;
        // Ties keep the usual choice (tried first); another option must be clearly better.
        if (!best || v > best.v + 50) best = { r, v };
      }
    } finally {
      this.thinking--;
      this.spent += now() - started;
    }
    if (!best) return usual;
    return best.r;
  }

  /** The board's score after this answer, played on in a private copy; null if the copy couldn't be made. */
  private tryOption(r: OcgResponse, rules: SmartAI, myTurn: boolean, deadline: number): number | null {
    const fork = this.recorder.fork();
    if (!fork) return null;
    const { h, track } = fork;
    try {
      const mine = rules.clone();
      const theirs = new SmartAI(this.cards, (1 - this.me) as 0 | 1);
      this.lib.duelSetResponse(h, r);
      const startTurn = track.turn;
      for (let guard = 0; guard < 4000 && now() < deadline + 400; guard++) {
        const status = this.lib.duelProcess(h);
        let ask: OcgMessage | null = null;
        let stop = false;
        for (const m of this.lib.duelGetMessage(h)) {
          track.see(m);
          if (m.type === M.NEW_TURN) {
            mine.newTurn(track.turn);
            theirs.newTurn(track.turn);
          }
          if (track.turn !== startTurn || track.ended != null) stop = true;
          if (SELECTS.has(m.type)) ask = m;
        }
        if (stop || status === OcgProcessResult.END) break;
        if (status === OcgProcessResult.CONTINUE || !ask) continue;
        const p = ('player' in ask ? ask.player : 0) as 0 | 1;
        // After an answer on the opponent's turn, look only until their play has resolved and they choose again.
        if (!myTurn && p !== this.me && (ask.type === M.SELECT_IDLECMD || ask.type === M.SELECT_BATTLECMD)) break;
        const ctx = aiContext(this.lib, h, p, { hint: track.hint[p], chain: track.chain, turnPlayer: track.turnPlayer, lp: track.lp });
        track.hint[p] = null;
        let answer: OcgResponse | null;
        if (p === this.me) answer = mine.respond(ask, ctx);
        else if (ask.type === M.SELECT_CHAIN && !ask.forced) answer = { type: R.SELECT_CHAIN, index: null };
        else answer = theirs.respond(ask, ctx);
        if (!answer) break;
        this.lib.duelSetResponse(h, answer);
      }
      // On the opponent's turn their cards in hand and on the field are what they are about to use: stopping them counts
      // for more than a card for a card.
      return score(this.lib, h, track, this.me, myTurn ? 1 : 1.3);
    } finally {
      this.lib.destroyDuel(h);
    }
  }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
