import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import zlib from 'node:zlib'; import crypto from 'node:crypto';
import { createUpdater, openBundle, signedText, newer, STARTER } from '../updater.mjs';
const good = crypto.generateKeyPairSync('ed25519'), evil = crypto.generateKeyPairSync('ed25519');
const files = (v) => ({ 'app.mjs': '//', 'preload.cjs': '//', 'www/index.html': 'x', 'www/js/app.js': '//', 'www/js/version.js': `export const VERSION = '${v}';`, 'www/css/reader.css': 'a{}' });
function make(version, { f = files(version), key = good.privateKey, starter = STARTER } = {}) {
  const body = zlib.gzipSync(JSON.stringify({ files: f })), info = { version, starter, sha256: crypto.createHash('sha256').update(body).digest('hex') };
  info.signature = crypto.sign(null, signedText(info), key).toString('base64');
  return { info, body };
}
// real fake server on 127.0.0.1, real fetch
async function setup(baseVersion = '1.1.0') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-upd-')), site = {};
  const srv = http.createServer((q, r) => { const b = site[q.url.slice(1)]; if (!b) { r.writeHead(404); return r.end(); } r.end(b); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const u = createUpdater({ root, baseVersion, publicKey: good.publicKey, url: `http://127.0.0.1:${srv.address().port}/`, fetch });
  return { root, u, srv, put(m, body = m.body) { site['latest.json'] = JSON.stringify(m.info); site[`bundle-${m.info.version}.json.gz`] = body; } };
}
test('version order', () => { assert.ok(newer('1.10.0', '1.9.9')); assert.ok(!newer('1.1.0', '1.1.0')); assert.ok(!newer('1.0.9', '1.1.0')); });
test('no update site, newest version, full download needed', async () => {
  const s = await setup(); await assert.rejects(s.u.check('1.1.0'), /isn't set up yet/);
  s.put(make('1.1.0')); assert.equal((await s.u.check('1.1.0')).state, 'latest');
  s.put(make('1.0.0')); assert.equal((await s.u.check('1.1.0')).state, 'latest'); await assert.rejects(s.u.install('1.1.0'), /no update/);
  s.put(make('1.2.0', { starter: STARTER + 1 })); assert.equal((await s.u.check('1.1.0')).state, 'full'); s.srv.close();
});
test('refuses a bad signature, a relabelled version, a swapped bundle, unexpected files, a wrong version label', async () => {
  const s = await setup();
  s.put(make('1.1.1', { key: evil.privateKey })); await assert.rejects(s.u.install('1.1.0'), /isn't signed/);
  const m = make('1.1.1'); s.put({ info: { ...m.info, version: '1.9.0' }, body: m.body }); await assert.rejects(s.u.install('1.1.0'), /isn't signed/);
  s.put(m, make('1.1.1', { f: { ...files('1.1.1'), 'app.mjs': 'evil' } }).body); await assert.rejects(s.u.install('1.1.0'), /doesn't match/);
  for (const n of ['../x.js', 'main.mjs', 'updater.mjs', 'www/vendor/x.js', 'www/js/../x.js', 'C:\\x.js', 'run.exe', 'www/js/a.mjs']) { const b = make('1.1.1', { f: { ...files('1.1.1'), [n]: 'x' } }); assert.throws(() => openBundle(b.info, b.body, good.publicKey), /unexpected files/, n); }
  const w = make('1.1.1', { f: files('9.9.9') }); assert.throws(() => openBundle(w.info, w.body, good.publicKey), /version label/);
  assert.deepEqual(s.u.choose('/base'), { dir: '/base', version: '1.1.0' }); s.srv.close();
});
test('installs a good update, re-verifies at start, drops a tampered one', async () => {
  const s = await setup(); s.put(make('1.1.1')); assert.equal((await s.u.check('1.1.0')).state, 'available');
  assert.equal((await s.u.install('1.1.0')).state, 'ready'); assert.equal((await s.u.check('1.1.0')).state, 'ready');
  const run = s.u.choose('/base'); assert.equal(run.version, '1.1.1'); s.u.healthy();
  assert.ok(fs.existsSync(path.join(run.dir, 'www/js/version.js')));
  fs.writeFileSync(path.join(run.dir, 'app.mjs'), 'changed'); assert.equal(fs.readFileSync(path.join(s.u.choose('/base').dir, 'app.mjs'), 'utf8'), '//'); s.u.healthy();
  fs.writeFileSync(path.join(s.root, '1.1.1.gz'), make('1.1.1', { f: { ...files('1.1.1'), 'app.mjs': 'evil' } }).body); assert.equal(s.u.choose('/base').version, '1.1.0'); s.srv.close();
});
test('rollback: crash or two unfinished starts go back to the last good version', async () => {
  const s = await setup(); s.put(make('1.1.1')); await s.u.install('1.1.0'); s.u.choose('/base'); s.u.healthy();
  s.put(make('1.1.2')); await s.u.install('1.1.1');
  assert.equal(s.u.choose('/base').version, '1.1.2'); assert.equal(s.u.choose('/base').version, '1.1.2'); assert.equal(s.u.choose('/base').version, '1.1.1'); s.u.healthy();
  assert.equal((await s.u.check('1.1.1')).state, 'bad');
  s.put(make('1.1.3')); await s.u.install('1.1.1'); s.u.choose('/base'); s.u.failed('1.1.3'); assert.equal(s.u.choose('/base').version, '1.1.1'); s.srv.close();
});
test('a newer full download beats an old update; a damaged state file is safe', async () => {
  const s = await setup(); s.put(make('1.1.1')); await s.u.install('1.1.0');
  const u2 = createUpdater({ root: s.root, baseVersion: '1.2.0', publicKey: good.publicKey, url: '', fetch }); assert.equal(u2.choose('/base').version, '1.2.0');
  fs.writeFileSync(path.join(s.root, 'state.json'), '{"current":"../../x"}'); assert.equal(s.u.choose('/base').version, '1.1.0');
  fs.writeFileSync(path.join(s.root, 'state.json'), 'junk'); assert.equal(s.u.choose('/base').version, '1.1.0'); s.srv.close();
});
