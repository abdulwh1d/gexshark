import asyncio, glob, json, subprocess, os, time
from playwright.async_api import async_playwright
ROOT = '/home/claude/gexshark'; OUT = ROOT + '/test/out'; os.makedirs(OUT, exist_ok=True)
IMGS = sorted(glob.glob('/mnt/user-data/uploads/*-image.jpg'))[:3] or [ROOT + '/og.png'] * 3
FAKE = open(ROOT + '/test/fake-supabase.js').read()
import socket
with socket.socket() as _s:
    _s.bind(('127.0.0.1', 0)); PORT = _s.getsockname()[1]
srv = subprocess.Popen(['node', ROOT + '/test/devserver.mjs'], env={**os.environ, 'FAKE_SB': '1', 'PORT': str(PORT)}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
BASE = f'http://localhost:{PORT}'
errors = []
def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: errors.append(msg)
async def page_for(b, w, h):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2 if w < 500 else 1)
    await ctx.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm', lambda r: r.fulfill(status=200, content_type='text/javascript', body=FAKE))
    p = await ctx.new_page()
    p.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    p.on('console', lambda m: errors.append('console.' + m.type + ': ' + m.text) if m.type == 'error' else None)
    return p
async def scan_three(p):
    await p.goto(BASE + '/#/scan'); await p.wait_for_selector('#drop')
    await p.set_input_files('#files', IMGS)
    await p.wait_for_function("document.querySelectorAll('#uploads .st.ok').length === 3", timeout=30000)
    spots = await p.eval_on_selector_all('#spots input', 'els => els.map(e => e.value)')
    return spots
async def main():
    async with async_playwright() as pw:
        b = await pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        # ---- desktop: home + guest flow
        p = await page_for(b, 1280, 900)
        await p.goto(BASE + '/'); await p.wait_for_timeout(400)
        await p.screenshot(path=OUT + '/home-desktop.png', full_page=True)
        check(await p.is_visible('#view-home h1'), 'home renders')
        spots = await scan_three(p)
        print('  spots', spots)
        check(len(spots) == 3 and abs(float(spots[2]) - 7368.9) < 1 and spots[0] == '27255', 'spots prefilled (SPX from parity, NDX from the screenshot)')
        await p.click('#go'); await p.wait_for_timeout(100)
        check('NQ price' in (await p.inner_text('#go-error')), 'asks for NQ before computing')
        await p.fill('#nq-price', '27290.5'); await p.click('#go')
        await p.wait_for_selector('#results:not([hidden])')
        await p.wait_for_function("document.querySelectorAll('#r-news li').length >= 2", timeout=5000)
        head = await p.inner_text('#r-headline'); print('  headline:', head)
        rows = await p.eval_on_selector_all('#r-ladder tbody tr', 'els => els.map(e => e.innerText.replace(/\\s+/g, " "))')
        print('  ladder rows', len(rows)); [print('   ', r[:110]) for r in rows[:6]]
        check(len(rows) >= 10, 'ladder has levels')
        check(len(await p.query_selector_all('#r-cards .card')) == 2, 'two regime cards')
        check(len(await p.query_selector_all('#r-tabs .tab')) == 3, 'three montage tabs')
        await p.fill('#cv-k', '7400'); await p.select_option('#cv-und', 'SPX')
        await p.fill('#cv-k', '7400'); conv = await p.inner_text('#cv-out'); print('  converter:', conv.replace('\n', ' | '))
        await p.screenshot(path=OUT + '/results-desktop.png', full_page=True)
        await p.click('#save'); await p.wait_for_timeout(200)
        check('#/history/local-' in p.url and (await p.inner_text('#save')) == 'Saved', 'guest save on device')
        await p.goto(BASE + '/#/history'); await p.wait_for_selector('#history-list a')
        await p.click('#history-list a'); await p.wait_for_selector('#results:not([hidden])')
        check(len(await p.query_selector_all('#r-ladder tbody tr')) == len(rows), 'reopened guest scan from history')
        # ---- account flow
        await p.goto(BASE + '/#/account?mode=signup'); await p.wait_for_selector('#signup-form:not([hidden])')
        f = '#signup-form '
        await p.fill(f + '[name=email]', 'trader@example.com'); await p.fill(f + '[name=password]', 'longpassword1'); await p.fill(f + '[name=confirm]', 'longpassword2'); await p.check(f + '[name=terms]')
        await p.click(f + 'button[type=submit]'); check('match' in await p.inner_text(f + '.error'), 'password mismatch caught')
        await p.fill(f + '[name=confirm]', 'longpassword1'); await p.click(f + 'button[type=submit]')
        await p.wait_for_selector('#check-email:not([hidden])'); check(True, 'check-your-email shown after sign up')
        await p.evaluate("window.__fakeConfirm('trader@example.com')")
        await p.goto(BASE + '/#/account?mode=login'); await p.wait_for_selector('#login-form:not([hidden])')
        await p.fill('#login-form [name=email]', 'trader@example.com'); await p.fill('#login-form [name=password]', 'longpassword1'); await p.click('#login-form button[type=submit]')
        await p.wait_for_function("location.hash === '#/scan'"); check((await p.inner_text('#nav-account')) == 'Account', 'logged in')
        await scan_three(p); await p.fill('#nq-price', '27290.5'); await p.click('#go'); await p.wait_for_selector('#results:not([hidden])')
        check((await p.inner_text('#save')) == 'Save to history', 'save label for accounts')
        await p.click('#save'); await p.wait_for_function("location.hash.startsWith('#/history/scan-')", timeout=5000); check(True, 'saved to account')
        await p.goto(BASE + '/#/history'); await p.wait_for_selector('#history-list a')
        items = await p.eval_on_selector_all('#history-list a', 'els => els.map(e => e.getAttribute("href"))'); print('  history', items)
        check(any(i.startswith('#/history/scan-') for i in items) and any('local-' in i for i in items), 'history lists account + device scans')
        await p.click('#history-list a[href^="#/history/scan-"]'); await p.wait_for_selector('#r-images:not([hidden])', timeout=5000); check(True, 'saved screenshots shown')
        await p.goto(BASE + '/#/account'); await p.click('#logout'); await p.wait_for_timeout(200)
        check((await p.inner_text('#nav-account')) == 'Log in', 'logged out')
        # ---- phone
        m = await page_for(b, 390, 844)
        await m.goto(BASE + '/'); await m.wait_for_timeout(300)
        await m.screenshot(path=OUT + '/home-phone.png', full_page=True)
        await scan_three(m); await m.screenshot(path=OUT + '/scan-phone.png', full_page=True)
        await m.fill('#nq-price', '27290.5'); await m.click('#go'); await m.wait_for_selector('#results:not([hidden])'); await m.wait_for_timeout(300)
        await m.screenshot(path=OUT + '/results-phone.png', full_page=True)
        sw = await m.evaluate('document.documentElement.scrollWidth'); check(sw <= 390, f'no sideways scroll on phone ({sw})')
        await b.close()
    print('\nERRORS:' if errors else '\nALL E2E CHECKS PASSED', *errors, sep='\n  ')
try:
    asyncio.run(main())
finally:
    srv.kill()
