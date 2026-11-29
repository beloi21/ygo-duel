// Downloads the sources tools/build-data.mjs packs, into .cache/: EDOPro's card scripts (ProjectIgnis/CardScripts,
// AGPL-3.0) and card databases (ProjectIgnis/BabelCDB). The databases are the main cards.cdb plus the newest sets,
// which BabelCDB keeps in separate release-*.cdb and prerelease-*.cdb files until they are merged into cards.cdb.
// Rush Duel, skill, unofficial and GOAT databases are left out. Run again to update. Usage: node tools/fetch-data.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

mkdirSync('.cache/cdb', { recursive: true });
const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'inherit' });
if (existsSync('.cache/CardScripts/.git')) git(['pull', '--ff-only', '-q'], '.cache/CardScripts');
else git(['clone', '-q', '--depth', '1', 'https://github.com/ProjectIgnis/CardScripts.git', '.cache/CardScripts']);

const list = await fetch('https://api.github.com/repos/ProjectIgnis/BabelCDB/contents', { headers: { Accept: 'application/vnd.github+json' } });
if (!list.ok) throw new Error(`BabelCDB file list: HTTP ${list.status}`);
const wanted = (await list.json())
  .map((f) => f.name)
  .filter((n) => n === 'cards.cdb' || (/^(release|prerelease)-.+\.cdb$/.test(n) && !/rush|skill/.test(n)));

for (const old of readdirSync('.cache/cdb')) if (!wanted.includes(old)) rmSync(`.cache/cdb/${old}`);
for (const name of wanted) {
  const res = await fetch(`https://raw.githubusercontent.com/ProjectIgnis/BabelCDB/master/${name}`);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  writeFileSync(`.cache/cdb/${name}`, Buffer.from(await res.arrayBuffer()));
}
// YGOPRODeck's card list, so build-data can give cards still listed under pre-release numbers their official ones.
const ygo = await fetch('https://db.ygoprodeck.com/api/v7/cardinfo.php?misc=yes', { headers: { 'User-Agent': 'ygo-duel data update' } });
if (ygo.ok) writeFileSync('.cache/ygoprodeck-all.json', Buffer.from(await ygo.arrayBuffer()));
else console.warn(`YGOPRODeck card list: HTTP ${ygo.status}; official numbers for pre-release cards are skipped`);
console.log(`Fetched card scripts and ${wanted.length} card databases: ${wanted.join(', ')}`);
