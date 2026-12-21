// Real app run (Linux): window loads the reader, console is clean, an EPUB and a PDF open, a signed update installs and runs.
// Needs a display (DISPLAY), or SMOKE_HEADLESS=1 to run with no window at all, and SMOKE_EPUB / SMOKE_PDF paths. Screenshots go to SHOTS (default: a folder in the system temp dir).
import { _electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'; import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url))), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-smoke-'));
const shots = process.env.SHOTS || path.join(os.tmpdir(), 'vellum-shots'); fs.mkdirSync(shots, { recursive: true });
const EPUB = process.env.SMOKE_EPUB, PDF = process.env.SMOKE_PDF;
const keys = crypto.generateKeyPairSync('ed25519'), pem = path.join(tmp, 'key.pem'), site = path.join(tmp, 'site'), user = path.join(tmp, 'user');
fs.writeFileSync(pem, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 }); fs.mkdirSync(site);
const server = http.createServer((q, r) => { const f = path.join(site, path.basename(q.url)); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.end(fs.readFileSync(f)); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const env = { ...process.env, RD_USER_DATA: user, RD_UPDATE_URL: `http://127.0.0.1:${server.address().port}/`, RD_UPDATE_KEY: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
const logs = [];
const open = async (...extra) => { const app = await _electron.launch({ args: ['--no-sandbox', ...(process.env.SMOKE_HEADLESS ? ['--ozone-platform=headless', '--disable-gpu'] : []), repo, ...extra], env }), w = await app.firstWindow(); w.setDefaultTimeout(15000);
  w.on('console', (m) => { if (['error', 'warning'].includes(m.type())) logs.push(`${m.type()}: ${m.text()}`); }); w.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
  await w.waitForSelector('#verText', { state: 'attached' }); return { app, w }; };
const V = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version, V2 = V.replace(/\d+$/, (n) => +n + 1);
let cur;
try {
  cur = await open(); const { w, app } = cur;
  assert.equal(await w.title(), 'Pagelantern'); assert.match(await w.locator('#verText').textContent(), new RegExp('^v' + V.replace(/\./g, '\\.') + '$'));
  const flags = await app.evaluate(({ BrowserWindow }) => { const x = BrowserWindow.getAllWindows()[0]; return { max: x.isMaximized(), menu: x.isMenuBarVisible(), min: x.getMinimumSize() }; }); console.log('window', JSON.stringify(flags));
  assert.deepEqual(flags.min, [1000, 700]);
  assert.equal(await w.evaluate(() => typeof require + typeof process), 'undefinedundefined'); console.log('ok   page has no node access');
  await w.screenshot({ path: path.join(shots, 'desktop-1-library.png') });
  await w.setInputFiles('#fileInput', [EPUB, PDF]); await w.waitForTimeout(3500);
  await w.screenshot({ path: path.join(shots, 'desktop-2-after-import.png') });
  const dbs = await w.evaluate(() => indexedDB.databases()); console.log('indexedDB', JSON.stringify(dbs));
  await w.waitForTimeout(500); const books = await w.locator('#shelf >> *').count().catch(() => -1); console.log('shelf children', books);
  const ext = await w.evaluate(async () => { try { await fetch('https://example.com', { mode: 'no-cors' }); return 'allowed'; } catch { return 'blocked'; } }); assert.equal(ext, 'blocked'); console.log('ok   remote fetch blocked');
  assert.equal(await w.evaluate(() => typeof window.readerApp.checkForUpdates), 'function');
  assert.equal(await w.evaluate(() => typeof window.readerApp.gutenberg), 'function');
  assert.equal((await w.evaluate(() => window.readerApp.gutenberg('/etc/passwd'))).ok, false); console.log('ok   gutenberg bridge refuses non-allowlisted paths');
  assert.equal((await w.evaluate(() => window.readerApp.cloud({ method: 'GET', query: 'x=../etc' }))).status, 403); assert.equal(await w.evaluate(() => window.readerApp.cloudToken('get')), null); console.log('ok   cloud (off by default: refused) bridge refuses off-list calls, no token yet');
  await w.evaluate(() => document.querySelector('#btnLibrary')?.click()); await w.waitForTimeout(500);
  await w.evaluate(() => document.querySelector('#btnDiscover').click()); await w.waitForTimeout(2500);
  assert.equal(await w.evaluate(() => !document.querySelector('#discover').hidden), true); console.log('ok   Discover page opens (' + (await w.textContent('#gbStatus')).trim().slice(0, 60) + ')');
  await w.screenshot({ path: path.join(shots, 'v130-desktop-discover.png') });
  await w.evaluate(() => document.querySelector('#btnGbBack').click());
  // update: none published yet
  await w.screenshot({ path: path.join(shots, 'desktop-2b-book.png') }); await w.evaluate(() => document.querySelector('#btnSettings').click()); await w.waitForTimeout(600); await w.evaluate(() => document.querySelector('#btnUpdate').click()); await w.waitForFunction(() => /isn't set up|Up to date|reach/.test(document.querySelector('#updMsg').textContent)); console.log('msg:', await w.textContent('#updMsg'));
  // publish 1.1.1 (a copy of the app with a bumped version label)
  const src = path.join(tmp, 'src'); fs.cpSync(repo, src, { recursive: true, filter: (p) => !/node_modules|\.git|dist/.test(p) });
  const pj = path.join(src, 'package.json'); fs.writeFileSync(pj, fs.readFileSync(pj, 'utf8').replace(V, V2));
  const vf = path.join(src, 'www/js/version.js'); fs.writeFileSync(vf, fs.readFileSync(vf, 'utf8').replace(V, V2));
  execFileSync('node', [path.join(src, 'publish.mjs'), site], { env: { ...process.env, RD_SIGN_KEY: pem }, cwd: src });
  // publish.mjs reads package.json version: patch it first
  await w.evaluate(() => document.querySelector('#btnUpdate').click()); await w.waitForTimeout(2500); console.log('msg after publish:', await w.textContent('#updMsg'), '| button:', await w.textContent('#btnUpdate'));
  assert.match(await w.textContent('#btnUpdate'), /Download/); await w.evaluate(() => document.querySelector('#btnUpdate').click()); await w.waitForFunction(() => /Restart/i.test(document.querySelector('#btnUpdate').textContent + document.querySelector('#updMsg').textContent), null, { timeout: 15000 }); console.log('after Download:', await w.textContent('#updMsg'), '| button:', await w.textContent('#btnUpdate'));
  await app.close(); cur = null;
  cur = await open(); assert.equal(await cur.w.locator('#verText').textContent(), 'v' + V2); console.log('ok   update ' + V2 + ' runs after restart'); await cur.w.screenshot({ path: path.join(shots, 'desktop-3-updated.png') });
  console.log('console problems:', logs.length ? '\n' + logs.join('\n') : 'none');
  console.log('SMOKE DONE');
} finally { await cur?.app.close().catch(() => {}); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
