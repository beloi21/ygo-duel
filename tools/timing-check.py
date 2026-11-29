# Times your first moves on a phone-sized screen with the CPU slowed down like a mid-range phone: from tapping an
# action until the duel asks you something again, with the main thread's busy time and the field's width. Usage: py tools/timing-check.py [normal|fast|instant] [slowdown]
import json, mimetypes, os, sys, time
from playwright.sync_api import sync_playwright

ROOT = 'dist'
for ext, kind in (('.wasm', 'application/wasm'), ('.mjs', 'text/javascript'), ('.json', 'application/json')):
    mimetypes.add_type(kind, ext)
DECKS = json.load(open('.cache/test-decks.json', encoding='utf8'))
SPEED = sys.argv[1] if len(sys.argv) > 1 else 'normal'
SLOW = int(sys.argv[2]) if len(sys.argv) > 2 else 4


def serve(route):
    url = route.request.url.split('?')[0].split('#')[0]
    f = os.path.join('.cache/images', url.rsplit('/', 1)[1]) if '/ygo-deck-odds/cards/' in url else os.path.join(ROOT, url.split('/ygo-duel/', 1)[1] or 'index.html')
    if os.path.isfile(f):
        route.fulfill(status=200, path=f, content_type=mimetypes.guess_type(f)[0] or 'application/octet-stream')
    else:
        route.fulfill(status=404, body='missing')


def ready(page):
    """True when the duel waits for you: a question, a zone to tap, or your move."""
    return page.evaluate("!!document.querySelector('.prompt, .zone.placeable') && !document.querySelector('.thinking')")


with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome')
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    ctx.route('http://localhost:8768/**', serve)
    page = ctx.new_page()
    page.goto('http://localhost:8768/ygo-duel/index.html')
    page.evaluate(f"localStorage.setItem('ygo-duel-decks', {json.dumps(json.dumps(DECKS))}); localStorage.setItem('ygo-duel-settings', JSON.stringify({{chain: 'auto', speed: '{SPEED}'}}))")
    page.reload()
    cdp = ctx.new_cdp_session(page)
    cdp.send('Emulation.setCPUThrottlingRate', {'rate': SLOW})
    t0 = time.time()
    page.get_by_role('button', name='Start duel').click(timeout=60000)
    page.wait_for_selector('.phase-strip', timeout=180000)
    page.wait_for_function("!!document.querySelector('.prompt') && !document.querySelector('.thinking')", timeout=180000, polling=50)
    print(f'speed {SPEED}, CPU {SLOW}x slower | duel ready after {time.time() - t0:.1f} s')
    cdp.send('Performance.enable')
    def met():
        return {m['name']: m['value'] for m in cdp.send('Performance.getMetrics')['metrics']}
    for move in range(6):
        m0 = met()
        if page.locator('.zone.placeable').count():
            what = 'zone'
            t = time.time()
            page.locator('.zone.placeable').first.click()
        else:
            lit = page.locator('.hand .dcard.lit, .zone .dcard.lit')
            opts = page.locator('.chain-option')
            if opts.count():
                what = 'chain: ' + opts.first.inner_text().split('\n')[0]
                t = time.time()
                opts.first.click()
            elif lit.count():
                lit.first.click()
                btn = page.locator('.action-menu .btn.primary').first
                what = btn.inner_text()
                t = time.time()
                btn.click()
            else:
                btns = page.locator('.prompt .btn:enabled, .phase-actions .btn')
                what = btns.first.inner_text()
                t = time.time()
                btns.first.click()
        try:
            page.wait_for_function("(!!document.querySelector('.prompt') || !!document.querySelector('.zone.placeable')) && !document.querySelector('.thinking')", timeout=120000, polling=50)
        except Exception:
            print('  no answer within 2 minutes after', what)
            break
        m1 = met()
        d = {k: round(m1[k] - m0[k], 2) for k in ('ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration') if k in m1}
        print(f'  move {move + 1}: {what!r} -> asked again after {time.time() - t:.2f} s | field {page.evaluate("Math.round(document.querySelector('.duel-field').getBoundingClientRect().width) + ' rows ' + [...document.querySelector('.duel-main').querySelectorAll(':scope > *, :scope > .duel-left > *, :scope > .duel-right > *')].filter(e => getComputedStyle(e).display !== 'contents' && e.offsetParent).map(e => e.className.split(' ')[0] + ':' + e.offsetHeight).join(',')")}px | main thread busy {d} | layouts {m1["LayoutCount"] - m0["LayoutCount"]:.0f} styles {m1["RecalcStyleCount"] - m0["RecalcStyleCount"]:.0f} | nodes {m1["Nodes"]:.0f}')
    b.close()
