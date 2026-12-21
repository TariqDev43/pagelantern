// Narrator voice bridge (v1.7.0): exact-file allowlist, hosts, redirects, size caps. No network: fetch is faked.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const mark = (s) => s.slice(s.indexOf('// ---- TTS-CORE BEGIN'), s.indexOf('// ---- TTS-CORE END ----') + 25);
const block = mark(fs.readFileSync(new URL('../app.mjs', import.meta.url), 'utf8'));
const { ttsPlan, ttsFetch } = await import('data:text/javascript,' + encodeURIComponent(block));
test('the local server (serve.mjs) runs the identical code', () => {
  const srv = new URL('../../serve.mjs', import.meta.url);
  assert.equal(mark(fs.readFileSync(srv, 'utf8')), block);
});
test('good paths map to exact files on fixed hosts', () => {
  const ok = (rel, host, start) => { const p = ttsPlan(rel); assert.ok(p, rel); const u = new URL(p.url); assert.equal(u.protocol, 'https:'); assert.equal(u.hostname, host); assert.ok(p.url.startsWith(start), rel); assert.equal(u.search, ''); };
  const hf = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';
  for (const f of ['onnx/model_quantized.onnx', 'onnx/model.onnx', 'config.json', 'tokenizer.json', 'tokenizer_config.json', 'voices/af_heart.bin', 'voices/bm_george.bin']) ok('hf/' + f, 'huggingface.co', hf + f);
  ok('ort/ort-wasm-simd-threaded.jsep.wasm', 'cdn.jsdelivr.net', 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/');
  ok('engine/kokoro.web.js', 'cdn.jsdelivr.net', 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js');
});
test('exactly one engine file is reachable, and it is the pinned kokoro-js 1.2.1 file', () => {
  const p = ttsPlan('engine/kokoro.web.js'); assert.equal(p.url, 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js'); assert.equal(p.pin, true);
  for (const b of ['engine/', 'engine', 'engine/kokoro.web.js/', 'engine/kokoro.js', 'engine/../x', 'engine//kokoro.web.js', 'engine/KOKORO.WEB.JS', 'engine/kokoro.web.js?x=1', 'engine/kokoro.node.js', 'engine/ort-jsep.js']) assert.equal(ttsPlan(b), null, b);
  assert.match(block, /sha256: '6067712fe4c43cdb36c762f860a5ab8d96ea1d9c8882466438eb9f3d0d20be8f'/);
});
test('evil or unknown paths are refused', () => {
  const bad = ['', 'hf/', 'hf', 'hf/onnx/model_fp16.onnx', 'hf/onnx/model_q4.onnx', 'hf/../../etc/passwd', 'hf/voices/../config.json', 'hf/voices/af_heart.bin/x', 'hf/voices/zf_xiaobei.bin', 'hf/voices/AF_heart.bin', 'hf/voices/af_.bin', 'hf/voices/af_heart.bin?x=1', 'hf/README.md', 'hf/.gitattributes',
    'hf//config.json', 'hf/config.json#x', 'hf/config.json%00', 'hf/config.json\\x', 'hf/CONFIG.JSON', 'hf/__proto__', 'hf/constructor', 'hf/toString', 'hf/onnx/model_quantized.onnx/', 'ort/other.wasm', 'ort/../x', 'ort/ort-wasm-simd-threaded.jsep.mjs', 'x/config.json', 'https://evil.example/a', '//evil.example/a', '/hf/config.json', 'hf/' + 'a'.repeat(100)];
  for (const b of bad) assert.equal(ttsPlan(b), null, b);
  for (const b of [null, undefined, 5, {}, ['hf/config.json']]) assert.equal(ttsPlan(b), null);
});
const body = (n, chunk = 1000) => new ReadableStream({ start(c) { let left = n; while (left > 0) { c.enqueue(new Uint8Array(Math.min(chunk, left))); left -= chunk; } c.close(); } });
const res = (status, o = {}) => ({ status, headers: new Headers(o.headers || {}), body: o.body === undefined ? body(10) : o.body });
const drain = async (rd) => { let n = 0; const r = rd.getReader(); for (;;) { const { done, value } = await r.read(); if (done) return n; n += value.byteLength; } };
test('a good download streams through; the request is anonymous and not auto-redirected', async () => {
  let seen; const f = async (url, init) => { seen = { url, init }; return res(200, { headers: { 'content-length': '5000' }, body: body(5000) }); };
  const r = await ttsFetch('hf/config.json', f); assert.equal(r.status, 200); assert.equal(r.type, 'application/json'); assert.equal(r.length, 5000); assert.equal(await drain(r.body), 5000);
  assert.equal(seen.init.redirect, 'manual'); assert.equal(seen.init.credentials, 'omit'); assert.ok(!('cookie' in seen.init.headers));
});
test('redirects: only https hf.co hosts (HF CDN), never anything else', async () => {
  const via = (loc) => async (url) => (url === 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/config.json' ? res(302, { headers: { location: loc } }) : res(200, { body: body(10) }));
  for (const good of ['https://cdn-lfs.hf.co/x/y', 'https://us.aws.cdn.hf.co/xet-bridge-us/abc?z=1', 'https://cdn-lfs-us-1.hf.co/repos/a', '/onnx-community/other/resolve/main/x', 'https://huggingface.co/api/x']) assert.equal((await ttsFetch('hf/config.json', via(good))).status, 200, good);
  for (const evil of ['https://evil.example/x', 'http://cdn-lfs.hf.co/x', 'https://hf.co.evil.example/x', 'https://evilhf.co/x', 'https://huggingface.co.evil.example/x', 'https://user:pw@cdn.hf.co/x', 'https://cdn.hf.co:8443/x', 'https://127.0.0.1/x', 'https://localhost/x', 'ftp://cdn.hf.co/x', 'https://cdn.jsdelivr.net/x', 'data:text/plain,x']) assert.equal((await ttsFetch('hf/config.json', via(evil))).status, 502, evil);
  // the jsDelivr file may not redirect to Hugging Face, and the HF files may not redirect to jsDelivr
  const f2 = async () => res(302, { headers: { location: 'https://huggingface.co/x' } }); assert.equal((await ttsFetch('ort/ort-wasm-simd-threaded.jsep.wasm', f2)).status, 502);
  const f3 = async () => res(302, { headers: { location: 'https://cdn.jsdelivr.net/x' } }); assert.equal((await ttsFetch('hf/config.json', f3)).status, 502);
});
test('redirect loops stop', async () => { let n = 0; const f = async () => { n++; return res(302, { headers: { location: 'https://cdn.hf.co/a' } }); }; assert.equal((await ttsFetch('hf/config.json', f)).status, 502); assert.ok(n <= 5); });
test('size caps: declared too big is refused, undeclared too big stops the stream', async () => {
  const big = async () => res(200, { headers: { 'content-length': String(3 * 1024 * 1024) } }); assert.equal((await ttsFetch('hf/config.json', big)).status, 502);
  const liar = async () => res(200, { headers: { 'content-length': '10' }, body: body(3 * 1024 * 1024, 65536) });
  const r = await ttsFetch('hf/config.json', liar); assert.equal(r.status, 200); await assert.rejects(drain(r.body));
  const model = async () => res(200, { headers: { 'content-length': String(121 * 1024 * 1024) } }); assert.equal((await ttsFetch('hf/onnx/model_quantized.onnx', model)).status, 502);
  const voice = async () => res(200, { headers: { 'content-length': String(3 * 1024 * 1024) } }); assert.equal((await ttsFetch('hf/voices/af_heart.bin', voice)).status, 502);
});
test('errors become plain statuses', async () => {
  assert.equal((await ttsFetch('hf/config.json', async () => res(404))).status, 404); assert.equal((await ttsFetch('hf/config.json', async () => res(500))).status, 502);
  assert.equal((await ttsFetch('hf/config.json', async () => { throw new Error('offline'); })).status, 504); assert.equal((await ttsFetch('nope', async () => assert.fail('must not fetch'))).status, 404);
  assert.equal((await ttsFetch('hf/config.json', async () => res(200, { body: null }))).status, 502);
});

// ---- the optional engine file: pinned by sha256 (fake bytes with their own pin; the real file is checked too when a local copy is given) ----
const bytes = (n, seed = 7) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 255; return b; };
const hexOf = async (b) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');
const bodyOf = (b, chunk = 4096) => new ReadableStream({ start(c) { for (let i = 0; i < b.length; i += chunk) c.enqueue(b.slice(i, i + chunk)); c.close(); } });
const readAll = async (rd) => new Uint8Array(await new Response(rd).arrayBuffer());
test('engine: a file with the pinned hash is handed out, byte for byte', async () => {
  const good = bytes(50000), pin = await hexOf(good); let seen;
  const f = async (url, init) => { seen = { url, init }; return res(200, { headers: { 'content-length': String(good.length) }, body: bodyOf(good) }); };
  const r = await ttsFetch('engine/kokoro.web.js', f, pin); assert.equal(r.status, 200); assert.equal(r.length, good.length); assert.match(r.type, /^text\/javascript/);
  assert.deepEqual(await readAll(r.body), good); assert.equal(seen.url, 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js'); assert.equal(seen.init.credentials, 'omit'); assert.equal(seen.init.redirect, 'manual');
});
test('engine: a wrong hash is refused (one changed byte, a short file, an empty file), nothing is returned', async () => {
  const good = bytes(50000), pin = await hexOf(good), flipped = good.slice(); flipped[777] ^= 1;
  for (const evil of [flipped, good.slice(0, 49999), new Uint8Array(0), bytes(50000, 8), new TextEncoder().encode('self.__owned = 1;')]) {
    const r = await ttsFetch('engine/kokoro.web.js', async () => res(200, { body: bodyOf(evil) }), pin); assert.equal(r.status, 502); assert.equal(r.body, undefined);
  }
  // the real pin is used by default, so any fake file fails against it
  assert.equal((await ttsFetch('engine/kokoro.web.js', async () => res(200, { body: bodyOf(good) }))).status, 502);
});
test('engine: size cap, redirects and errors follow the same rules (jsDelivr only)', async () => {
  const good = bytes(1000), pin = await hexOf(good);
  assert.equal((await ttsFetch('engine/kokoro.web.js', async () => res(200, { headers: { 'content-length': String(4 * 1024 * 1024) }, body: bodyOf(good) }), pin)).status, 502);
  assert.equal((await ttsFetch('engine/kokoro.web.js', async () => res(200, { headers: { 'content-length': '10' }, body: bodyOf(bytes(4 * 1024 * 1024), 65536) }), pin)).status, 502);
  let n = 0; const via = (loc) => async () => (n++ === 0 ? res(302, { headers: { location: loc } }) : res(200, { body: bodyOf(good) }));
  assert.equal((await ttsFetch('engine/kokoro.web.js', via('https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/other.js'), pin)).status, 200);
  for (const evil of ['https://evil.example/x.js', 'https://huggingface.co/x', 'http://cdn.jsdelivr.net/x', 'https://cdn.jsdelivr.net.evil.example/x', 'https://cdn.jsdelivr.net:8443/x', 'https://user:pw@cdn.jsdelivr.net/x']) { n = 0; assert.equal((await ttsFetch('engine/kokoro.web.js', via(evil), pin)).status, 502, evil); }
  assert.equal((await ttsFetch('engine/kokoro.web.js', async () => res(404), pin)).status, 404);
  assert.equal((await ttsFetch('engine/kokoro.web.js', async () => { throw new Error('offline'); }, pin)).status, 504);
});
const REAL = process.env.PAGELANTERN_ENGINE_COPY || '';
test('engine: the pin matches the real kokoro-js 1.2.1 file (needs a local copy: set PAGELANTERN_ENGINE_COPY)', { skip: !REAL || !fs.existsSync(REAL) }, async () => {
  const real = new Uint8Array(fs.readFileSync(REAL)), r = await ttsFetch('engine/kokoro.web.js', async () => res(200, { headers: { 'content-length': String(real.length) }, body: bodyOf(real, 65536) }));
  assert.equal(r.status, 200); assert.equal(r.length, 2135146);
});

test('a compressed answer: the declared length is the compressed size, so it is not passed on (the body would be cut short)', async () => {
  const full = 200000, f = async () => res(200, { headers: { 'content-length': '30000', 'content-encoding': 'br' }, body: body(full, 20000) });
  const r = await ttsFetch('hf/tokenizer.json', async () => res(200, { headers: { 'content-length': '30000', 'content-encoding': 'br' }, body: body(full, 20000) })); assert.equal(r.status, 200); assert.equal(r.length, 0); assert.equal(await drain(r.body), full);
  const r2 = await ttsFetch('hf/voices/af_heart.bin', async () => res(200, { headers: { 'content-length': '5000', 'content-encoding': 'identity' }, body: body(5000) })); assert.equal(r2.length, 5000);
});
