# Checks the duel screen fits the window at phone portrait, phone landscape and desktop sizes: no page scrolling, and
# the field, hand and choices all fully on screen. Saves a screenshot of each. Usage: py tools/layout-check.py
import json, mimetypes, os
from playwright.sync_api import sync_playwright

ROOT = 'dist'
for ext, kind in (('.wasm', 'application/wasm'), ('.mjs', 'text/javascript'), ('.json', 'application/json')):
    mimetypes.add_type(kind, ext)
DECKS = json.load(open('.cache/test-decks.json', encoding='utf8'))


def serve(route):
    url = route.request.url.split('?')[0].split('#')[0]
    f = os.path.join('.cache/images', url.rsplit('/', 1)[1]) if '/ygo-deck-odds/cards/' in url else os.path.join(ROOT, url.split('/ygo-duel/', 1)[1] or 'index.html')
    if os.path.isfile(f):
        route.fulfill(status=200, path=f, content_type=mimetypes.guess_type(f)[0] or 'application/octet-stream')
    else:
        route.fulfill(status=404, body='missing')


SIZES = [('phone-portrait', 390, 844, True), ('phone-landscape', 844, 390, True), ('desktop', 1366, 768, False), ('laptop', 1280, 650, False), ('tablet-landscape', 1024, 768, True)]
with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome')
    for name, w, h, mobile in SIZES:
        ctx = b.new_context(viewport={'width': w, 'height': h}, is_mobile=mobile, has_touch=mobile)
        ctx.route('http://localhost:8767/**', serve)
        page = ctx.new_page()
        page.goto('http://localhost:8767/ygo-duel/index.html')
        page.evaluate(f"localStorage.setItem('ygo-duel-decks', {json.dumps(json.dumps(DECKS))})")
        page.reload()
        page.get_by_role('button', name='Start duel').click(timeout=60000)
        page.wait_for_selector('.phase-strip', timeout=120000)
        page.wait_for_selector('.prompt', timeout=60000)
        page.wait_for_timeout(1800)
        box = lambda sel: page.evaluate(f"(() => {{ const r = document.querySelector('{sel}')?.getBoundingClientRect(); return r ? [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)] : null }})()")
        inside = lambda r: r is not None and r[0] >= 0 and r[1] >= 0 and r[2] <= w + 1 and r[3] <= h + 1
        parts = {k: box(s) for k, s in (('field', '.duel-field'), ('hand', '.hand'), ('prompt', '.prompt'), ('your LP', '.lp-bar.mine'), ('AI LP', '.duel-top .lp-bar'), ('phases', '.phase-strip'))}
        scrolls = page.evaluate('document.documentElement.scrollHeight > innerHeight + 1 || document.documentElement.scrollWidth > innerWidth + 1')
        print(name, f'{w}x{h}', '| page scrolls:', scrolls, '| off screen:', [k for k, r in parts.items() if not inside(r)] or 'none', '| field', parts['field'])
        page.screenshot(path=f'.cache/layout-{name}.png')
        ctx.close()
    b.close()
