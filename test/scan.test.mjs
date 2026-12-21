// The privacy scanner must actually catch things: plant each kind of leak in a throw-away git repo and check the exit code.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
const script = new URL('../scripts/scan-private.mjs', import.meta.url);
function repo(files, { patterns } = {}) {
  const d = fs.mkdtempSync(path.join(process.env.TEST_TMP || os.tmpdir(), 'scan-')); fs.mkdirSync(path.join(d, 'scripts'));
  fs.copyFileSync(script, path.join(d, 'scripts', 'scan-private.mjs'));
  if (patterns) fs.writeFileSync(path.join(d, 'scripts', 'private-patterns.local.txt'), patterns);
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); }
  const g = (...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=hello@builtbytariq.com', ...a], { cwd: d, stdio: 'pipe' });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
  return d;
}
// The planted leaks are assembled at run time so this file itself contains none of them (the scanner reads it like any other file).
const j = (...p) => p.join('');
const run = (d, ...a) => spawnSync('node', [path.join(d, 'scripts', 'scan-private.mjs'), ...a], { cwd: d, encoding: 'utf8', env: { ...process.env, PAGELANTERN_PRIVATE_PATTERNS: '' } });
const png = (extra) => { const chunk = (t, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(t, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; }; const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 0; return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...extra, chunk('IDAT', zlib.deflateSync(Buffer.from([0, 0]))), chunk('IEND', Buffer.alloc(0))]); };
const txt = (k, v) => { const data = Buffer.from(`${k}\0${v}`); const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write('tEXt', 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };

test('a clean repo passes', () => { const r = run(repo({ 'a.js': 'const x = 1; // mail hello@builtbytariq.com\n', 'b.png': png([]) })); assert.equal(r.status, 0, r.stdout); });
for (const [name, content] of [
  ['tailnet name', j('fetch("https://box.tail1234.ts', '.net/x")')], ['tailscale address', j('ip = "100.101', '.102.103"')], ['private key', j('-----BEGIN PRIV', 'ATE KEY-----\nabc\n-----END PRIVATE KEY-----')],
  ['github token', j('const t = "gh', 'p_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"')], ['home path', j('const p = "/ho', 'me/alice/projects"')], ['windows path', j('p = "C:', '\\\\Users\\\\Alice\\\\Docs"')],
  ['phone number', j('call +92 3', '00 1234567 now')], ['local mobile number', j('tel 03', '001234567')], ['money amount', j('paid PK', 'R 45,000 by wire')], ['dollar amount', j('earned $1', '250 last month')],
  ['personal email', j('contact alice@gma', 'il.com')], ['password', j('const pass', 'word = "hunter2hunter2hunter2"')], ['credentials in url', j('u = "https://bob:secr', 'et99', '@db.example.org/x"')],
]) test('catches: ' + name, () => { const r = run(repo({ 'x.js': content })); assert.equal(r.status, 1, name + '\n' + r.stdout); assert.match(r.stdout, /FOUND/); });
test('catches a leak inside one very long minified line', () => { const r = run(repo({ 'm.min.js': 'a'.repeat(300000) + j(';var h="/ho', 'me/alice/x";') + 'b'.repeat(1000) })); assert.equal(r.status, 1); });
test('catches image metadata (PNG text chunk) and passes a bare PNG', () => { assert.equal(run(repo({ 'i.png': png([txt('Author', 'someone')]) })).status, 1); assert.equal(run(repo({ 'i.png': png([]) })).status, 0); });
test('your own patterns file is used, and its words never need to be in the script', () => {
  const d = repo({ 'x.txt': 'my secret codename is Bluefin' }, { patterns: '# mine\nbluefin\n' }); fs.unlinkSync(path.join(d, 'scripts', 'scan-private.mjs')); fs.copyFileSync(script, path.join(d, 'scripts', 'scan-private.mjs'));
  const r = spawnSync('node', [path.join(d, 'scripts', 'scan-private.mjs')], { cwd: d, encoding: 'utf8' }); assert.equal(r.status, 1, r.stdout); assert.match(r.stdout, /your pattern/);
  assert.ok(!fs.readFileSync(script, 'utf8').toLowerCase().includes('bluefin'));
});
test('--history finds a leak that was deleted again', () => {
  const d = repo({ 'x.js': j('const p = "/ho', 'me/alice/x"') }); fs.writeFileSync(path.join(d, 'x.js'), 'const p = 1'); execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=hello@builtbytariq.com', 'commit', '-qam', 'fix'], { cwd: d });
  assert.equal(run(d).status, 0); assert.equal(run(d, '--history').status, 1);
});
test('--history flags a commit author e-mail', () => { const d = repo({ 'x.js': '1' }); execFileSync('git', ['-c', 'user.name=T', '-c', j('user.email=me@priv', 'ate.example'), 'commit', '-q', '--allow-empty', '-m', 'y'], { cwd: d }); assert.equal(run(d, '--history').status, 1); });
