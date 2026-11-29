// Packs the card database and card scripts into two files the browser loads once: public/data/cards.json and
// public/data/scripts.json, plus a manifest with their hashes (the offline cache keys on them).
// Source files live in .cache/ (see tools/fetch-data.mjs). Card databases are read in order: the main cards.cdb, then
// released sets not yet merged into it, then pre-releases; a card already read is kept. Usage: node tools/build-data.mjs
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const out = 'public/data';
mkdirSync(out, { recursive: true });

const rank = (f) => (f === 'cards.cdb' ? 0 : f.startsWith('release-') ? 1 : 2);
const files = readdirSync('.cache/cdb')
  .filter((f) => f.endsWith('.cdb'))
  .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
const rows = [];
const seen = new Set();
for (const f of files) {
  const db = new DatabaseSync(`.cache/cdb/${f}`);
  const stmt = db.prepare('select d.*, t.* from datas d join texts t on t.id = d.id');
  stmt.setReadBigInts(true);
  let added = 0;
  for (const r of stmt.all()) {
    const id = Number(r.id);
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push(r);
    added++;
  }
  db.close();
  console.log(`${f}: ${added} cards`);
}
rows.sort((a, b) => Number(a.id) - Number(b.id));
const cards = [];
for (const r of rows) {
  const setcodes = [];
  let s = BigInt(r.setcode);
  for (let i = 0; i < 4; i++, s >>= 16n) if (s & 0xffffn) setcodes.push(Number(s & 0xffffn));
  const level = Number(BigInt.asIntN(32, r.level));
  const type = Number(r.type);
  const strs = [];
  for (let i = 1; i <= 16; i++) strs.push(r[`str${i}`] ?? '');
  while (strs.length && !strs.at(-1)) strs.pop();
  // One row per card: [code, alias, setcodes, type, level, attribute, race, atk, def, lscale, rscale, linkMarker, ot, name, desc, strs]
  cards.push([
    Number(r.id),
    Number(r.alias),
    setcodes,
    type,
    level & 0xff,
    Number(r.attribute),
    Number(r.race),
    Number(r.atk),
    Number(r.def),
    (level >> 24) & 0xff,
    (level >> 16) & 0xff,
    type & 0x4000000 ? Number(r.def) : 0,
    Number(r.ot),
    r.name,
    r.desc,
    strs,
  ]);
}

const scripts = {};
const root = '.cache/CardScripts';
for (const f of readdirSync(root)) if (f.endsWith('.lua')) scripts[f] = readFileSync(`${root}/${f}`, 'utf8');
for (const f of readdirSync(`${root}/official`)) if (/^c\d+\.lua$/.test(f)) scripts[f] = readFileSync(`${root}/official/${f}`, 'utf8');
// Pre-release cards have their scripts here until they are released.
for (const f of readdirSync(`${root}/pre-release`)) if (/^c\d+\.lua$/.test(f) && !scripts[f]) scripts[f] = readFileSync(`${root}/pre-release/${f}`, 'utf8');

/**
 * Effect cards whose own number has no official script, while an official script names exactly that card on its second
 * line (its English name) under another number, as for some errata'd cards: give the card that script.
 */
{
  const named = new Map();
  for (const f of readdirSync(`${root}/official`)) {
    if (!/^c\d+\.lua$/.test(f)) continue;
    const line = scripts[f].split('\n', 3)[1] ?? '';
    const name = line.replace(/^--/, '').trim().toLowerCase();
    if (name) named.set(name, named.has(name) ? null : f);
  }
  let given = 0;
  for (const c of cards) {
    const file = `c${c[0]}.lua`;
    const normal = c[3] & 0x10 && !(c[3] & 0x1000000);
    if (scripts[file] || c[1] || normal || !(c[3] & 0x7)) continue;
    const from = named.get(c[13].toLowerCase());
    if (from) {
      scripts[file] = scripts[from];
      given++;
    }
  }
  console.log(`${given} cards given an official script filed under another number`);
}

/**
 * Cards already released in the OCG that the card database still lists only under a pre-release number and name (codes
 * from 100000000 up): find each one in YGOPRODeck's card list (.cache/ygoprodeck-all.json, when fetched) and add a row
 * under its official number and name, with the pre-release number as its alias, so decks using official numbers work.
 * Matching needs the same kind, ATK, DEF and Level, and the names sharing most of their words.
 */
const official = (() => {
  try {
    return JSON.parse(readFileSync('.cache/ygoprodeck-all.json', 'utf8')).data;
  } catch {
    return null;
  }
})();
if (official) {
  const today = new Date().toISOString().slice(0, 10);
  const byCode = new Map(cards.map((c) => [c[0], c]));
  /** Names listed under a real number, and names listed only under pre-release numbers (to their lowest one). */
  const realNames = new Set(cards.filter((c) => c[0] < 100000000).map((c) => c[13].toLowerCase()));
  const preNames = new Map();
  for (const c of cards) if (c[0] >= 100000000 && !preNames.has(c[13].toLowerCase())) preNames.set(c[13].toLowerCase(), c);
  const words = (name) => new Set(name.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !['the', 'of', 'a', 'an', 's'].includes(w)));
  const kind = (type) => (type & 1 ? 'monster' : type & 2 ? 'spell' : 'trap');
  // Pre-release entries with their own script: some carry an alias that only means "always treated as" another card.
  const temporary = cards.filter((c) => c[0] >= 100000000 && (c[1] === 0 || (c[1] < 100000000 && scripts[`c${c[0]}.lua`])));
  const taken = new Set();
  let matched = 0;
  const pair = (o, pre) => {
    taken.add(pre[0]);
    const row = [...pre];
    row[0] = o.id;
    row[1] = pre[0];
    row[13] = o.name;
    row[14] = o.desc ?? pre[14];
    cards.push(row);
    // The pre-release row shows the official name too, since duels run under the pre-release number.
    pre[13] = o.name;
    pre[14] = o.desc ?? pre[14];
    matched++;
  };
  const unlisted = official.filter((o) => {
    if (o.id >= 100000000 || o.type === 'Token' || o.type === 'Skill Card') return false;
    const ids = [o.id, ...(o.card_images ?? []).map((i) => i.id)];
    return !ids.some((id) => byCode.has(id)) && !realNames.has(o.name.toLowerCase());
  });
  // First, cards with the same name listed only under a pre-release number: the official number is that card, release
  // date or not. Then the rest by stats and name words, released cards only.
  for (const o of unlisted) {
    const exact = preNames.get(o.name.toLowerCase());
    if (exact && !taken.has(exact[0])) pair(o, exact);
  }
  for (const o of unlisted) {
    if (byCode.has(o.id) || cards.some((c) => c[0] === o.id)) continue;
    const date = o.misc_info?.[0]?.ocg_date;
    if (!date || date > today) continue;
    const okind = /Monster/.test(o.type) ? 'monster' : /Spell/.test(o.type) ? 'spell' : 'trap';
    const want = words(o.name);
    const same = temporary
      .filter((c) => !taken.has(c[0]) && kind(c[3]) === okind)
      .filter((c) => okind !== 'monster' || (c[7] === (o.atk ?? 0) && (c[3] & 0x4000000 ? c[4] === o.linkval : c[8] === (o.def ?? 0) && c[4] === (o.level ?? 0))));
    // A card listed twice under pre-release numbers (an alternate art) counts once: keep the lower number.
    const firsts = same.filter((c) => !same.some((d) => d[13] === c[13] && d[0] < c[0]));
    const scored = firsts
      .map((c) => {
        const have = words(c[13]);
        const shared = [...want].filter((w) => have.has(w)).length;
        return { c, score: shared / new Set([...want, ...have]).size };
      })
      .sort((a, b) => b.score - a.score);
    const [best, next] = scored;
    // Pre-release translations often differ from the official names, so a monster whose exact stats only one unpaired
    // pre-release card has is taken; otherwise the name has to share clearly more words than any other candidate's.
    const statsOnly = okind === 'monster' && firsts.length === 1;
    const statsAndWord = okind === 'monster' && best && best.score > 0 && (!next || next.score === 0);
    const nameWins = best && best.score >= 0.2 && (!next || best.score - next.score >= 0.1);
    if (!best || !(statsOnly || statsAndWord || nameWins)) continue;
    pair(o, best.c);
  }
  cards.sort((a, b) => a[0] - b[0]);
  console.log(`${matched} released cards matched to their pre-release entries`);
}

const write = (name, data) => {
  const text = JSON.stringify(data);
  writeFileSync(`${out}/${name}`, text);
  return { bytes: text.length, sha256: createHash('sha256').update(text).digest('hex').slice(0, 16) };
};
const manifest = { built: new Date().toISOString(), cards: write('cards.json', cards), scripts: write('scripts.json', scripts), count: cards.length };
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 1));
console.log(`${cards.length} cards, ${Object.keys(scripts).length} scripts`, manifest);
