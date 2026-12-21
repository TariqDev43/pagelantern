// The optional natural-voice engine, in a real (headless) Chrome with the network faked. Checks that the app works with no engine, that nothing is downloaded
// until Download is pressed, that a good download is checked, cached and then reused, that a wrong hash is refused (never cached, never run), and that
// copies installed earlier (old storage) are still found.
//   PAGELANTERN_ENGINE_COPY=/path/to/kokoro.web.js   (a copy of kokoro-js 1.2.1 dist/kokoro.web.js; the download tests are skipped without it)
//   npm i --no-save playwright-core ; node test/engine-e2e.mjs        CHROME=/path/to/chrome (optional)  SHOTS=/folder (optional)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
import { createServer } from '../serve.mjs';
const pw = await import(process.env.PW_CORE || 'playwright-core'), chromium = pw.chromium || pw.default.chromium;
const chrome = process.env.CHROME || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!chrome) { console.error('No Chrome found: set CHROME=/path/to/chrome'); process.exit(2); }
const shots = process.env.SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'pagelantern-engine-')); fs.mkdirSync(shots, { recursive: true });
const COPY = process.env.PAGELANTERN_ENGINE_COPY, real = COPY && fs.existsSync(COPY) ? fs.readFileSync(COPY) : null;
const PIN = '6067712fe4c43cdb36c762f860a5ab8d96ea1d9c8882466438eb9f3d0d20be8f';
if (real && crypto.createHash('sha256').update(real).digest('hex') !== PIN) { console.error('PAGELANTERN_ENGINE_COPY is not the pinned file'); process.exit(2); }

let failed = 0; const ok = (c, m) => { console.log((c ? 'ok    ' : 'FAIL  ') + m); if (!c) failed++; };
const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
const watch = (page, tag) => { const s = { bad: [], tts: [], texts: [] };
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) s.bad.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => s.bad.push('pageerror: ' + e.message));
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.includes('/tts/')) s.tts.push(u.pathname); });
  return s; };
const openSample = async (page, base) => { await page.goto(base); await page.waitForSelector('#shelf', { state: 'attached' }); await page.locator('#btnSample').click(); await page.waitForSelector('#reader:not([hidden])', { timeout: 15000 }); await page.waitForTimeout(700); };
const engineCached = (page) => page.evaluate(async () => { const c = await caches.open('vellum-tts-v1'); const r = await c.match('https://vellum.invalid/engine/kokoro.web.js'); return r ? new Uint8Array(await r.arrayBuffer()).length : 0; });
const ensureBook = async (page) => { await page.waitForSelector('#shelf', { state: 'attached' }); await page.waitForTimeout(1500); if (!(await page.locator('#reader').isVisible())) await page.locator('#btnSample').click(); await page.waitForSelector('#reader:not([hidden])', { timeout: 15000 }); await page.waitForTimeout(500); };   // a reload reopens the last book
const barText = (page) => page.locator('#nbText').textContent();
// the voice files are not part of this test: the faked route answers 404, which shows that the engine itself was loaded and ran (it asked for its model)
const fakeTts = async (page, engineBytes, counts) => {
  await page.route('**/tts/engine/kokoro.web.js', (r) => { counts.engine++; return r.fulfill({ status: 200, contentType: 'text/javascript', body: engineBytes }); });
  await page.route('**/tts/hf/**', (r) => { counts.hf++; return r.fulfill({ status: 404, body: 'no' }); });
  await page.route('**/tts/ort/**', (r) => r.fulfill({ status: 404, body: 'no' }));
};

// 1) a plain static copy: no engine, no proxies, everything else works
{
  const srv = createServer({ proxies: false }); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}/`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage(), s = watch(page);
  await openSample(page, base); await page.locator('#btnNarrCfg').click(); await page.waitForSelector('#narrPanel:not([hidden])');
  ok(!(await page.locator('#narrEngRow').isVisible()), 'static copy: no natural-voice download row (system voices only)');
  ok((await page.locator('#narrVoice option[value^="k:"]').count()) === 0, 'static copy: no natural voices listed');
  ok(s.tts.length === 0, 'static copy: no /tts/ request at all');
  await page.screenshot({ path: path.join(shots, 'static-narrator-panel.png') });
  ok(s.bad.length === 0, 'static copy: no console errors' + (s.bad.length ? ' ' + s.bad.join(' | ') : '')); await ctx.close(); srv.close();
}

// 2) the local server, engine NOT installed: the app works, the state is clear, and nothing is downloaded until Download is pressed
for (const [w, h, scheme] of [[1366, 768, 'light'], [360, 740, 'dark']]) {
  const srv = createServer({ proxies: true }); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}/`;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme }), page = await ctx.newPage(), s = watch(page), counts = { engine: 0, hf: 0 };
  await fakeTts(page, real || Buffer.from('x'), counts); const tag = `${w}-${scheme}`;
  await openSample(page, base);
  ok(await page.locator('#btnNarr').isVisible(), `${tag}: narrator button present`);
  await page.locator('#btnNarr').click(); await page.waitForSelector('#narrBar:not([hidden])'); await page.waitForTimeout(500);
  const t = await barText(page); ok(/Natural voices are not installed/.test(t) && /117 MB/.test(t), `${tag}: bar says "${t.trim()}"`);
  ok(await page.locator('#nbGet').isVisible() && /117 MB/.test(await page.locator('#nbGet').textContent()), `${tag}: Download button shows its size (${(await page.locator('#nbGet').textContent()).trim()})`);
  ok(s.tts.length === 0 && counts.engine === 0, `${tag}: nothing was fetched before Download (${s.tts.length} /tts/ requests)`);
  await page.screenshot({ path: path.join(shots, `engine-missing-${tag}.png`) });
  // the rest of the app still works: turn a page
  await page.locator('#nbStop').click(); await page.waitForTimeout(200); const a = await page.locator('#progRight').textContent(); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(900);
  ok((await page.locator('#progRight').textContent()) !== a, `${tag}: reading still works without the engine`);
  await page.locator('#btnNarrCfg').click(); await page.waitForSelector('#narrPanel:not([hidden])'); await page.waitForTimeout(300);
  ok(await page.locator('#narrEngRow').isVisible() && /Not installed/.test(await page.locator('#narrEngInfo').textContent()), `${tag}: panel row says "${(await page.locator('#narrEngInfo').textContent()).trim()}"`);
  await page.screenshot({ path: path.join(shots, `engine-panel-${tag}.png`) });
  ok(s.bad.length === 0, `${tag}: no console errors` + (s.bad.length ? ' ' + s.bad.join(' | ') : '')); await ctx.close(); srv.close();
}

if (!real) console.log('skip  download tests: set PAGELANTERN_ENGINE_COPY to a copy of kokoro-js 1.2.1 dist/kokoro.web.js');
else {
  // 3) Download: checked, cached, then reused (the second visit never asks the route again)
  const srv = createServer({ proxies: true }); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}/`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage(), s = watch(page), counts = { engine: 0, hf: 0 };
  await fakeTts(page, real, counts); await openSample(page, base);
  await page.locator('#btnNarr').click(); await page.waitForSelector('#nbGet:not([hidden])'); await page.locator('#nbGet').click();
  await page.waitForFunction(() => /could not|not installed|Reading|Preparing/i.test(document.querySelector('#nbText').textContent), null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  ok(counts.engine === 1, `download: the engine route was asked once (${counts.engine})`);
  ok((await engineCached(page)) === real.length, `download: engine stored in the device cache (${await engineCached(page)} bytes)`);
  ok(counts.hf >= 1, `download: the engine loaded and ran (it asked for its voice model ${counts.hf}x; the fake answers 404)`);
  ok(!/checksum/.test(await barText(page)), 'download: no checksum complaint');
  await page.screenshot({ path: path.join(shots, 'engine-after-download.png') });
  const before = counts.engine; await page.reload(); await ensureBook(page);
  await page.locator('#btnNarrCfg').click(); await page.waitForSelector('#narrPanel:not([hidden])'); await page.waitForTimeout(400);
  ok(/Installed/.test(await page.locator('#narrEngInfo').textContent()), `cache: after a reload the panel says "${(await page.locator('#narrEngInfo').textContent()).trim()}"`);
  await page.locator('#narrGo').click(); await page.waitForTimeout(2500);
  ok(counts.engine === before, `cache: the engine was not downloaded again (${counts.engine} request total)`);
  ok(!(await page.locator('#nbGet').isVisible()), 'cache: no Download button once installed');
  await ctx.close(); srv.close();

  // 4) a wrong hash is refused by the page too (even if the route were fooled): nothing cached, nothing run
  for (const [name, bytes] of [['one changed byte', (() => { const b = Buffer.from(real); b[1000] ^= 1; return b; })()], ['an empty file', Buffer.alloc(0)], ['other code', Buffer.from('self.postMessage({t:"owned"});export const KokoroTTS = class {}; export const env = {};')]]) {
    const srv2 = createServer({ proxies: true }); await new Promise((r) => srv2.listen(0, '127.0.0.1', r)); const b2 = `http://127.0.0.1:${srv2.address().port}/`;
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } }), p2 = await ctx2.newPage(), s2 = watch(p2), c2 = { engine: 0, hf: 0 };
    await fakeTts(p2, bytes, c2); await openSample(p2, b2);
    await p2.locator('#btnNarr').click(); await p2.waitForSelector('#nbGet:not([hidden])'); await p2.locator('#nbGet').click();
    await p2.waitForFunction(() => /could not|checksum/i.test(document.querySelector('#nbText').textContent), null, { timeout: 20000 }).catch(() => {}); await p2.waitForTimeout(500);
    ok((await engineCached(p2)) === 0, `wrong hash (${name}): nothing was cached`);
    ok(c2.hf === 0, `wrong hash (${name}): the engine never ran (no voice model request)`);
    ok(/checksum|could not/i.test(await barText(p2)), `wrong hash (${name}): the user sees "${(await barText(p2)).trim().slice(0, 110)}"`);
    ok(await p2.locator('#narrBar').isVisible(), `wrong hash (${name}): the narrator bar stays up with the error (the system-voice button shows when the device has voices)`);
    await ctx2.close(); srv2.close();
  }
}

// 5) copies installed earlier: their storage is found. They hold the voice model (cache 'transformers-cache'), the ONNX file and settings, but no engine yet.
{
  const srv = createServer({ proxies: true }); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}/`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage(), s = watch(page);
  await page.goto(base); await page.waitForSelector('#shelf', { state: 'attached' });
  await page.evaluate(async () => {
    localStorage.setItem('reader.narr', JSON.stringify({ voice: 'k:am_adam', speed: 1.25, used: true }));
    const c = await caches.open('transformers-cache'); await c.put('https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model_quantized.onnx', new Response(new Uint8Array(16)));
  });
  await page.reload(); await ensureBook(page);
  await page.locator('#btnNarrCfg').click(); await page.waitForSelector('#narrPanel:not([hidden])'); await page.waitForTimeout(400);
  ok((await page.locator('#narrVoice').inputValue()) === 'k:am_adam', 'old storage: the saved voice (Adam) is still selected');
  ok((await page.locator('#narrSpeed').inputValue()) === '1.25', 'old storage: the saved speed (1.25) is still set');
  const info = await page.locator('#narrEngInfo').textContent(); ok(/Not installed\. 2 MB/.test(info), `old storage: the voice model was found, so only the 2 MB engine is offered ("${info.trim()}")`);
  await page.screenshot({ path: path.join(shots, 'old-install-panel.png') });
  ok(s.bad.length === 0, 'old storage: no console errors' + (s.bad.length ? ' ' + s.bad.join(' | ') : '')); await ctx.close(); srv.close();
}
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall ok'); console.log('screenshots:', shots); process.exit(failed ? 1 : 0);
