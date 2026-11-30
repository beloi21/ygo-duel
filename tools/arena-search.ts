// Plays the look-ahead AI against the rule-based AI over many duels in Node with the shared decks, each AI taking each
// deck and each seat in turn, and prints the win rate and how long the look-ahead AI thinks.
// Usage: npm run arena:search -- <games> <budget ms> [deck name part] [other deck name part]
import { readdirSync, readFileSync } from 'node:fs';
import createCore, { OcgLocation, OcgMessageType as M, OcgPosition, OcgProcessResult, type OcgMessage, type OcgNewCardInfo } from 'ocgcore-wasm';
import { aiContext } from '../src/duel/ai-context';
import { parseCards, toCoreCard } from '../src/duel/cards';
import { SmartAI } from '../src/duel/smart-ai';
import { Recorder, SearchAI, SELECTS, Tracker, buildDuel, type Recipe } from '../src/duel/search';

const cards = parseCards(JSON.parse(readFileSync('public/data/cards.json', 'utf8')));
const scripts: Record<string, string> = JSON.parse(readFileSync('public/data/scripts.json', 'utf8'));
const parse = (t: string) => {
  const d = { main: [] as number[], extra: [] as number[] };
  let part: 'main' | 'extra' | 'side' = 'main';
  for (const l of t.split(/\r?\n/).map((x) => x.trim())) {
    if (l === '#main') part = 'main';
    else if (l === '#extra') part = 'extra';
    else if (l === '!side') part = 'side';
    else if (/^\d+$/.test(l) && part !== 'side') d[part].push(Number(l));
  }
  return d;
};
const all = readdirSync('decks').filter((f) => f.endsWith('.ydk')).map((f) => ({ name: f.replace('.ydk', ''), deck: parse(readFileSync(`decks/${f}`, 'utf8')) }));
const games = Number(process.argv[2] ?? 8);
const budget = Number(process.argv[3] ?? 2500);
const pickDeck = (part: string | undefined, fallback: number) => all.find((d) => part && d.name.toLowerCase().includes(part.toLowerCase())) ?? all[fallback];
const decks = [pickDeck(process.argv[4], 0), pickDeck(process.argv[5], 1)];

const shuffle = <T,>(a: T[]) => {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const lib = await createCore({ sync: true });
const think: number[] = [];

function duel(searchSeat: 0 | 1, searchDeck: number) {
  const list: OcgNewCardInfo[] = [];
  for (const team of [0, 1] as const) {
    const deck = decks[team === searchSeat ? searchDeck : 1 - searchDeck].deck;
    for (const code of shuffle(deck.main)) list.push({ team, duelist: 0, code, controller: team, location: OcgLocation.DECK, sequence: 0, position: OcgPosition.FACEDOWN_DEFENSE });
    for (const code of deck.extra) list.push({ team, duelist: 0, code, controller: team, location: OcgLocation.EXTRA, sequence: 0, position: OcgPosition.FACEDOWN_DEFENSE });
  }
  const recipe: Recipe = {
    seed: [BigInt(Math.floor(Math.random() * 2 ** 31) + 1), 7n, 11n, 13n],
    cards: list,
    cardReader: (code) => {
      const c = cards.get(code);
      return c ? toCoreCard(c) : null;
    },
    scriptReader: (name) => scripts[name.split('/').pop()!] ?? null,
    baseScripts: ['constant.lua', 'utility.lua'].map((s) => [s, scripts[s]] as [string, string]),
  };
  const h = buildDuel(lib, recipe)!;
  const rec = new Recorder(lib, recipe);
  const search = new SearchAI(lib, cards, searchSeat, rec);
  search.budget = budget;
  const rules = new SmartAI(cards, (1 - searchSeat) as 0 | 1);
  const track = new Tracker();
  for (let guard = 0; guard < 30000; guard++) {
    const status = lib.duelProcess(h);
    let ask: OcgMessage | null = null;
    for (const m of lib.duelGetMessage(h)) {
      track.see(m);
      if (m.type === M.NEW_TURN) {
        search.newTurn(track.turn);
        rules.newTurn(track.turn);
        if (track.turn > 30) {
          lib.destroyDuel(h);
          return { winner: -1, turn: track.turn };
        }
      }
      if (track.ended != null) {
        lib.destroyDuel(h);
        return { winner: track.ended, turn: track.turn };
      }
      if (SELECTS.has(m.type)) ask = m;
    }
    if (status === OcgProcessResult.END) break;
    if (status === OcgProcessResult.CONTINUE || !ask) continue;
    const p = ('player' in ask ? ask.player : 0) as 0 | 1;
    const ctx = aiContext(lib, h, p, { hint: track.hint[p], chain: track.chain, turnPlayer: track.turnPlayer, lp: track.lp });
    track.hint[p] = null;
    const t0 = performance.now();
    const r = p === searchSeat ? search.respond(ask, ctx, track) : rules.respond(ask, ctx);
    if (p === searchSeat) think.push(performance.now() - t0);
    if (r) rec.answer(h, r);
  }
  lib.destroyDuel(h);
  return { winner: -1, turn: track.turn };
}

let won = 0;
let lost = 0;
let open = 0;
for (let g = 0; g < games; g++) {
  const seat = (g % 2) as 0 | 1;
  const deck = Math.floor(g / 2) % 2;
  const r = duel(seat, deck);
  const tag = r.winner === seat ? 'WIN' : r.winner === -1 ? 'open' : 'loss';
  if (tag === 'WIN') won++;
  else if (tag === 'loss') lost++;
  else open++;
  console.log(`game ${g + 1}: look-ahead AI plays ${decks[deck].name}, goes ${seat === 0 ? 'first' : 'second'}: ${tag} on turn ${r.turn}`);
}
think.sort((a, b) => a - b);
const q = (f: number) => Math.round(think[Math.floor(f * (think.length - 1))] ?? 0);
console.log(`look-ahead AI ${won} won, ${lost} lost, ${open} unfinished (${decks[0].name} vs ${decks[1].name})`);
console.log(`thinking per choice: median ${q(0.5)} ms, 90% ${q(0.9)} ms, max ${q(1)} ms, over ${think.length} choices`);
