// Update bundle (publish.mjs): unsigned preparation needs no key, is reproducible, carries no voice engine; the legacy slot is filled only on request.
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import zlib from 'node:zlib'; import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), dir = path.join(here, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pl-pub-'));
const run = (args, env = {}) => spawnSync('node', ['publish.mjs', ...args], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
const sync = spawnSync('node', ['sync.mjs'], { cwd: dir, encoding: 'utf8' }); assert.equal(sync.status, 0, sync.stderr);
const open = (out) => { const j = JSON.parse(fs.readFileSync(path.join(out, 'latest.unsigned.json'), 'utf8')); return { j, files: JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(out, `bundle-${j.version}.json.gz`))).toString()).files }; };
test('--unsigned writes the bundle and a latest.unsigned.json, never a signature, and needs no key', () => {
  const out = tmp(), r = run(['--unsigned', out]); assert.equal(r.status, 0, r.stderr);
  const { j, files } = open(out); assert.deepEqual(Object.keys(j).sort(), ['sha256', 'size', 'starter', 'version']); assert.ok(!fs.existsSync(path.join(out, 'latest.json')));
  assert.equal(j.sha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(out, `bundle-${j.version}.json.gz`))).digest('hex'));
  assert.ok(Object.keys(files).includes('www/js/tts-worker.js') && Object.keys(files).includes('www/js/version.js'));
});
test('the bundle carries no voice engine file and is small', () => {
  const out = tmp(); assert.equal(run(['--unsigned', out]).status, 0); const { files, j } = open(out);
  assert.ok(!Object.keys(files).some((n) => /kokoro/i.test(n)), 'no kokoro file in the bundle');
  for (const [n, t] of Object.entries(files)) assert.ok(t.length < 300000, n + ' is ' + t.length + ' bytes');
  assert.ok(j.size < 400000, 'bundle size ' + j.size);
  for (const [n, t] of Object.entries(files)) assert.ok(!/espeak-ng\/espeak-ng\/blob|Instance:function\(e,A\)\{this\.exports/.test(t), n);
});
test('a signed run on the same files gives the same sha256 (so the unsigned preparation can be trusted)', () => {
  const k = crypto.generateKeyPairSync('ed25519'), kf = path.join(tmp(), 'k.pem'); fs.writeFileSync(kf, k.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const a = tmp(), b = tmp(); assert.equal(run(['--unsigned', a]).status, 0); const s = run([b], { RD_SIGN_KEY: kf }); assert.equal(s.status, 0, s.stderr);
  assert.equal(open(a).j.sha256, JSON.parse(fs.readFileSync(path.join(b, 'latest.json'), 'utf8')).sha256);
  assert.ok(JSON.parse(fs.readFileSync(path.join(b, 'latest.json'), 'utf8')).signature);
});
test('without RD_SIGN_KEY a signed run refuses (and never looks in the home folder)', () => { const r = run([tmp()]); assert.notEqual(r.status, 0); assert.match(r.stderr, /RD_SIGN_KEY/); });
test('legacy slot: null in the repository, filled only when asked; a bad file is refused', () => {
  assert.match(fs.readFileSync(path.join(dir, 'app.mjs'), 'utf8'), /^const LEGACY_CONFIG = null;$/m);
  const plain = tmp(); assert.equal(run(['--unsigned', plain]).status, 0); assert.match(open(plain).files['app.mjs'], /^const LEGACY_CONFIG = null;$/m);
  const cf = path.join(tmp(), 'legacy.json'); fs.writeFileSync(cf, JSON.stringify({ cloud: { enabled: true, url: 'https://example.com/api/x.php' }, updates: { enabled: true, feed: 'https://example.com/feed/', publicKey: 'A'.repeat(44), releases: 'https://github.com/o/r/releases' } }));
  const out = tmp(), r = run(['--unsigned', out], { PAGELANTERN_LEGACY_CONFIG: cf }); assert.equal(r.status, 0, r.stderr);
  const app = open(out).files['app.mjs']; assert.match(app, /^const LEGACY_CONFIG = \{"cloud":\{"enabled":true,"url":"https:\/\/example\.com\/api\/x\.php"\},"updates":\{"enabled":true,"feed":"https:\/\/example\.com\/feed\/"/m);
  fs.writeFileSync(path.join(os.tmpdir(), 'pl-app-check.mjs'), app.replace(/^import .*$/gm, ''));
  assert.equal(spawnSync('node', ['--check', path.join(os.tmpdir(), 'pl-app-check.mjs')]).status, 0, 'the filled-in app.mjs is still valid JavaScript');
  const bad = path.join(tmp(), 'off.json'); fs.writeFileSync(bad, '{"updates":{"enabled":false}}'); assert.notEqual(run(['--unsigned', tmp()], { PAGELANTERN_LEGACY_CONFIG: bad }).status, 0);
});
