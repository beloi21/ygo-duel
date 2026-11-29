# Plays a duel in Chrome against the AI, with a scripted "you" pressing buttons, on the built page (dist/).
# Card pictures are served from .cache/images as if from ../ygo-deck-odds/cards/. Usage: py tools/browser-test.py
import json, mimetypes, os, random, re, sys, time, urllib.request
from playwright.sync_api import sync_playwright

# DOUBLE=1 taps every button twice at once, as a hurried tap on a phone can, to check a second answer is ignored.
if os.environ.get('DOUBLE'):
    from playwright.sync_api import Locator
    Locator.click = lambda self, *a, **k: self.evaluate('e => { e.click(); e.click(); }')

ROOT = 'dist'
HOST = 'http://localhost:8766/ygo-duel/'
for ext, kind in (('.wasm', 'application/wasm'), ('.mjs', 'text/javascript'), ('.json', 'application/json')):
    mimetypes.add_type(kind, ext)

rows = json.load(open('public/data/cards.json', encoding='utf8'))
by_name = {}
for r in rows:
    # The main printing (alias 0), not an alternate-art number.
    if r[1] == 0 and (r[13] not in by_name or r[0] < by_name[r[13]]):
        by_name[r[13]] = r[0]


def ydk(main, extra):
    def codes(text):
        out = []
        for line in text.strip().splitlines():
            n, name = line.split(' ', 1)
            out += [str(by_name[name])] * int(n)
        return out
    return '#main\n' + '\n'.join(codes(main)) + '\n#extra\n' + '\n'.join(codes(extra)) + '\n!side\n'


SNAKE = ydk("""3 Snake-Eye Ash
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
3 Mystic Tomato""", """1 I:P Masquerena
1 Knightmare Phoenix
1 Accesscode Talker""")
DRACO = ydk("""3 Dracotail Lukias
3 Dracotail Phryxul
3 Dracotail Faimena
3 Dracotail Mululu
3 Dracotail Pan
3 Dracotail Urgula
3 Rahu Dracotail
3 Ketu Dracotail
3 Dracotail Horn
3 Dracotail Sting
3 Dracotail Flame
3 Ash Blossom & Joyous Spring
2 Pot of Prosperity
2 Called by the Grave""", """3 Dracotail Arthalion
3 Dracotail Shaulas
3 Dracotail Gulamel""")
BLUE = ydk("""3 Blue-Eyes White Dragon
3 The White Stone of Ancients
3 Sage with Eyes of Blue
3 Blue-Eyes Alternative White Dragon
3 Trade-In
3 Return of the Dragon Lords
3 Ash Blossom & Joyous Spring
3 Infinite Impermanence
3 Called by the Grave
2 Pot of Prosperity
3 Effect Veiler
3 Mystical Space Typhoon
3 Kuriboh
2 Sangan""", """1 Blue-Eyes Spirit Dragon
1 Knightmare Phoenix
1 I:P Masquerena""")

os.makedirs('.cache/images', exist_ok=True)
for code in {int(c) for c in re.findall(r'^\d+$', SNAKE + BLUE, re.M)}:
    f = f'.cache/images/{code}.jpg'
    if os.path.exists(f):
        continue
    for _ in range(4):
        try:
            data = urllib.request.urlopen(urllib.request.Request(f'https://images.ygoprodeck.com/images/cards_small/{code}.jpg', headers={'User-Agent': 'ygo-duel test'}), timeout=30).read()
            open(f, 'wb').write(data)
            break
        except Exception:
            time.sleep(3)


def serve(route):
    url = route.request.url.split('?')[0].split('#')[0]
    if '/ygo-deck-odds/cards/' in url:
        f = os.path.join('.cache/images', url.rsplit('/', 1)[1])
    else:
        f = os.path.join(ROOT, url.split('/ygo-duel/', 1)[1] if '/ygo-duel/' in url else '') or os.path.join(ROOT, 'index.html')
        if f.endswith(ROOT + os.sep) or f == ROOT:
            f = os.path.join(ROOT, 'index.html')
    if os.path.isfile(f):
        route.fulfill(status=200, path=f, content_type=mimetypes.guess_type(f)[0] or 'application/octet-stream')
    else:
        route.fulfill(status=404, body='missing')


def add_deck(page, name, text):
    page.locator('.add-deck').evaluate('d => d.open = true')
    page.get_by_label('Name').fill(name)
    page.get_by_label('YDKe link or .ydk text').fill(text)
    page.get_by_role('button', name='Save deck').click()


def step(page, plays, seen):
    """Makes one move as the human. Returns False when the duel is over."""
    if page.locator('.overlay h2', has_text=re.compile('win|Draw')).count():
        return False
    zones = page.locator('.zone.placeable:not(.picked)')
    if zones.count():
        seen['zone pick'] = seen.get('zone pick', 0) + 1
        zones.nth(random.randrange(zones.count())).click()
        return True
    menu = page.locator('.action-menu .btn.primary')
    if menu.count():
        seen['menu'] += 1
        menu.nth(random.randrange(menu.count())).click()
        return True
    if page.locator('.overlay').count():
        page.locator('.overlay .icon-btn').first.click()
        return True
    prompt = page.locator('.prompt')
    if page.locator('.chain-option').count():
        seen['chain prompt'] += 1
        ctx_line = page.locator('.prompt p.small.muted').first.inner_text() if page.locator('.prompt p.small.muted').count() else ''
        seen.setdefault('windows', {})
        key = ctx_line.split(' · chain')[0]
        seen['windows'][key] = seen['windows'].get(key, 0) + 1
        if random.random() < 0.6:
            page.locator('.chain-option').first.click()
        else:
            pas = prompt.get_by_role('button', name='Pass', exact=True)
            (pas if pas.count() else page.locator('.chain-option')).first.click()
        return True
    pickable = page.locator('.zone.pickable:not(.picked) > :first-child, .hand li.pickable:not(.picked) .dcard')
    confirm = prompt.get_by_role('button', name='Confirm')
    if page.locator('.zone.pickable, .hand li.pickable').count():
        seen['field pick'] += 1
        if confirm.count() and confirm.is_enabled():
            confirm.click()
        elif pickable.count():
            pickable.nth(random.randrange(pickable.count())).click()
        else:
            prompt.locator('.btn').first.click()
        return True
    rows = prompt.locator('.pick-row:not(.on)')
    if confirm.count():
        seen['list pick'] += 1
        if confirm.is_enabled():
            confirm.click()
        elif rows.count():
            rows.nth(random.randrange(rows.count())).click()
        return True
    if prompt.locator('.pick-row').count():
        prompt.locator('.pick-row').first.click()
        return True
    if prompt.get_by_label('Card name').count():
        prompt.get_by_label('Card name').fill('Ash')
        page.wait_for_timeout(200)
        prompt.locator('.announce-list .btn').first.click()
        return True
    chips = prompt.locator('.announce-chips .chip:not(.on)')
    if chips.count():
        chips.first.click()
        d = prompt.get_by_role('button', name='Declare')
        if d.is_enabled():
            d.click()
        return True
    lit = page.locator('.dcard.lit, .zone.pile.lit')
    if lit.count() and plays[0] < 6:
        plays[0] += 1
        lit.nth(random.randrange(lit.count())).click()
        return True
    phase = page.locator('.phase-actions .btn')
    for name in ['Battle Phase', 'Main Phase 2', 'End Turn']:
        b = page.locator('.phase-actions:visible, .phase-actions-inline:visible').get_by_role('button', name=name, exact=True)
        if b.count() and b.first.is_enabled():
            plays[0] = 0
            seen['phase button'] += 1
            b.first.click()
            return True
    for name in ['Yes', 'Pass']:
        b = prompt.get_by_role('button', name=name, exact=True)
        if b.count() and b.first.is_enabled():
            b.first.click()
            return True
    buttons = prompt.locator('.btn:enabled')
    if buttons.count():
        buttons.first.click()
        return True
    page.wait_for_timeout(150)
    return True


with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome')
    for name, vp, mobile in (('desktop', {'width': 1280, 'height': 1000}, False), ('mobile', {'width': 390, 'height': 844}, True)):
        if name == 'mobile' and '--both' not in sys.argv and '--mobile' not in sys.argv:
            break
        if name == 'desktop' and '--mobile' in sys.argv:
            continue
        ctx = b.new_context(viewport=vp, is_mobile=mobile, has_touch=mobile)
        ctx.route('http://localhost:8766/**', serve)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)[:200]))
        page.on('console', lambda m: errors.append(m.text[:200]) if m.type == 'error' else None)
        page.goto(HOST + 'index.html')
        page.evaluate("localStorage.setItem('ygo-duel-settings', JSON.stringify({chain: '" + os.environ.get('CHAIN', 'on') + "', speed: 'fast'}))")
        page.wait_for_selector('.setup-panel')
        add_deck(page, 'Snake-Eye (test)', DRACO if os.environ.get('DECK') == 'dracotail' else SNAKE)
        add_deck(page, 'Blue-Eyes (test)', BLUE)
        page.get_by_label('Your deck').select_option(label='Snake-Eye (test)')
        page.get_by_label('The AI’s deck').select_option(label='Blue-Eyes (test)')
        problems = page.locator('.problems').all_inner_texts()
        page.get_by_role('button', name='Start duel').click()
        t0 = time.time()
        page.wait_for_selector('.phase-strip', timeout=120000)
        print(name, 'duel ready in', round(time.time() - t0, 1), 's | deck problems:', problems)
        plays = [0]
        seen = {'menu': 0, 'chain prompt': 0, 'field pick': 0, 'list pick': 0, 'phase button': 0}
        shot = False
        moves = 0
        while time.time() - t0 < 240:
            try:
                if not step(page, plays, seen):
                    break
            except Exception as e:
                page.screenshot(path=f'.cache/duel-{name}-stuck.png')
                print(name, 'stuck:', str(e).splitlines()[0][:200], '| at', page.locator('.turn-tag').inner_text(timeout=2000) if page.locator('.turn-tag').count() else '?')
                print(name, 'prompt:', page.locator('.prompt').all_inner_texts()[:2], '| overlay:', page.locator('.overlay, .action-menu, .drawer').count())
                print(name, 'counts:', {k: page.locator(k).count() for k in ('.zone.placeable', '.zone.pickable', '.hand li.pickable', '.pick-row', '.pick-row:not(.on)', '.chain-option', '.action-menu')})
                print(name, 'error:', str(e)[:900].encode('ascii', 'replace').decode())
                print(name, 'at pickable:', page.evaluate("(() => { const d = document.querySelector('.zone.pickable .dcard, .zone.pickable'); if (!d) return null; const r = d.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return [d.tagName, d.className, r.width, r.height, t && t.className, t && t.closest('.zone') === d.closest('.zone')]; })()"))
                break
            moves += 1
            page.wait_for_timeout(60)
            turn = page.locator('.turn-tag').inner_text()
            if not shot and re.search(r'Turn ([3-9]|\d\d)', turn):
                page.wait_for_timeout(400)
                page.screenshot(path=f'.cache/duel-{name}.png', full_page=True)
                shot = True
        print(name, 'moves', moves, '| used:', seen, '|', page.locator('.turn-tag').inner_text(), '| LP', page.locator('.lp-value').all_inner_texts())
        end = page.locator('.overlay h2').all_inner_texts()
        print(name, 'end:', end, '| fits:', page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
        page.screenshot(path=f'.cache/duel-{name}-end.png', full_page=True)
        lines = page.locator('.duel-side .duel-log li').all_inner_texts()
        kinds = page.evaluate("[...document.querySelectorAll('.duel-side .duel-log li')].map(l => l.className.split(' ')[1])")
        print(name, 'log lines', len(lines), '| kinds:', {k: kinds.count(k) for k in set(kinds)})
        mine = [l for l in lines if l.startswith('Chain Link') and 'You activated Dracotail' in l]
        print(name, 'your Dracotail activations:', len(mine), '|', sorted({l.split('You activated ')[1].split(' — ')[0] for l in mine}))
        print(name, 'log sample:', [l for l in lines if 'resolves' in l or 'negated' in l or 'destroyed' in l or 'added' in l][:8])
        if not shot:
            page.screenshot(path=f'.cache/duel-{name}.png', full_page=True)
        print(name, 'errors:', errors[:8])
        ctx.close()
    b.close()
