// serve.mjs: shares its proxy cores with the desktop app, serves only allow-listed files, checks the Host header, and keeps every proxy shut when it should be.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { createServer, cloudUrl } from '../serve.mjs';
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const serve = read('../serve.mjs'), app = read('../desktop/app.mjs');
const cut = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b) + b.length);

test('serve.mjs and desktop/app.mjs run word-for-word the same proxy cores', () => {
  for (const n of ['GB', 'DICT', 'LIBS', 'TTS']) { const a = `// ---- ${n}-CORE BEGIN`, b = `// ---- ${n}-CORE END ${n === 'GB' || n === 'DICT' ? '----' : '----'}`; assert.ok(app.includes(a) && serve.includes(a), n); assert.equal(cut(serve, a, b), cut(app, a, b), n + ' core differs'); }
});
const start = (o) => new Promise((r) => { const s = createServer(o); s.listen(0, '127.0.0.1', () => r({ s, port: s.address().port })); });
const get = (port, p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, opts);

test('static files: only the app, with the marker header and strict page rules', async () => {
  const { s, port } = await start();
  try {
    assert.equal(s.address().address, '127.0.0.1');
    const r = await get(port, '/'); assert.equal(r.status, 200); assert.equal(r.headers.get('x-vellum-proxy'), '1'); assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    for (const p of ['/js/app.js', '/css/reader.css', '/vendor/jszip.min.js', '/sample/pagelantern-sample.epub', '/pagelantern.config.json']) assert.equal((await get(port, p)).status, 200, p);
    for (const p of ['/serve.mjs', '/desktop/app.mjs', '/.git/config', '/package.json', '/js/../serve.mjs', '/%2e%2e/serve.mjs', '/pagelantern.config.local.json', '/scripts/scan-private.mjs', '/js/', '/nothing']) assert.equal((await get(port, p)).status, 404, p);
    assert.equal((await get(port, '/', { method: 'POST' })).status, 405);
    const cfg = await (await get(port, '/pagelantern.config.json')).json(); assert.deepEqual(cfg, { cloud: { enabled: false }, updates: { enabled: false } });
  } finally { s.close(); }
});
test('a wrong Host header is refused (DNS rebinding)', async () => {
  const { s, port } = await start();
  try { const http = await import('node:http'); const code = await new Promise((r) => http.get({ host: '127.0.0.1', port, path: '/', headers: { host: 'evil.example' } }, (x) => { x.resume(); r(x.statusCode); })); assert.equal(code, 421); } finally { s.close(); }
});
test('proxy routes refuse anything off the allowlist without any network', async () => {
  const { s, port } = await start();
  try {
    for (const p of ['/gb/ebooks/1.epub', '/gb/../x', '/gb/ebooks/abc.opds', '/dict/Hello%20World', '/dict/', '/lib/ia/search?q=', '/lib/zz/x', '/lib/ia/download/a/b.epub', '/tts/hf/evil.bin', '/tts/..%2fx', '/tts/ort/x.wasm']) assert.ok([404, 400].includes((await get(port, p)).status), p);
    assert.equal((await get(port, '/gb/ebooks/12.opds', { method: 'POST' })).status, 405);
    const c = await get(port, '/cloud/?a=books'); assert.equal(c.status, 503);   // cloud is off by default
  } finally { s.close(); }
});
test('--no-proxy behaves like a plain static host', async () => {
  const { s, port } = await start({ proxies: false });
  try { const r = await get(port, '/'); assert.equal(r.status, 200); assert.equal(r.headers.get('x-vellum-proxy'), null); assert.equal((await get(port, '/dict/hello')).status, 404); assert.equal((await get(port, '/cloud/?a=books')).status, 404); } finally { s.close(); }
});
test('cloudUrl: off unless enabled with a plain https address', () => {
  assert.equal(cloudUrl({}), ''); assert.equal(cloudUrl({ cloud: { enabled: false, url: 'https://a.example/x' } }), '');
  assert.equal(cloudUrl({ cloud: { enabled: true, url: 'https://a.example/api/x.php' } }), 'https://a.example/api/x.php');
  for (const url of ['http://a.example/x', 'https://u:p@a.example/x', 'https://a.example:444/x', 'https://a.example/x?y=1', 'x']) assert.equal(cloudUrl({ cloud: { enabled: true, url } }), '', url);
});
