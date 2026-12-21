// Full ("outside") update, v1.8.2: signature, sha256, zip safety, size cap, host allowlist, state flow, and a Linux end-to-end swap. No internet: 127.0.0.1 only.
import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import zlib from 'node:zlib'; import crypto from 'node:crypto'; import { spawn, execFileSync } from 'node:child_process';
import { loadFullCore } from '../fullcore.mjs'; import { signedText } from '../updater.mjs';
const C = await loadFullCore();
const good = crypto.generateKeyPairSync('ed25519'), evil = crypto.generateKeyPairSync('ed25519');
const tmp = () => fs.mkdtempSync(path.join(process.env.TEST_TMP || os.tmpdir(), 'rd-full-'));

// --- a tiny zip writer, so tests can build hostile zips ---
const crc = (b) => zlib.crc32(b);
function zip(entries) { // [{name, data, method=8, mode, dir}]
  const parts = [], cd = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), data = Buffer.from(e.data ?? ''), method = e.method ?? 8, comp = method === 8 ? zlib.deflateRawSync(data) : data;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.flags || 0, 6); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(crc(data), 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x031e, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(e.flags || 0, 8); c.writeUInt16LE(method, 10); c.writeUInt32LE((crc(data) ^ (e.badCrc ? 1 : 0)) >>> 0, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(e.lieSize ?? data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(((e.mode ?? (e.name.endsWith('/') ? 0o40755 : 0o100644)) << 16) >>> 0, 38); c.writeUInt32LE(off, 42);
    parts.push(lh, name, comp); cd.push(c, name); off += 30 + name.length + comp.length;
  }
  const cdb = Buffer.concat(cd), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cdb.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdb, end]);
}
const put = (buf) => { const d = tmp(), f = path.join(d, 'x.zip'); fs.writeFileSync(f, buf); return { d, f }; };

test('zip: a good zip extracts, with folders, empty files and stored entries', async () => {
  const { d, f } = put(zip([{ name: 'App/' }, { name: 'App/a.txt', data: 'hello'.repeat(1000) }, { name: 'App/empty', data: '' }, { name: 'App/s.bin', data: 'raw', method: 0 }]));
  assert.equal(await C.extractZip(f, path.join(d, 'out')), 4);
  assert.equal(fs.readFileSync(path.join(d, 'out/App/a.txt'), 'utf8'), 'hello'.repeat(1000)); assert.equal(fs.readFileSync(path.join(d, 'out/App/s.bin'), 'utf8'), 'raw'); assert.equal(fs.statSync(path.join(d, 'out/App/empty')).size, 0);
});
test('zip-slip and other hostile zips are refused before anything is written', async () => {
  const names = ['../evil', 'a/../../evil', '/abs', 'C:/x', 'c:evil', 'a\\b', 'a//b', './a', 'a/./b', 'x\0y', 'a:stream', 'dir/..', 'trail.', 'trail /x', 'con<x'];
  for (const n of names) { const { d, f } = put(zip([{ name: n, data: 'x' }])); await assert.rejects(C.extractZip(f, path.join(d, 'out')), /Unsafe path/, JSON.stringify(n)); assert.ok(!fs.existsSync(path.join(d, 'evil'))); }
  const bad = { symlink: [{ name: 'l', data: '/etc/passwd', mode: 0o120777 }], device: [{ name: 'p', data: '', mode: 0o010644 }], encrypted: [{ name: 'e', data: 'x', flags: 1 }], dup: [{ name: 'A', data: '1' }, { name: 'a', data: '2' }], method: [{ name: 'm', data: 'x', method: 12 }] };
  for (const [k, v] of Object.entries(bad)) { const { d, f } = put(zip(v)); await assert.rejects(C.extractZip(f, path.join(d, 'out')), undefined, k); }
  for (const junk of [Buffer.from('not a zip'), Buffer.alloc(0), zip([{ name: 'a', data: 'x' }]).subarray(0, 40)]) { const { d, f } = put(junk); await assert.rejects(C.extractZip(f, path.join(d, 'out'))); }
});
test('zip: lying sizes, bad CRC and bomb limits are refused', async () => {
  let r = put(zip([{ name: 'a', data: 'x'.repeat(100), lieSize: 10 }])); await assert.rejects(C.extractZip(r.f, path.join(r.d, 'o')), /lies|damaged/);
  r = put(zip([{ name: 'a', data: 'hello', badCrc: true }])); await assert.rejects(C.extractZip(r.f, path.join(r.d, 'o')), /damaged/);
  r = put(zip([{ name: 'a', data: 'x'.repeat(5000) }])); await assert.rejects(C.extractZip(r.f, path.join(r.d, 'o'), { entries: 10, total: 1000, file: 1000 }), /too big/);
  r = put(zip(Array.from({ length: 20 }, (_, i) => ({ name: `f${i}`, data: 'x' })))); await assert.rejects(C.extractZip(r.f, path.join(r.d, 'o'), { entries: 5, total: 1e6, file: 1e6 }), /Bad zip/);
});

// --- full.json ---
const URLV = (v) => C.FULL_POLICY.expectedUrl(v);
function mkInfo(o = {}, key = good.privateKey) {
  const i = { version: '1.9.0', starter: 2, sha256: 'a'.repeat(64), size: 1000, url: URLV(o.version || '1.9.0'), ...o };
  i.signature = crypto.sign(null, C.fullSignedText(i), key).toString('base64'); return i;
}
test('full.json: good signature passes; wrong key, tampering and field tricks fail', () => {
  assert.ok(C.checkFull(mkInfo(), good.publicKey));
  assert.throws(() => C.checkFull(mkInfo({}, evil.privateKey), good.publicKey), /isn't signed/);
  const m = mkInfo();
  for (const t of [{ version: '1.9.1' }, { sha256: 'b'.repeat(64) }, { size: 999 }, { starter: 3 }, { url: 'https://evil.example/x.zip' }]) assert.throws(() => C.checkFull({ ...m, ...t }, good.publicKey), /isn't signed/, JSON.stringify(t));
  // properly signed but with a hostile url / size is still refused (url must be exactly our release asset)
  for (const t of [{ url: 'https://evil.example/x.zip' }, { url: URLV('1.9.0') + '?x=1' }, { size: 300 * 1048576 + 1 }, { size: 0 }, { size: 1.5 }, { sha256: 'xyz' }, { version: '1.9' }, { version: '../1.9.0' }]) assert.throws(() => C.checkFull(mkInfo(t), good.publicKey), /isn't signed/, JSON.stringify(t));
  for (const x of [null, undefined, 5, 'x', {}, []]) assert.throws(() => C.checkFull(x, good.publicKey));
});
test('replay: a bundle (latest.json) signature can never pass as a full update, and the other way round', () => {
  const b = { version: '1.9.0', starter: 2, sha256: 'a'.repeat(64) }; b.signature = crypto.sign(null, signedText(b), good.privateKey).toString('base64');
  assert.throws(() => C.checkFull({ ...b, size: 1000, url: URLV('1.9.0') }, good.publicKey), /isn't signed/);
  const f = mkInfo(); assert.ok(!crypto.verify(null, signedText(f), good.publicKey, Buffer.from(f.signature, 'base64')));
});

// --- download: hosts, redirects, size cap, sha ---
const body = (n, fill = 7) => Buffer.alloc(n, fill);
async function serve(routes) {
  const srv = http.createServer((q, r) => { const x = routes[q.url]; if (!x) { r.writeHead(404); return r.end(); } if (typeof x === 'function') return x(q, r); r.writeHead(200, { 'content-length': x.length }); r.end(x); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); return { srv, port: srv.address().port };
}
const localPolicy = (port, extra = {}) => ({ protocols: ['http:'], first: ['127.0.0.1'], redirect: ['127.0.0.1'], expectedUrl: (v) => `http://127.0.0.1:${port}/full-${v}.zip`, timeout: 20000, ...extra });
const infoFor = (data, port, o = {}) => ({ version: '1.9.0', starter: 2, sha256: crypto.createHash('sha256').update(data).digest('hex'), size: data.length, url: `http://127.0.0.1:${port}/full-1.9.0.zip`, ...o });
test('download: good file streams with progress and checks sha; mismatch, oversize, short and bad status are refused and leave no file', async () => {
  const data = body(300000), { srv, port } = await serve({ '/full-1.9.0.zip': data, '/short.zip': data.subarray(0, 100), '/big.zip': body(400000), '/lie.zip': (q, r) => { r.writeHead(200); r.end(body(300000, 8)); } });
  const d = tmp(), file = path.join(d, 'z.zip'), pol = localPolicy(port), prog = [];
  await C.downloadFull({ fetch, info: infoFor(data, port), file, policy: pol, onProgress: (p) => prog.push(p) });
  assert.deepEqual(fs.readFileSync(file), data); assert.equal(prog.at(-1), 100); assert.ok(prog.every((p, i) => i === 0 || p > prog[i - 1]));
  for (const [name, info, re] of [['sha mismatch', infoFor(data, port, { url: `http://127.0.0.1:${port}/lie.zip` }), /doesn't match/], ['short', infoFor(data, port, { url: `http://127.0.0.1:${port}/short.zip` }), /size doesn't match/], ['bigger than signed', infoFor(data, port, { url: `http://127.0.0.1:${port}/big.zip` }), /size|bigger/], ['404', infoFor(data, port, { url: `http://127.0.0.1:${port}/nope.zip` }), /returned 404/]]) {
    const f = path.join(d, name.replace(/ /g, '_') + '.zip'); await assert.rejects(C.downloadFull({ fetch, info, file: f, policy: pol }), re, name); assert.ok(!fs.existsSync(f) && !fs.existsSync(f + '.part'), name);
  }
  srv.close();
});
test('download: only allowlisted https hosts, every redirect hop checked, size cap', async () => {
  const seen = []; const fakeFetch = (res) => async (u, init) => { seen.push([u, init]); return res(u); };
  const d = tmp(), info = (url) => ({ version: '1.9.0', starter: 2, sha256: 'a'.repeat(64), size: 10, url });
  const redir = (to) => ({ status: 302, headers: new Headers({ location: to }), body: null });
  const ok = (data) => ({ status: 200, headers: new Headers({ 'content-length': String(data.length) }), body: new Response(data).body });
  const run = (url, res) => C.downloadFull({ fetch: fakeFetch(res), info: info(url), file: path.join(d, 'a.zip') });
  // good chain: github.com -> objects.githubusercontent.com (sha won't match 'aaa..' but it must get as far as reading the body)
  await assert.rejects(run(URLV('1.9.0'), (u) => (u.startsWith('https://github.com') ? redir('https://objects.githubusercontent.com/x/y?sig=1') : ok(Buffer.alloc(10)))), /doesn't match/);
  assert.equal(seen[0][1].redirect, 'manual'); assert.equal(seen[0][1].credentials, 'omit');
  await assert.rejects(run(URLV('1.9.0'), () => redir('https://release-assets.githubusercontent.com/a')) , /Too many|doesn't match|not allowed/);
  for (const to of ['https://evil.example/x', 'http://github.com/x', 'https://github.com.evil.example/x', 'https://user:pw@github.com/x', 'https://raw.githubusercontent.com/x', 'file:///etc/passwd', 'https://githubusercontent.com/x']) await assert.rejects(run(URLV('1.9.0'), () => redir(to)), /not allowed/, to);
  for (const first of ['https://objects.githubusercontent.com/x', 'http://github.com/x', 'https://evil.example/x', 'ftp://github.com/x']) await assert.rejects(run(first, () => ok(Buffer.alloc(10))), /not allowed/, first);
  await assert.rejects(run(URLV('1.9.0'), (u) => redir(u)), /Too many/);
  await assert.rejects(C.downloadFull({ fetch: async () => ({ status: 200, headers: new Headers({ 'content-length': String(400 * 1048576) }), body: new Response('x').body }), info: info(URLV('1.9.0')), file: path.join(d, 'b.zip') }), /size doesn't match/);
});

// --- manager state flow + Linux end-to-end swap ---
function fakeApp(dir, version) { // a "full app": an exe script that records which version started
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Reader'), `#!/bin/sh\necho ${version} > "$(dirname "$0")/../started-${version}.txt"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'resources/app.asar'), 'asar ' + version);
}
async function world({ version = '1.9.0', policyExtra } = {}) {
  const root = tmp(), site = path.join(root, 'site'), appDir = path.join(root, 'Reader-linux'), user = path.join(root, 'userdata', 'full-update'), nw = path.join(root, 'newapp');
  fs.mkdirSync(site); fakeApp(appDir, '1.8.2'); fakeApp(nw, version);
  const zp = path.join(root, 'new.zip'); execFileSync('zip', ['-r', '-X', '-q', zp, '.'], { cwd: nw }); const z = fs.readFileSync(zp);
  const routes = { [`/full-${version}.zip`]: z }; const { srv, port } = await serve(routes);
  const pol = localPolicy(port, policyExtra), info = { version, starter: 2, sha256: crypto.createHash('sha256').update(z).digest('hex'), size: z.length, url: pol.expectedUrl(version) };
  info.signature = crypto.sign(null, C.fullSignedText(info), good.privateKey).toString('base64');
  routes['/full.json'] = JSON.stringify(info);
  const mk = (running = '1.8.2') => C.createFull({ fetch, publicKey: good.publicKey, baseUrl: `http://127.0.0.1:${port}/`, root: user, appDir, exe: 'Reader', running, policy: pol, platform: 'linux', spawn });
  return { root, appDir, user, srv, mk, routes, info };
}
test('manager: check reads full.json only (no download), download -> staged, one version, silent failure leaves nothing staged', async () => {
  const w = await world(), f = w.mk();
  const info = await f.info('1.9.0'); assert.equal(info.version, '1.9.0'); assert.ok(!fs.existsSync(w.user) || fs.readdirSync(w.user).length === 0);   // check downloaded nothing
  assert.ok(f.canSwap()); assert.equal(f.staged('1.9.0'), null);
  await assert.rejects(w.mk().info('1.9.1'), /doesn't match/);                  // full.json for a different version than announced
  await assert.rejects(w.mk('1.9.0').info('1.9.0'), /doesn't match/);           // not newer than running
  const prog = []; await f.download(info, (p) => prog.push(p));
  assert.ok(prog.length && prog.at(-1) === 100); assert.ok(f.staged('1.9.0')); assert.ok(fs.existsSync(path.join(f.stage, 'Reader'))); assert.ok(!fs.readdirSync(w.user).some((n) => n.endsWith('.zip') || n.endsWith('.part')));
  assert.ok(w.mk().staged('1.9.0'), 'a new run of the app finds the finished download');
  // failure: tampered zip on the server -> refused, nothing staged
  const w2 = await world(); const f2 = w2.mk(), i2 = await f2.info('1.9.0'); w2.routes['/full-1.9.0.zip'] = Buffer.concat([Buffer.from([0]), w2.routes['/full-1.9.0.zip'].subarray(1)]);
  await assert.rejects(f2.download(i2), /doesn't match/); assert.equal(f2.staged(), null); assert.ok(!fs.existsSync(f2.stage));
  // signed but hostile zip content (zip-slip) -> refused, nothing staged
  const w3 = await world(); const evilZip = zip([{ name: '../pwn', data: 'x' }, { name: 'Reader', data: '#!/bin/sh\n' }]);
  w3.routes['/full-1.9.0.zip'] = evilZip; const i3 = { ...w3.info, sha256: crypto.createHash('sha256').update(evilZip).digest('hex'), size: evilZip.length }; i3.signature = crypto.sign(null, C.fullSignedText(i3), good.privateKey).toString('base64'); w3.routes['/full.json'] = JSON.stringify(i3);
  const f3 = w3.mk(); await assert.rejects(f3.download(await f3.info('1.9.0')), /Unsafe path/); assert.equal(f3.staged(), null); assert.ok(!fs.existsSync(path.join(w3.root, 'pwn')));
  for (const x of [w, w2, w3]) x.srv.close();
});
test('manager: an unwritable app folder is detected; bad full.json (wrong key, missing) refused', async () => {
  const w = await world(), f = w.mk();
  fs.chmodSync(w.root, 0o555); const can = f.canSwap(); fs.chmodSync(w.root, 0o755);
  if (process.getuid && process.getuid() !== 0) assert.equal(can, false);
  const bad = { ...w.info, signature: crypto.sign(null, C.fullSignedText(w.info), evil.privateKey).toString('base64') }; w.routes['/full.json'] = JSON.stringify(bad); await assert.rejects(w.mk().info('1.9.0'), /isn't signed/);
  delete w.routes['/full.json']; await assert.rejects(w.mk().info('1.9.0'), /isn't published/); w.srv.close();
  assert.equal(C.pathSafe('C:\\a%b', 'win32'), false); assert.equal(C.pathSafe('C:\\Users\\Jane Doe\\Reader', 'win32'), true); assert.equal(C.pathSafe('/a"b', 'linux'), false);
});
test('END TO END (Linux): download, stage, swap while the old app exits, new version starts, .old kept then cleaned; failed swap goes back', async () => {
  const w = await world(), f = w.mk(), info = await f.info('1.9.0'); await f.download(info);
  // a "running old app" the helper must wait for
  const old = spawn('/bin/sh', ['-c', 'sleep 2'], { stdio: 'ignore' }); const t0 = Date.now();
  assert.equal(f.apply(old.pid), true);
  const started = path.join(w.root, 'started-1.9.0.txt');
  for (let i = 0; i < 100 && !fs.existsSync(started); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(fs.existsSync(started), 'new version started'); assert.ok(Date.now() - t0 >= 1500, 'waited for the old app to exit');
  assert.equal(fs.readFileSync(path.join(w.appDir, 'resources/app.asar'), 'utf8'), 'asar 1.9.0'); assert.ok(fs.existsSync(f.oldDir), '.old kept until the new app is healthy'); assert.ok(!fs.existsSync(f.stage)); assert.ok(!fs.existsSync(f.stamp));
  w.mk('1.9.0').cleanup(); assert.ok(!fs.existsSync(f.oldDir)); old.kill();
  // failure: .new vanished before the swap -> old app comes back untouched and is started again
  const w2 = await world(), g = w2.mk(); await g.download(await g.info('1.9.0'));
  const swapOnly = C.swapScript('linux', { pid: 999999, appDir: w2.appDir, newDir: g.stage + '-missing', oldDir: g.oldDir, exe: 'Reader', stamp: g.stamp });
  const sh = path.join(w2.root, 'fail.sh'); fs.writeFileSync(sh, swapOnly); execFileSync('/bin/sh', [sh]);
  for (let i = 0; i < 50 && !fs.existsSync(path.join(w2.root, 'started-1.8.2.txt')); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.readFileSync(path.join(w2.appDir, 'resources/app.asar'), 'utf8'), 'asar 1.8.2'); assert.ok(fs.existsSync(path.join(w2.root, 'started-1.8.2.txt')), 'old app restarted');
  w.srv.close(); w2.srv.close();
});
test('helper scripts: windows script has the safe shape and refuses unsafe paths or pids', () => {
  const o = { pid: 4242, appDir: 'C:\\Users\\Jane Doe\\Downloads\\Reader-win32-x64', newDir: 'C:\\Users\\Jane Doe\\Downloads\\Reader-win32-x64.new', oldDir: 'C:\\Users\\Jane Doe\\Downloads\\Reader-win32-x64.old', exe: 'Reader.exe', stamp: 'C:\\U\\staged.json' };
  const s = C.swapScript('win32', o);
  for (const x of ['set "PID=4242"', 'tasklist /FI "PID eq %PID%"', 'move "%APP%" "%OLD%"', 'move "%NEW%" "%APP%"', 'move "%OLD%" "%APP%"', 'start "" "%APP%\\%EXE%"']) assert.ok(s.includes(x), x);
  assert.ok(s.indexOf('move "%APP%" "%OLD%"') < s.indexOf('move "%NEW%" "%APP%"')); assert.ok(!/powershell|curl|http/i.test(s)); assert.ok(s.includes('\r\n'));
  for (const bad of [{ appDir: 'C:\\a%b' }, { appDir: 'C:\\a"b' }, { exe: 'x&calc.exe' }, { newDir: 'C:\\a\nb' }, { pid: 0 }, { pid: '1; rm -rf' }]) assert.throws(() => C.swapScript('win32', { ...o, ...bad }));
  const sh = C.swapScript('linux', { ...o, appDir: "/a/it's", exe: 'R' }); assert.ok(sh.includes("APP='/a/it'\\''s'"));
});
