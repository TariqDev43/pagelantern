import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const src = fs.readFileSync(new URL('../app.mjs', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('const DICT_WORD'), src.indexOf('export async function start('));
const { dictionary } = await import('data:text/javascript,' + encodeURIComponent(block));
const resp = (status, headers, body = '') => ({ status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, arrayBuffer: async () => new TextEncoder().encode(body).buffer });
const none = async () => { throw new Error('must not fetch'); };

test('rejects anything that is not one plain word', async () => {
  for (const w of ['', 'a b', '../x', 'Word', 'x/y', 'a?b=1', '1abc', "-a", 'a'.repeat(41), 'caf\u00e9', null, 42, 'a#b']) assert.equal((await dictionary(w, none)).ok, false, String(w));
});
test('fetches only the fixed host, no redirects, no cookies', async () => {
  let seen;
  const r = await dictionary("don't-stop", async (u, o) => { seen = { u, o }; return resp(200, { 'content-type': 'application/json; charset=utf-8' }, '[{"word":"x"}]'); });
  assert.equal(r.ok, true); assert.deepEqual(r.data, [{ word: 'x' }]);
  assert.ok(seen.u.startsWith('https://api.dictionaryapi.dev/api/v2/entries/en/')); assert.equal(seen.o.redirect, 'manual'); assert.equal(seen.o.credentials, 'omit');
});
test('404 means no entry; redirects, wrong type, big answers and network errors fail', async () => {
  assert.equal((await dictionary('zzzz', async () => resp(404, {}))).status, 404);
  assert.equal((await dictionary('go', async () => resp(302, { location: 'https://evil.example' }))).ok, false);
  assert.equal((await dictionary('go', async () => resp(200, { 'content-type': 'text/html' }, '<x>'))).ok, false);
  assert.equal((await dictionary('go', async () => resp(200, { 'content-type': 'application/json' }, ' '.repeat(210 * 1024)))).ok, false);
  assert.equal((await dictionary('go', async () => { throw new Error('offline'); })).ok, false);
});
