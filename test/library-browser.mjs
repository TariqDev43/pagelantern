// The web page (and, with a pretend bridge, the desktop app's page) in desktop Chrome on a throwaway profile that really lives on disk.
// "Restart" = the browser is closed and opened again. Local files only; no network.
//   npm i --no-save playwright-core (once)   then   node test/library-browser.mjs
//   optional: PW_CORE, CHROME, SHOTS=<folder>, ONLY=upgrade,private,tabs,saves,pc, OLD=<git ref to upgrade from>
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import { execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), work = process.env.WORK ? path.resolve(process.env.WORK) : fs.mkdtempSync(path.join(os.tmpdir(), 'pagelantern-library-')), shots = path.resolve(process.env.SHOTS || path.join(work, 'shots'));
const { chromium } = await import(process.env.PW_CORE ? pathToFileURL(process.env.PW_CORE) : 'playwright-core').then((m) => m.default || m);
let bad = 0; const ok = (c, m) => { console.log((c ? 'ok    ' : 'FAIL  ') + m); if (!c) bad++; };
const only = process.env.ONLY?.split(','), part = (n) => !only || only.includes(n);
fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(shots, { recursive: true });
const old = path.join(work, 'old'); fs.mkdirSync(old, { recursive: true });   // the version before this change
// the commit before the one that added the guard
const before = process.env.OLD || execFileSync('git', ['-C', root, 'log', '--diff-filter=A', '--format=%H', '--', 'js/library.js']).toString().trim().split('\n').pop() + '^';
execFileSync('sh', ['-c', `git -C "$0" archive ${before} index.html css js vendor | tar -x -C "$1"`, root, old]);

const zipLib = path.join(work, 'jszip.cjs'); fs.copyFileSync(path.join(root, 'vendor/jszip.min.js'), zipLib);   // the package is type: module, the library is not
const JSZip = createRequire(import.meta.url)(zipLib), z = new JSZip();   // a made-up book, so no book file is committed
z.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
z.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
z.file('c1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter One</h1>${'<p>A quiet harbour lamp, a letter carried to the morning window, and the river slowly going by.</p>'.repeat(30)}</body></html>`);
z.file('c.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">t</dc:identifier><dc:title>A Test Book</dc:title><dc:creator>Nobody Real</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
const EPUB = await z.generateAsync({ type: 'nodebuffer' });
let site = root;
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', woff2: 'font/woff2', svg: 'image/svg+xml' };
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), p = u.pathname.slice(1) || 'index.html';
  if (p === 'blank') return r.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
  const f = path.resolve(site, p);
  if (!f.startsWith(site + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return r.writeHead(404).end();
  r.writeHead(200, { 'content-type': TYPES[f.split('.').pop()] || 'application/octet-stream', 'cache-control': 'no-store' }).end(fs.readFileSync(f));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const origin = `http://127.0.0.1:${srv.address().port}`;

const profile = path.join(work, 'profile'); let ctx, p, errs = [];
const PHONE = { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, DESK = { viewport: { width: 1280, height: 800 } };
const watch = (pg) => { pg.on('pageerror', (e) => errs.push(e.message)); pg.on('dialog', (d) => d.accept()); return pg; };
const up = (pg = p) => pg.waitForFunction(() => window.__reader && (document.querySelector('#shelf .drop') || document.documentElement.dataset.library), null, { timeout: 25000 });
async function stop() { await ctx?.close(); ctx = null; }
async function start({ screen = PHONE, init, wait = true, url = '/' } = {}) {
  await stop();
  ctx = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, ...screen });
  ctx.setDefaultNavigationTimeout(90000); if (init) await ctx.addInitScript(init);   // a busy machine can be slow to load
  p = watch(ctx.pages()[0] || await ctx.newPage()); errs = [];
  await p.goto(origin + url); if (wait) await up();
}
const fresh = async (o) => { await stop(); fs.rmSync(profile, { recursive: true, force: true }); await start(o); };
const lost = () => p.locator('#libLost').count(), empty = () => p.getByText('Your library is empty').count();
const title = () => p.locator('#libTitle').textContent();
const ls = (k) => p.evaluate((x) => localStorage.getItem(x), k);
const books = () => p.evaluate(async () => (await (await import('/js/db.js')).all('books')).length);
const click = (s) => p.locator(s).first().evaluate((b) => b.click());   // the reader's bars fade when idle, so buttons are pressed from the page
const sample = async () => { await p.locator('#fileInput').setInputFiles({ name: 'sample.epub', mimeType: 'application/epub+zip', buffer: EPUB }); await p.waitForSelector('#reader:not([hidden])'); await p.waitForFunction(() => document.querySelector('#busy').hidden); await p.waitForTimeout(700); };
const shelf = async () => { await click('#btnLibrary'); await p.waitForSelector('#shelf .shelfcard'); };
const wipe = () => new Promise((y, n) => { const r = indexedDB.deleteDatabase('reader'); r.onsuccess = () => y(); r.onerror = n; });
/** With the app not running: do something to the database from an empty page of the same origin. */
async function between(fn) { await start({ wait: false }); await p.goto(origin + '/blank'); await p.evaluate(fn); await stop(); }
const shot = async (name, pg = p) => {
  for (const [s, v] of [['phone', PHONE.viewport], ['desktop', DESK.viewport]]) for (const scheme of ['light', 'dark']) {
    await pg.setViewportSize(v); await pg.emulateMedia({ colorScheme: scheme }); await pg.waitForTimeout(450); await pg.screenshot({ path: path.join(shots, `${name}-${s}-${scheme}.png`) });
  }
  await pg.setViewportSize(PHONE.viewport); await pg.emulateMedia({ colorScheme: 'light' });
};
const newLibrary = async () => { await p.getByRole('button', { name: 'Go on with a new library' }).click(); await p.getByRole('button', { name: 'Yes, start a new library' }).click(); await p.waitForSelector('#shelf .drop'); await p.waitForTimeout(400); };

if (part('upgrade')) {
  site = old; await fresh(); await sample(); site = root;
  await start(); ok(!await lost() && await books() === 1 && await ls('reader.count') === '1', 'update over 1.9.2 with a book: no alarm, count set');
  await between(wipe); await start(); ok(await lost() === 1 && !await empty(), 'database gone between two starts: "could not be read", not an empty library');
  ok((await p.locator('.lib-keep').textContent()).includes('Don’t clear this site’s data'), 'browser wording');
  ok(await p.evaluate(() => [...document.body.children].filter((e) => e.id !== 'libLost' && e.id !== 'appNotes').every((e) => e.inert)), 'nothing under the screen can be used');
  await shot('lost');
  await p.getByRole('button', { name: 'Try again' }).click(); await up(); ok(await lost() === 1 && await ls('reader.count') === '1', 'Try again: still said, count kept');
  await p.getByRole('button', { name: 'Go on with a new library' }).click(); await shot('confirm');
  await p.getByRole('button', { name: 'No, go back' }).click(); ok(await lost() === 1, 'No: back');
  await newLibrary(); await start(); ok(!await lost() && await empty() === 1, 'new library, restart: no alarm');
}

if (part('private')) {
  await stop();
  const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true });
  const c = await b.newContext(PHONE); p = watch(await c.newPage()); await p.goto(origin + '/'); await up(); ok(!await lost() && await empty() === 1, 'private window: a normal first start');
  await sample(); const cdp = await c.newCDPSession(p); await p.goto(origin + '/blank'); await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
  await p.goto(origin + '/'); await up(); ok(!await lost() && await empty() === 1 && await books() === 0, 'site data cleared on purpose: a normal first start');
  const c2 = await b.newContext(PHONE); await c2.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('denied', 'SecurityError'); }; });
  p = watch(await c2.newPage()); await p.goto(origin + '/'); await up(); ok(await lost() === 1 && (await title()).includes('can’t open its library here'), 'storage blocked: said, not an empty library');
  ok(await p.getByRole('button', { name: 'Go on with a new library' }).count() === 0, 'and no "new library" offered');
  await b.close();
}

if (part('tabs')) {
  await fresh(); await sample(); await shelf();
  const a = p, two = watch(await ctx.newPage()); await two.goto(origin + '/'); await up(two);
  ok(!await two.locator('#libLost').count() && !await lost(), 'second tab: no alarm');
  await a.locator('#shelf .del').first().evaluate((e) => e.click()); await a.waitForFunction(() => !document.querySelector('#shelf .shelfcard'));
  await two.reload(); await up(two); ok(!await two.locator('#libLost').count(), 'book removed in one tab, the other reloaded: no alarm');
  await two.goto(origin + '/blank'); await two.evaluate(() => new Promise((y) => { indexedDB.open('reader', 3).onsuccess = (e) => { e.target.result.close(); y(); }; }));   // a newer Pagelantern upgrades it
  p = a; await click('#btnAllNotes'); await click('#btnBackShelf'); await click('#btnDiscover'); await click('#btnGbBack'); await p.waitForSelector('#libLost');
  ok((await title()).includes('updated in another tab') && await p.getByRole('button', { name: 'Go on with a new library' }).count() === 0, 'another tab upgraded the database: "updated", never "lost"');
  await fresh({ wait: false, url: '/blank' });
  await p.evaluate(() => new Promise((y) => { const r = indexedDB.open('reader', 1); r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('books', { keyPath: 'id' }); d.createObjectStore('parsed', { keyPath: 'id' }); }; r.onsuccess = () => { window.held = r.result; y(); }; }));   // an old tab that will not let go
  const n = watch(await ctx.newPage()); await n.goto(origin + '/'); await up(n);
  { const t = await n.locator('#libTitle').textContent(); ok(t.includes('open in another tab'), 'blocked by an old tab: says close the other tabs (' + t + ')'); }
  await p.close(); p = n; await n.getByRole('button', { name: 'Try again' }).click(); await n.waitForSelector('#shelf .drop'); ok(!await lost(), 'other tab closed, Try again: fine');
}

if (part('saves')) {
  await fresh(); await sample();
  await p.evaluate(() => { const put = IDBObjectStore.prototype.put; window.__put = put; IDBObjectStore.prototype.put = function (...a) { const r = put.apply(this, a); if (this.name === 'anns') this.transaction.abort(); return r; }; window.__reader.openNotes('notes'); document.querySelector('#btnNewNote').click(); });
  await p.waitForTimeout(500); ok(await p.locator('#saveNote').getByText(/NOT saved/).count() === 1, 'a note that is not saved is said');
  await shot('note-not-saved');
  await p.locator('#saveNote button').click(); await p.locator('#nList button', { hasText: 'Delete' }).evaluate((b) => b.click()); await p.waitForTimeout(500);
  ok(await p.locator('#saveNote').getByText(/could not be deleted/).count() === 1, 'a delete that fails is said');
  await start(); await shelf();
  await p.evaluate(() => { const put = IDBObjectStore.prototype.put; let once = true; IDBObjectStore.prototype.put = function (...a) { const r = put.apply(this, a); if (this.name === 'books' && once) { once = false; window.__failed = a[0].opened; this.transaction.abort(); } return r; }; });
  await click('#shelf .cardmain'); await p.waitForSelector('#reader:not([hidden])'); await p.waitForTimeout(3800);
  const at = await p.evaluate(async () => [window.__failed, (await (await import('/js/db.js')).all('books'))[0].opened]);
  ok(at[0] && at[0] === at[1] && !await p.locator('.app-note').count(), '"last opened" fails once: tried again, nothing shown');
  await p.evaluate(() => { const o = IDBFactory.prototype.open; let once = true; IDBFactory.prototype.open = function (n, v) { if (n === 'reader-dict' && once) { once = false; throw new DOMException('x', 'UnknownError'); } return o.call(this, n, v); }; });
  ok(await p.evaluate(async () => { const { wordsStore } = await import('/js/dict.js'); await wordsStore.all().catch(() => {}); return Array.isArray(await wordsStore.all()); }), 'saved words: a failed open is not remembered');
}

if (part('pc')) {
  // the desktop app: a pretend update bridge
  const bridge = () => { window.readerApp = { config: async () => ({ updates: { enabled: true } }), checkForUpdates: async () => (sessionStorage.getItem('feed') === 'badsig' ? { state: 'error', message: "The update isn't signed correctly, so it was refused." } : sessionStorage.getItem('feed') === 'offline' ? { state: 'error', message: "Couldn't reach the update site. Check your internet." } : { state: 'available', version: '1.9.4', size: 2e6, message: 'Version 1.9.4 is ready to download.' }),
    download: async () => ({ state: 'error', message: "The download doesn't match the signed update, so it was refused." }), onProgress: () => () => {}, restart() {} }; };
  await fresh({ init: bridge, screen: DESK }); await p.waitForSelector('#updPill:not([hidden])', { timeout: 9000 }); ok(!await p.locator('#updNote').count(), 'update on offer: no note');
  for (const [name, screen] of [['desktop', DESK], ['phone', PHONE]]) {
    await p.setViewportSize(screen.viewport); await p.reload(); await up(); await p.waitForSelector('#updPill:not([hidden])', { timeout: 9000 }); await click('#updPill'); await p.waitForSelector('#updNote');
    const gap = await p.evaluate(() => document.querySelector('#updNote').getBoundingClientRect().top - document.querySelector('#updPill').getBoundingClientRect().bottom);
    ok(/match the signed update/.test(await p.locator('#updNote').textContent()) && gap >= 0 && gap < 40, `refused download said under the pill, ${name} (${Math.round(gap)} px)`);
    await p.screenshot({ path: path.join(shots, `update-refused-${name}.png`) });
  }
  await p.evaluate(() => sessionStorage.setItem('feed', 'badsig')); await p.reload(); await up(); await p.waitForSelector('#updNote', { timeout: 9000 }); ok(true, 'refused signature at the quiet check: said');
  await p.evaluate(() => sessionStorage.setItem('feed', 'offline')); await p.reload(); await up(); await p.waitForTimeout(6000); ok(!await p.locator('#updNote').count(), 'offline at the quiet check: silent');
  await sample(); await stop(); await between(wipe); await start({ init: bridge, screen: DESK });
  ok(await lost() === 1 && (await p.locator('.lib-keep').textContent()).includes('Don’t uninstall Pagelantern') && await p.getByRole('button', { name: 'Check for updates' }).count() >= 1, 'desktop app: its own wording, updates still reachable');
  await shot('lost-pc');
}

ok(!errs.length, 'no page errors in the last part ' + errs.slice(0, 3).join(' | '));
await stop(); srv.close(); process.exit(bad ? 1 : 0);
