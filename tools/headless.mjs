// Feasibility check: runs one full duel between two decks in Node with a simple greedy AI on both sides, and logs
// what happened. No UI. Usage: node headless.mjs [seed]
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import createCore, {
  OcgDuelMode,
  OcgLocation,
  OcgMessageType as M,
  OcgPosition,
  OcgProcessResult,
  OcgResponseType as R,
  SelectBattleCMDAction as B,
  SelectIdleCMDAction as I,
} from 'ocgcore-wasm';

const db = new DatabaseSync('.cache/cdb/cards.cdb');
const stmt = db.prepare('select d.*, t.name from datas d join texts t on t.id = d.id');
stmt.setReadBigInts(true);
const rows = stmt.all();
const cards = new Map();
const byName = new Map();
for (const r of rows) {
  const setcodes = [];
  let s = BigInt(r.setcode);
  for (let i = 0; i < 4; i++, s >>= 16n) if (s & 0xffffn) setcodes.push(Number(s & 0xffffn));
  const level = Number(BigInt.asIntN(32, r.level));
  cards.set(Number(r.id), {
    code: Number(r.id),
    alias: Number(r.alias),
    setcodes,
    type: Number(r.type),
    level: level & 0xff,
    attribute: Number(r.attribute),
    race: BigInt(r.race),
    attack: Number(r.atk),
    defense: Number(r.def),
    lscale: (level >> 24) & 0xff,
    rscale: (level >> 16) & 0xff,
    link_marker: Number(r.type) & 0x4000000 ? Number(r.def) : 0,
  });
  if (!byName.has(r.name) || Number(r.id) < byName.get(r.name)) byName.set(r.name, Number(r.id));
}
const names = new Map([...byName].map(([n, id]) => [id, n]));

const list = (text) =>
  text
    .trim()
    .split('\n')
    .flatMap((line) => {
      const [, n, name] = line.match(/^(\d+) (.+)$/);
      const id = byName.get(name);
      if (!id) throw new Error(`unknown card ${name}`);
      return Array(Number(n)).fill(id);
    });
const MAIN = list(`3 Snake-Eye Ash
3 Snake-Eye Oak
3 Snake-Eyes Poplar
3 Original Sinful Spoils - Snake-Eye
2 Snake-Eyes Flamberge Dragon
3 Ash Blossom & Joyous Spring
3 Effect Veiler
3 Infinite Impermanence
2 Pot of Prosperity
3 Called by the Grave
3 Mystical Space Typhoon
3 Kuriboh
3 Sangan
3 Mystic Tomato`);
const EXTRA = list(`1 I:P Masquerena
1 Knightmare Phoenix
1 Accesscode Talker`);

const lib = await createCore({ sync: true });
const seed = BigInt(process.argv[2] ?? 7);
const handle = await lib.createDuel({
  flags: OcgDuelMode.MODE_MR5,
  seed: [seed, 2n, 3n, 4n],
  team1: { drawCountPerTurn: 1, startingDrawCount: 5, startingLP: 8000 },
  team2: { drawCountPerTurn: 1, startingDrawCount: 5, startingLP: 8000 },
  cardReader: (code) => cards.get(code) ?? null,
  scriptReader: (name) => {
    const file = /^c\d+\.lua$/.test(name) ? `.cache/CardScripts/official/${name}` : `.cache/CardScripts/${name}`;
    try {
      return readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  },
  errorHandler: (type, text) => console.log('  [core]', type, text.slice(0, 160)),
});
for (const s of ['constant.lua', 'utility.lua']) await lib.loadScript(handle, s, readFileSync(`.cache/CardScripts/${s}`, 'utf8'));
for (const team of [0, 1]) {
  for (const code of MAIN) await lib.duelNewCard(handle, { team, duelist: 0, code, controller: team, location: OcgLocation.DECK, sequence: 0, position: OcgPosition.FACEDOWN_DEFENSE });
  for (const code of EXTRA) await lib.duelNewCard(handle, { team, duelist: 0, code, controller: team, location: OcgLocation.EXTRA, sequence: 0, position: OcgPosition.FACEDOWN_DEFENSE });
}
await lib.startDuel(handle);

const atk = (c) => cards.get(c.code)?.attack ?? 0;
const used = new Map();
const once = (key) => {
  const n = (used.get(key) ?? 0) + 1;
  used.set(key, n);
  return n <= 2;
};

/** First free place in a field mask (set bits are unavailable), for the asking player. */
function place(msg) {
  for (let i = 0; i < 32; i++) {
    if (msg.field_mask & (1 << i)) continue;
    const mine = i < 16;
    const local = i % 16;
    const location = local < 8 ? OcgLocation.MZONE : OcgLocation.SZONE;
    const sequence = local % 8;
    if (location === OcgLocation.SZONE && sequence > 5) continue;
    return { player: mine ? msg.player : 1 - msg.player, location, sequence };
  }
  return { player: msg.player, location: OcgLocation.MZONE, sequence: 0 };
}

/** A subset whose levels add up to the amount (for Synchro/Ritual sums), or everything as a fallback. */
function sum(msg) {
  const all = msg.selects;
  for (let mask = 1; mask < 1 << Math.min(all.length, 12); mask++) {
    const pick = all.map((_, i) => i).filter((i) => mask & (1 << i));
    const total = pick.reduce((s, i) => s + (all[i].amount & 0xffff), 0) + msg.selects_must.reduce((s, c) => s + (c.amount & 0xffff), 0);
    if (total === msg.amount) return pick;
  }
  return all.map((_, i) => i);
}

let turn = 0;
function respond(msg) {
  switch (msg.type) {
    case M.SELECT_IDLECMD: {
      const k = `${turn}`;
      if (msg.special_summons.length && once(`ss${k}${msg.special_summons[0].code}`)) return { type: R.SELECT_IDLECMD, action: I.SELECT_SPECIAL_SUMMON, index: 0 };
      if (msg.activates.length) {
        const i = msg.activates.findIndex((a) => once(`act${k}${a.code}${a.sequence}${a.description}`));
        if (i >= 0) return { type: R.SELECT_IDLECMD, action: I.SELECT_ACTIVATE, index: i };
      }
      if (msg.summons.length) {
        const best = msg.summons.reduce((b, c, i) => (atk(c) > atk(msg.summons[b]) ? i : b), 0);
        return { type: R.SELECT_IDLECMD, action: I.SELECT_SUMMON, index: best };
      }
      if (msg.spell_sets.length && once(`set${k}${msg.spell_sets[0].code}`)) return { type: R.SELECT_IDLECMD, action: I.SELECT_SPELL_SET, index: 0 };
      if (msg.to_bp && turn > 1) return { type: R.SELECT_IDLECMD, action: I.TO_BP, index: null };
      return { type: R.SELECT_IDLECMD, action: I.TO_EP, index: null };
    }
    case M.SELECT_BATTLECMD:
      if (msg.attacks.length) return { type: R.SELECT_BATTLECMD, action: B.SELECT_BATTLE, index: 0 };
      return { type: R.SELECT_BATTLECMD, action: msg.to_m2 ? B.TO_M2 : B.TO_EP, index: null };
    case M.SELECT_CHAIN:
      return { type: R.SELECT_CHAIN, index: msg.selects.length ? 0 : null };
    case M.SELECT_EFFECTYN:
      return { type: R.SELECT_EFFECTYN, yes: true };
    case M.SELECT_YESNO:
      return { type: R.SELECT_YESNO, yes: true };
    case M.SELECT_OPTION:
      return { type: R.SELECT_OPTION, index: 0 };
    case M.SELECT_CARD:
      return { type: R.SELECT_CARD, indicies: Array.from({ length: Math.max(1, msg.min) }, (_, i) => i) };
    case M.SELECT_TRIBUTE:
      return { type: R.SELECT_TRIBUTE, indicies: Array.from({ length: Math.max(1, msg.min) }, (_, i) => i) };
    case M.SELECT_UNSELECT_CARD:
      return { type: R.SELECT_UNSELECT_CARD, index: msg.can_finish || !msg.select_cards.length ? null : 0 };
    case M.SELECT_SUM:
      return { type: R.SELECT_SUM, indicies: sum(msg) };
    case M.SELECT_PLACE:
      return { type: R.SELECT_PLACE, places: [place(msg)] };
    case M.SELECT_DISFIELD:
      return { type: R.SELECT_DISFIELD, places: [place({ ...msg, field_mask: msg.field_mask })] };
    case M.SELECT_POSITION:
      for (const p of [1, 4, 2, 8]) if (msg.positions & p) return { type: R.SELECT_POSITION, position: p };
      return { type: R.SELECT_POSITION, position: 1 };
    case M.SELECT_COUNTER:
      return { type: R.SELECT_COUNTER, counters: msg.cards.map((_, i) => (i === 0 ? msg.count : 0)) };
    case M.SORT_CARD:
    case M.SORT_CHAIN:
      return { type: R.SORT_CARD, order: null };
    case M.ANNOUNCE_RACE:
      return { type: R.ANNOUNCE_RACE, races: [1n] };
    case M.ANNOUNCE_ATTRIB:
      return { type: R.ANNOUNCE_ATTRIB, attributes: [1] };
    case M.ANNOUNCE_CARD:
      return { type: R.ANNOUNCE_CARD, card: MAIN[0] };
    case M.ANNOUNCE_NUMBER:
      return { type: R.ANNOUNCE_NUMBER, value: 0 };
    case M.ROCK_PAPER_SCISSORS:
      return { type: R.ROCK_PAPER_SCISSORS, value: 1 };
    default:
      return null;
  }
}

const counts = {};
const t0 = Date.now();
let steps = 0;
let last = null;
let winner = null;
loop: while (steps++ < 20000) {
  const status = await lib.duelProcess(handle);
  for (const msg of lib.duelGetMessage(handle)) {
    const name = Object.entries(M).find(([, v]) => v === msg.type)?.[0] ?? msg.type;
    counts[name] = (counts[name] ?? 0) + 1;
    if (msg.type === M.NEW_TURN) {
      turn++;
      console.log(`-- turn ${turn} (player ${msg.player})`);
      if (turn > 14) break loop;
    }
    if (msg.type === M.SUMMONING || msg.type === M.SPSUMMONING) console.log(`  P${msg.controller} ${msg.type === M.SUMMONING ? 'summons' : 'special summons'} ${names.get(msg.code) ?? msg.code}`);
    if (msg.type === M.CHAINING) console.log(`  P${msg.controller} activates ${names.get(msg.code) ?? msg.code}`);
    if (msg.type === M.DAMAGE) console.log(`  P${msg.player} takes ${msg.amount} damage`);
    if (msg.type === M.WIN) {
      winner = msg.player;
      console.log(`  WIN: player ${msg.player}, reason ${msg.reason}`);
    }
    if (msg.type === M.RETRY) console.log('  RETRY after', last?.type);
    if (msg.type >= 10 && msg.type <= 26 || msg.type === M.ROCK_PAPER_SCISSORS || msg.type === M.SORT_CARD || (msg.type >= 140 && msg.type <= 143)) {
      const r = respond(msg);
      if (r) {
        last = msg;
        lib.duelSetResponse(handle, r);
      } else console.log('  no answer for', name);
    }
  }
  if (status === OcgProcessResult.END) break;
}
console.log('turns', turn, '| winner', winner, '| steps', steps, '| ms', Date.now() - t0);
console.log('messages', JSON.stringify(counts));
lib.destroyDuel(handle);
