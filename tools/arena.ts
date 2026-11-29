// Plays the smarter AI against the old greedy AI over many duels in Node, both going first half the time, with the
// same two decks swapped between them, and prints the win rates. Built and run by tools/arena.mjs.
import { readFileSync } from 'node:fs';
import createCore, { OcgDuelMode, OcgLocation, OcgMessageType as M, OcgPosition, OcgProcessResult, type OcgMessage } from 'ocgcore-wasm';
import { GreedyAI } from '../src/duel/ai';
import { aiContext } from '../src/duel/ai-context';
import { parseCards, toCoreCard } from '../src/duel/cards';
import { SmartAI } from '../src/duel/smart-ai';

const cards = parseCards(JSON.parse(readFileSync('public/data/cards.json', 'utf8')));
const scripts: Record<string, string> = JSON.parse(readFileSync('public/data/scripts.json', 'utf8'));
const decks = JSON.parse(readFileSync('.cache/test-decks.json', 'utf8')) as { name: string; deck: { main: number[]; extra: number[] } }[];
const games = Number(process.argv[2] ?? 40);

const SELECTS = new Set<number>([10, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26, 132, 140, 141, 142, 143]);

function shuffle<T>(a: T[]): T[] {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function duel(lib: Awaited<ReturnType<typeof createCore>>, smartSeat: 0 | 1, smartDeck: number) {
  const h = (await lib.createDuel({
    flags: OcgDuelMode.MODE_MR5,
    seed: [BigInt(Math.floor(Math.random() * 2 ** 31) + 1), 7n, 11n, 13n],
    team1: { drawCountPerTurn: 1, startingDrawCount: 5, startingLP: 8000 },
    team2: { drawCountPerTurn: 1, startingDrawCount: 5, startingLP: 8000 },
    cardReader: (code) => {
      const c = cards.get(code);
      return c ? toCoreCard(c) : null;
    },
    scriptReader: (name) => scripts[name.split('/').pop()!] ?? null,
  }))!;
  for (const s of ['constant.lua', 'utility.lua']) await lib.loadScript(h, s, scripts[s]);
  for (const team of [0, 1] as const) {
    const deck = decks[team === smartSeat ? smartDeck : 1 - smartDeck].deck;
    for (const code of shuffle(deck.main)) await lib.duelNewCard(h, { team, duelist: 0, code, controller: team, location: OcgLocation.DECK, sequence: 0, position: OcgPosition.FACEDOWN_DEFENSE });
    for (const code of deck.extra) await lib.duelNewCard(h, { team, duelist: 0, code, controller: team, location: OcgLocation.EXTRA, sequence: 0, position: OcgPosition.FACEDOWN_DEFENSE });
  }
  const smart = new SmartAI(cards, smartSeat);
  const old = new GreedyAI(cards, (1 - smartSeat) as 0 | 1);
  await lib.startDuel(h);
  const lp: [number, number] = [8000, 8000];
  let turn = 0;
  let turnPlayer = 0;
  let chain: number[] = [];
  const hint: [number | null, number | null] = [null, null];
  for (let guard = 0; guard < 20000; guard++) {
    const status = await lib.duelProcess(h);
    let ask: OcgMessage | null = null;
    for (const m of lib.duelGetMessage(h)) {
      if (m.type === M.NEW_TURN) {
        turn++;
        turnPlayer = m.player;
        smart.newTurn(turn);
        old.newTurn(turn);
        if (turn > 40) return { winner: -1, turn };
      }
      if (m.type === M.DAMAGE || m.type === M.PAY_LPCOST) lp[m.player as 0 | 1] -= m.amount;
      if (m.type === M.RECOVER) lp[m.player as 0 | 1] += m.amount;
      if (m.type === M.LPUPDATE) lp[m.player as 0 | 1] = m.lp;
      if (m.type === M.CHAINING) chain.push(m.controller);
      if (m.type === M.CHAIN_END) chain = [];
      if (m.type === M.HINT && m.hint_type === 3) hint[m.player as 0 | 1] = Number(m.hint);
      if (m.type === M.WIN) {
        lib.destroyDuel(h);
        return { winner: m.player, turn };
      }
      if (SELECTS.has(m.type)) ask = m;
    }
    if (status === OcgProcessResult.END) break;
    if (!ask) continue;
    const p = ('player' in ask ? ask.player : 0) as 0 | 1;
    const r =
      p === smartSeat
        ? smart.respond(ask, aiContext(lib, h, smartSeat, { hint: hint[p], chain, turnPlayer, lp }))
        : old.respond(ask);
    hint[p] = null;
    if (r) lib.duelSetResponse(h, r);
  }
  lib.destroyDuel(h);
  return { winner: -1, turn };
}

const lib = await createCore({ sync: true });
let smartWins = 0;
let oldWins = 0;
let draws = 0;
const turns: number[] = [];
const byDeck: Record<string, [number, number]> = {};
for (let g = 0; g < games; g++) {
  const seat = (g % 2) as 0 | 1;
  const deck = Math.floor(g / 2) % 2;
  const r = await duel(lib, seat, deck);
  turns.push(r.turn);
  const label = `smart plays ${decks[deck].name}, goes ${seat === 0 ? 'first' : 'second'}`;
  byDeck[label] ??= [0, 0];
  byDeck[label][1]++;
  if (r.winner === seat) {
    smartWins++;
    byDeck[label][0]++;
  } else if (r.winner === -1) draws++;
  else oldWins++;
}
console.log(`games ${games}: smart AI won ${smartWins}, old AI won ${oldWins}, unfinished ${draws}; average ${(turns.reduce((a, b) => a + b, 0) / turns.length).toFixed(1)} turns`);
for (const [k, [w, n]] of Object.entries(byDeck)) console.log(`  ${k}: ${w}/${n}`);
