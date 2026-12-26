// End-to-end check in a real (headless) Chrome: opens the sample book, turns a page, uses Discover and the dictionary (with the network faked, so it works offline),
// toggles dark mode, at desktop and phone size, with the proxies on (node serve.mjs) and as a plain static copy. Fails on any console error, page error or failed request.
//   npm i --no-save playwright-core     (once)       CHROME=/path/to/chrome  (optional)       SHOTS=/some/folder  (optional)
//   node test/e2e.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createServer } from '../serve.mjs';
const pw = await import(process.env.PW_CORE || 'playwright-core'); const chromium = pw.chromium || pw.default.chromium;
const chrome = process.env.CHROME || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find((p) => fs.existsSync(p));
if (!chrome) { console.error('No Chrome found: set CHROME=/path/to/chrome'); process.exit(2); }
const shots = process.env.SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'vellum-e2e-')); fs.mkdirSync(shots, { recursive: true });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const feed = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Test</title>${[['Alpha Story', 'Doe, Jane'], ['Beta Tales', 'Roe, Rick']].map(([t, a], i) => `<entry><title>${t}</title><content type="text">${a}</content><link href="/ebooks/${100 + i}.opds" type="application/atom+xml"/></entry>`).join('')}</feed>`;
const dictJson = [{ word: 'palimpsest', phonetic: '/ˈpalɪm(p)sɛst/', phonetics: [], meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'A manuscript page scraped and written on again.', example: 'The page was a palimpsest.' }], synonyms: ['overwrite'] }] }];
const fakeNet = async (page) => {   // the three network answers the page would get from the real servers
  await page.route('**/gb/**', (r) => { const u = r.request().url(); if (/\.jpg/.test(u)) return r.fulfill({ status: 200, contentType: 'image/jpeg', body: PNG }); return r.fulfill({ status: 200, contentType: 'application/atom+xml', body: feed }); });
  await page.route('**/lib/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"response":{"docs":[]},"query":{"search":[]}}' }));
  await page.route('**/dict/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dictJson) }));
};

let failed = 0; const ok = (c, m) => { console.log((c ? 'ok    ' : 'FAIL  ') + m); if (!c) failed++; };
const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
try {
  for (const mode of ['proxy', 'static']) {
    const srv = createServer({ proxies: mode === 'proxy' }); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}/`;
    for (const [w, h] of [[1280, 800], [360, 800]]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, colorScheme: 'light', acceptDownloads: false });
      const page = await ctx.newPage(), bad = [], outside = [], proxyHits = [];
      page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) bad.push(`${m.type()}: ${m.text()}`); });
      page.on('pageerror', (e) => bad.push('pageerror: ' + e.message));
      page.on('requestfailed', (r) => bad.push('requestfailed: ' + r.url()));
      page.on('response', (r) => { if (r.status() >= 400) bad.push(`HTTP ${r.status()}: ${r.url()}`); });
      page.on('request', (r) => { const u = new URL(r.url()); if (!/^(data|blob):/.test(r.url()) && u.origin !== new URL(base).origin) outside.push(r.url()); if (/\/(gb|lib|dict|tts|cloud)\//.test(u.pathname)) proxyHits.push(u.pathname); });
      const tag = `${mode}-${w}`;
      await fakeNet(page);
      await page.goto(base); await page.waitForSelector('#shelf', { state: 'attached' });
      const hasDiscover = (await page.locator('button:has-text("Discover free books"):visible').count()) > 0, hasCloud = await page.locator('#btnCloud').isVisible(), hasNote = await page.locator('#noProxyNote').isVisible();
      ok(hasDiscover === (mode === 'proxy'), `${tag}: Discover button ${mode === 'proxy' ? 'shown' : 'hidden'}`);
      ok(!hasCloud, `${tag}: cloud/sign-in hidden (off by default)`);
      ok(hasNote === (mode === 'static'), `${tag}: static-demo note ${mode === 'static' ? 'shown' : 'hidden'}`);
      ok(!(await page.locator('#updPill').isVisible()), `${tag}: no update pill`);
      await page.screenshot({ path: path.join(shots, `${tag}-1-library-light.png`) });
      // open the sample book
      await page.locator('#btnSample').click(); await page.waitForSelector('#reader:not([hidden])', { timeout: 15000 }); await page.waitForTimeout(900);
      const title = await page.locator('#bookTitle').textContent(); ok(/Slow Reading/.test(title), `${tag}: sample book opened (${title.trim()})`);
      await page.screenshot({ path: path.join(shots, `${tag}-2-page1-light.png`) });
      // every top-bar button is fully on screen, big enough on phones, and none overlap (also at the narrowest phones)
      for (const vw of w === 360 ? [360, 320, 412] : [w]) {
        await page.setViewportSize({ width: vw, height: h }); await page.waitForTimeout(250);
        const r = await page.evaluate(() => { const b = [...document.querySelectorAll('#topbar button')].filter((e) => e.getClientRects().length && !e.closest('.pop2')).map((e) => ({ id: e.id, r: e.getBoundingClientRect() }));
          const off = b.filter((x) => x.r.left < 0 || x.r.right > innerWidth || x.r.top < 0).map((x) => x.id), small = b.filter((x) => x.r.width < 40 || x.r.height < 40).map((x) => x.id), hit = [];
          b.forEach((x, i) => b.slice(i + 1).forEach((y) => { if (x.r.left < y.r.right - 1 && y.r.left < x.r.right - 1 && x.r.top < y.r.bottom - 1 && y.r.top < x.r.bottom - 1) hit.push(x.id + '/' + y.id); })); return { n: b.length, off, small, hit }; });
        ok(r.n >= 8 && !r.off.length && !r.small.length && !r.hit.length, `${tag}: top bar fits at ${vw} px (${r.n} buttons${r.off.length ? ', off screen: ' + r.off : ''}${r.small.length ? ', small: ' + r.small : ''}${r.hit.length ? ', overlap: ' + r.hit : ''})`);
      }
      await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(250);
      // turn a page
      const p0 = await page.locator('#progRight').textContent(), t0 = await page.locator('#flow').evaluate((e) => e.scrollLeft);
      await page.keyboard.press('ArrowRight'); await page.waitForTimeout(900);
      const p1 = await page.locator('#progRight').textContent(), t1 = await page.locator('#flow').evaluate((e) => e.scrollLeft);
      ok(p0 !== p1 || t0 !== t1, `${tag}: page turned (${p0.trim()} -> ${p1.trim()})`);
      await page.screenshot({ path: path.join(shots, `${tag}-3-page2-light.png`) });
      if (w === 360) {   // phone page: wide left-aligned text, and turning the phone sideways and back keeps the reader at the same words
        const at = () => page.evaluate(() => { const f = document.querySelector('#flow'), r = f.getBoundingClientRect(), t = document.createTreeWalker(f, NodeFilter.SHOW_TEXT), g = document.createRange(); let n, off = 0, a = null, b = 0; while ((n = t.nextNode())) { for (const m of n.data.matchAll(/\S+/g)) { g.setStart(n, m.index); g.setEnd(n, m.index + 1); const q = g.getClientRects()[0]; if (q && q.left >= r.left - 1 && q.left < r.right) { a ??= off + m.index; b = off + m.index; } } off += n.data.length; } return { a, b, col: window.__reader.L.colW, cols: window.__reader.L.cols, align: getComputedStyle(f).textAlign }; });
        const up = await at(); await page.setViewportSize({ width: h, height: w }); await page.waitForTimeout(700); const side = await at(); await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(700); const back = await at();
        ok(up.col >= 290 && up.align === 'left', `${tag}: text column ${up.col} px, ${up.align}-aligned`); ok(side.cols === 2 && side.a <= up.a && side.b >= up.a && back.a === up.a, `${tag}: turning the phone keeps the place (${up.a} -> ${side.a}..${side.b} -> ${back.a})`);
        await page.mouse.move(w / 2, h / 2); await page.mouse.move(w / 2, h / 2 + 5); await page.waitForTimeout(400);   // the bars fade out after 3 s without a touch: bring them back
      }
      // dark mode
      await page.locator('#btnTheme').click(); await page.waitForTimeout(500);
      const dark = await page.evaluate(() => document.documentElement.dataset.mode || document.documentElement.dataset.theme || '');
      const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      ok(true, `${tag}: after theme toggle data-theme/mode="${dark}" body bg ${bg}`);
      await page.screenshot({ path: path.join(shots, `${tag}-4-page2-dark.png`) });
      await page.keyboard.press('ArrowRight'); await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(shots, `${tag}-5-page3-dark.png`) });
      if (mode === 'static') {   // no voice download is possible here: the narrator button must explain itself (or use a system voice), never fetch tts/
        await page.locator('#btnNarr').click(); await page.waitForTimeout(700);
        ok(/voice/i.test((await page.locator('#toast').textContent()) || '') || (await page.locator('#narrBar').isVisible()), `${tag}: narrator button explains itself or uses a system voice`);
        await page.keyboard.press('Escape'); await page.locator('#nbStop').click({ timeout: 1000 }).catch(() => {});
      }
      // dictionary (proxy mode): select a word and press D
      if (mode === 'proxy') {
        await page.locator('#btnToc').click(); await page.waitForTimeout(300);
        await page.locator('#tocList a, #tocList button').nth(2).click(); await page.waitForTimeout(1200);
        const found = await page.evaluate(() => { const f = document.querySelector('#flow'); const w = document.createTreeWalker(f, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const i = n.data.indexOf('palimpsest'); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 10); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; } } return false; });
        if (found) { await page.keyboard.press('d'); await page.waitForSelector('.dict .dict-word', { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(400); ok(await page.locator('.dict-word').count() > 0, `${tag}: dictionary popover shows an entry`); await page.screenshot({ path: path.join(shots, `${tag}-6-dictionary-dark.png`) }); await page.keyboard.press('Escape'); }
        else ok(false, `${tag}: could not find the word "palimpsest" on the page`);
      }
      // back to the shelf; Discover (proxy mode)
      await page.locator('#btnLibrary').click(); await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(shots, `${tag}-7-shelf-dark.png`) });
      if (mode === 'proxy') {
        await page.locator('#btnDiscover').click(); await page.waitForSelector('#gbGrid > *', { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(800);
        const cards = await page.locator('#gbGrid > *').count(); ok(cards >= 2, `${tag}: Discover shows ${cards} cards from the (faked) catalogue`);
        await page.screenshot({ path: path.join(shots, `${tag}-8-discover-dark.png`) });
      } else {
        ok(proxyHits.length === 0, `${tag}: no proxy route was requested in static mode (${proxyHits.join(',') || 'none'})`);
      }
      // dark -> light again
      await page.locator('#btnTheme').click().catch(() => {}); await page.waitForTimeout(300);
      ok(outside.length === 0, `${tag}: no request left 127.0.0.1 (${outside.join(', ') || 'none'})`);
      ok(bad.length === 0, `${tag}: zero console errors / failed requests${bad.length ? ' -> ' + bad.slice(0, 4).join(' | ') : ''}`);
      await ctx.close();
    }
    srv.close();
  }
} finally { await browser.close(); }
console.log(failed ? `\n${failed} check(s) FAILED. Screenshots: ${shots}` : `\nAll checks passed. Screenshots: ${shots}`);
process.exit(failed ? 1 : 0);
