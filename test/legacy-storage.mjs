// Old storage test: a book, highlights, a note, a bookmark, reading position and settings saved by the old Vellum 1.8.2 must open in Pagelantern.
// The fixture is a real dump from the old app with an invented test book (test/fixtures/README.md). Headless Chrome, local server on 127.0.0.1 only.
//   node test/legacy-storage.mjs      (CHROME=/path/to/chrome and PW_CORE=/path/to/playwright-core/index.js if needed)
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { createServer } from '../serve.mjs';
const pw = await import(process.env.PW_CORE || 'playwright-core'); const chromium = pw.chromium || pw.default.chromium;
const chrome = process.env.CHROME || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find((p) => fs.existsSync(p));
if (!chrome) { console.error('No Chrome found: set CHROME=/path/to/chrome'); process.exit(2); }
const fx = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'old-vellum-1.8.2-storage.json'), 'utf8'));
const shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
let failed = 0; const ok = (c, m) => { console.log((c ? 'ok    ' : 'FAIL  ') + m); if (!c) failed++; };
const srv = createServer({ proxies: false }); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}/`;
const br = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
try {
  const ctx = await br.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' }); const page = await ctx.newPage(); const bad = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) bad.push(m.text()); }); page.on('pageerror', (e) => bad.push(e.message)); page.on('requestfailed', (r) => bad.push('requestfailed ' + r.url()));
  // 1. write exactly what the old app wrote (before Pagelantern's own code has touched this browser profile)
  await page.route(base + 'seed.html', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>seed</title>' }));
  await page.goto(base + 'seed.html');   // an empty page on the same address: the app has not run yet
  await page.evaluate(async (fx) => {
    const un = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    for (const [k, v] of Object.entries(fx.ls)) localStorage.setItem(k, v);
    const db = await new Promise((res, rej) => { const r = indexedDB.open('reader', fx.version); r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('books', { keyPath: 'id' }); d.createObjectStore('parsed', { keyPath: 'id' }); d.createObjectStore('anns', { keyPath: 'id' }).createIndex('book', 'bookId'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    for (const [store, rows] of Object.entries(fx.stores)) await new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'), s = t.objectStore(store); for (const row of rows) { const o = {}; for (const [k, v] of Object.entries(row)) o[k] = v && v.__blob ? new Blob([un(v.__blob)], { type: v.type }) : v && v.__buf ? un(v.__buf).buffer : v; s.put(o); } t.oncomplete = res; t.onerror = () => rej(t.error); });
    db.close();
  }, fx);
  // 2. open Pagelantern on the same browser profile
  await page.goto(base); await page.waitForSelector('#shelf', { state: 'attached' }); await page.waitForTimeout(800);
  const title = fx.stores.books[0].title;
  ok(await page.locator('#shelf .cardmain').count() === 1 && (await page.getAttribute('#shelf .cardmain', 'aria-label')).includes(title), 'the old library book is on the shelf: ' + title);
  const th = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, size: JSON.parse(localStorage.getItem('reader.settings')).size }));
  ok(th.theme === 'night' && th.size === 23, 'old settings apply: dark mode (Night) and size 23 (' + JSON.stringify(th) + ')');
  await page.waitForTimeout(1500);   // the app reopens the last book by itself (reader.last)
  ok((await page.textContent('#bookTitle')).includes(title), 'the last book reopens by itself from the old copy');
  ok((await page.textContent('#book')).includes('The last page'), 'reading position restored: the last chapter (old position chapter ' + JSON.parse(fx.ls[Object.keys(fx.ls).find((k) => k.startsWith('reader.pos.'))]).c + ')');
  await page.click('#btnSettings'); await page.waitForTimeout(300);
  ok(await page.inputValue('#rSize') === '23', 'size slider shows the old 23');
  await page.keyboard.press('Escape');
  await page.click('#btnNotes'); await page.waitForTimeout(500);
  const notes = await page.textContent('#nList');
  ok(notes.includes('Invented margin note: the clocks are the funniest part.'), 'the old note is there with its text');
  ok(notes.includes('On Sundays she sat below it'), 'the note still links to its passage');
  ok((await page.textContent('#cntN')).trim() === '1' && (await page.textContent('#cntH')).trim() === '2' && (await page.textContent('#cntB')).trim() === '1', 'counts: 1 note, 2 highlights, 1 bookmark');
  await page.keyboard.press('Escape'); await page.click('#btnToc'); await page.waitForTimeout(300); await page.locator('#tocList button, #tocList a').first().click(); await page.waitForTimeout(900);
  ok(await page.locator('#flow mark.hl').count() === 2, 'both old highlights are drawn on the first page of text');
  if (shots) await page.screenshot({ path: path.join(shots, 'legacy-opened.png') });
  ok(bad.length === 0, 'no console errors or warnings' + (bad.length ? ': ' + bad.slice(0, 3).join(' | ') : ''));
  await ctx.close();
} finally { await br.close(); srv.close(); }
console.log(failed ? `\n${failed} FAILED` : '\nOld storage test passed.'); process.exit(failed ? 1 : 0);
