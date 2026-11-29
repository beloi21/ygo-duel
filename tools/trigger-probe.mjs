// Probe: summons Dracotail Lukias (whose summon triggers a search) and prints every chain prompt the summoning player
// gets, with the engine's spe_count, to see how trigger effects are flagged. Usage: node tools/trigger-probe.mjs
import { readFileSync } from 'node:fs';
import createCore, { OcgDuelMode, OcgLocation, OcgMessageType as M, OcgPosition, OcgProcessResult, OcgResponseType as R, SelectIdleCMDAction as I } from 'ocgcore-wasm';

const rows = JSON.parse(readFileSync('public/data/cards.json', 'utf8'));
const scripts = JSON.parse(readFileSync('public/data/scripts.json', 'utf8'));
const cards = new Map(rows.map((r) => [r[0], r]));
const core = (r) => ({ code: r[0], alias: r[1], setcodes: r[2], type: r[3], level: r[4], attribute: r[5], race: BigInt(r[6]), attack: r[7], defense: r[8], lscale: r[9], rscale: r[10], link_marker: r[11] });
const name = (c) => cards.get(c)?.[13] ?? c;

const LUKIAS = 75003700;
const PHRYXUL = 84477320;
const deck = [...Array(3).fill(PHRYXUL), ...Array(37).fill(LUKIAS)];

const lib = await createCore({ sync: true });
const h = await lib.createDuel({
  flags: OcgDuelMode.MODE_MR5,
  seed: [5n, 6n, 7n, 8n],
  team1: { drawCountPerTurn: 1, startingDrawCount: 5, startingLP: 8000 },
  team2: { drawCountPerTurn: 1, startingDrawCount: 5, startingLP: 8000 },
  cardReader: (c) => (cards.get(c) ? core(cards.get(c)) : null),
  scriptReader: (n) => scripts[n.split('/').pop()] ?? null,
});
for (const s of ['constant.lua', 'utility.lua']) lib.loadScript(h, s, scripts[s]);
for (const team of [0, 1]) for (const code of deck) lib.duelNewCard(h, { team, duelist: 0, code, controller: team, location: OcgLocation.DECK, sequence: 0, position: OcgPosition.FACEDOWN_DEFENSE });
lib.startDuel(h);
let summoned = false;
for (let i = 0; i < 400; i++) {
  const st = lib.duelProcess(h);
  for (const m of lib.duelGetMessage(h)) {
    if (m.type === M.SUMMONING) console.log('summoned', name(m.code));
    if (m.type === M.CHAINING) console.log('chain link', m.chain_size, name(m.code));
    if (m.type === M.SELECT_EFFECTYN) {
      console.log('EFFECTYN', name(m.code));
      lib.duelSetResponse(h, { type: R.SELECT_EFFECTYN, yes: true });
    }
    if (m.type === M.SELECT_CHAIN) {
      console.log('SELECT_CHAIN player', m.player, 'spe_count', m.spe_count, 'forced', m.forced, 'options', m.selects.map((s) => `${name(s.code)}@${s.location}`));
      lib.duelSetResponse(h, { type: R.SELECT_CHAIN, index: m.player === 0 && m.selects.length && m.spe_count ? 0 : null });
    }
    if (m.type === M.SELECT_IDLECMD) {
      if (!summoned && m.player === 0 && m.summons.length) {
        summoned = true;
        lib.duelSetResponse(h, { type: R.SELECT_IDLECMD, action: I.SELECT_SUMMON, index: 0 });
      } else lib.duelSetResponse(h, { type: R.SELECT_IDLECMD, action: I.TO_EP, index: null });
    }
    if (m.type === M.SELECT_CARD) lib.duelSetResponse(h, { type: R.SELECT_CARD, indicies: [0] });
    if (m.type === M.SELECT_PLACE) lib.duelSetResponse(h, { type: R.SELECT_PLACE, places: [{ player: m.player, location: OcgLocation.MZONE, sequence: [0, 1, 2, 3, 4].find((s) => !(m.field_mask & (1 << s))) ?? 0 }] });
    if (m.type === M.SELECT_POSITION) lib.duelSetResponse(h, { type: R.SELECT_POSITION, position: 1 });
    if (m.type === M.MOVE && m.to.location === OcgLocation.HAND && m.from.location === OcgLocation.DECK) console.log('searched', name(m.card));
    if (m.type === M.NEW_TURN && summoned) process.exit(0);
  }
  if (st === OcgProcessResult.END) break;
}
