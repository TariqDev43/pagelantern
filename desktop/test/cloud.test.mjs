// The cloud bridge lives in app.mjs (imports electron), so load just that block and run it with a fake fetch.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const src = fs.readFileSync(new URL('../app.mjs', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('const CL_Q'), src.indexOf('export async function start('));
const { cloudCall: rawCall } = await import('data:text/javascript,' + encodeURIComponent(block));
const URL_ = 'https://cloud.example/api/reader.php';
const cloudCall = (r, f) => rawCall(r, f, URL_);
const tok = 'a'.repeat(64);
const resp = (status, headers = {}, body = '{"ok":true}') => ({ status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, arrayBuffer: async () => new TextEncoder().encode(body).buffer });
const bad = async () => { throw new Error('must not fetch'); };

test('rejects anything off the allowlist', async () => {
  for (const r of [null, { method: 'PATCH', query: 'a=books' }, { method: 'GET', query: 'a=books/../x' }, { method: 'GET', query: 'x=1' }, { method: 'GET', query: 'a=books&id=../../etc' }, { method: 'GET', query: 'https://evil.example/' }, { method: 'GET', query: 'a=' + 'x'.repeat(40) }]) {
    assert.equal((await cloudCall(r, bad)).status, 400, JSON.stringify(r));
  }
});
test('only the fixed address, only allowed headers, no cookies', async () => {
  let seen;
  const f = async (u, o) => { seen = { u, o }; return resp(200, { 'content-type': 'application/json; charset=utf-8' }); };
  const r = await cloudCall({ method: 'POST', query: 'a=sync', headers: { authorization: 'Bearer ' + tok, cookie: 'x=1', 'content-type': 'application/json', 'x-evil': '1' }, body: '{"since":0}' }, f);
  assert.equal(r.status, 200); assert.equal(seen.u, 'https://cloud.example/api/reader.php?a=sync');
  assert.deepEqual(Object.keys(seen.o.headers).sort(), ['authorization', 'content-type']); assert.equal(seen.o.credentials, 'omit'); assert.equal(seen.o.redirect, 'manual');
});
test('drops a malformed token and a bad content type', async () => {
  let seen; const f = async (u, o) => { seen = o; return resp(200); };
  await cloudCall({ method: 'GET', query: 'a=books', headers: { authorization: 'Bearer nope', 'content-type': 'text/html' } }, f);
  assert.deepEqual(Object.keys(seen.headers), []);
});
test('binary chunks pass through, download carries the total size', async () => {
  let seen; const f = async (u, o) => { seen = o; return resp(200, { 'content-type': 'application/octet-stream', 'x-total-size': '5000' }, 'abc'); };
  const r = await cloudCall({ method: 'POST', query: 'a=up_chunk&uid=ab12&off=0', headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/octet-stream' }, body: new Uint8Array([1, 2, 3]) }, f);
  assert.equal(seen.body.length, 3); assert.equal(r.total, 5000); assert.equal(r.data.length, 3);
});
test('network failure is a friendly error', async () => {
  const r = await cloudCall({ method: 'GET', query: 'a=books' }, async () => { throw new Error('x'); });
  assert.equal(r.status, 0); assert.match(new TextDecoder().decode(r.data), /Could not reach/);
});
test('with no address configured nothing is ever sent', async () => {
  const r = await rawCall({ method: 'GET', query: 'a=books', headers: {} }, bad);
  assert.equal(r.status, 503); assert.match(new TextDecoder().decode(r.data), /turned off/);
});
