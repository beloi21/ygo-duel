# Checks the packed card data against YGOPRODeck's list of OCG-released cards (.cache/ygoprodeck-all.json, from
# https://db.ygoprodeck.com/api/v7/cardinfo.php?misc=yes): which released OCG cards are missing, and which have no
# script (so their effects won't work). Usage: py tools/check-coverage.py
import datetime, json, sys

today = datetime.date.today().isoformat()
ours = {r[0]: r for r in json.load(open('public/data/cards.json', encoding='utf8'))}
# Names count only under a real number: a deck with the official number can't use a pre-release-only entry.
our_names = {r[13].lower(): r[0] for r in ours.values() if r[0] < 100000000}
scripts = set(json.load(open('public/data/scripts.json', encoding='utf8')))
data = json.load(open('.cache/ygoprodeck-all.json', encoding='utf8'))['data']

released, missing, no_script = [], [], []
for c in data:
    misc = (c.get('misc_info') or [{}])[0]
    date = misc.get('ocg_date')
    if not date or date > today or c.get('type') in ('Skill Card', 'Token'):
        continue
    released.append(c)
    ids = [c['id']] + [i['id'] for i in c.get('card_images', [])]
    code = next((i for i in ids if i in ours), None) or our_names.get(c['name'].lower())
    if code is None:
        missing.append((date, c['id'], c['name']))
        continue
    normal = 'Normal' in c.get('type', '') and 'Pendulum' not in c.get('type', '') and 'Tuner' not in c.get('type', '')
    # A number without its own script plays as the card its alias names, when that is the same card (see the worker).
    alias = ours[code][1]
    playable = code if f'c{code}.lua' in scripts or not alias or alias not in ours or ours[alias][13] != ours[code][13] else alias
    if not normal and f'c{playable}.lua' not in scripts:
        no_script.append((date, code, c['name']))

print(f'OCG-released cards on YGOPRODeck (to {today}): {len(released)}')
print(f'Missing from the packed data: {len(missing)}')
for m in sorted(missing)[-40:]:
    print('  missing', *m)
print(f'In the data but without a script (effects won\'t work): {len(no_script)}')
for m in sorted(no_script)[-40:]:
    print('  no script', *m)
sys.exit(0)
