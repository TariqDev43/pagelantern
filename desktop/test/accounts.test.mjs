// Pagelantern accounts client (js/cloud.js): sign up / sign in states, free vs owner, word sync, limits. Fake server, fake storage: no network.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const src = fs.readFileSync(new URL('../../js/cloud.js', import.meta.url), 'utf8').replace("import * as db from './db.js';", 'const db = globalThis.__db;');
const store = { anns: [], books: [] };
globalThis.__db = { all: async (s) => (s === 'anns' ? store.anns : s === 'books' ? store.books : []), get: async () => null, put: async () => {}, del: async () => {}, delAnnsOfBook: async () => {} };
const { initCloud } = await import('data:text/javascript,' + encodeURIComponent(src));
const J = (o) => new TextEncoder().encode(JSON.stringify(o));
function setup({ stored = null, server } = {}) {
  const ls = new Map(); if (stored) ls.set('reader.cloud', JSON.stringify(stored));
  globalThis.localStorage = { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k), get length() { return ls.size; }, key: (i) => [...ls.keys()][i] };
  const calls = []; let tok = stored ? 'a'.repeat(64) : null;
  const wordsDb = new Map(); store.anns.length = 0; store.books.length = 0; const anns = store.anns, books = store.books;
  globalThis.window = { readerApp: {
    cloudToken: async (op, v) => { if (op === 'set') tok = v; if (op === 'clear') tok = null; return tok; },
    cloud: async (r) => { calls.push(r); const j = JSON.parse(typeof r.body === 'string' ? r.body : '{}'); const out = server(r.query, j, r) || { status: 404, json: { ok: false } }; return { status: out.status ?? 200, type: 'application/json', data: J(out.json) }; } } };
  const words = { all: async () => [...wordsDb.values()], put: async (w) => { wordsDb.set(w.word, w); }, drop: async (w) => { wordsDb.delete(w); } };
  const c = initCloud({ onChange() {}, toast() {}, deviceDefault: 'Test', words });
  return { c, calls, wordsDb, anns, books, ls };
}
const okSync = (extra = {}) => ({ json: { ok: true, rev: 1, more: false, books: [], pos: [], items: [], ...extra } });

test('sign up sends a lowercased email; server errors reach the screen; no token is stored', async () => {
  const { c, calls } = setup({ server: (q, j) => (q === 'a=signup' ? (j.password.length < 10 ? { status: 400, json: { ok: false, error: 'Use at least 10 characters.' } } : { json: { ok: true } }) : null) });
  assert.deepEqual(await c.signUp(' Bob@Example.COM ', 'long-enough-pass'), { ok: true }); assert.equal(JSON.parse(calls[0].body).email, 'bob@example.com');
  assert.equal((await c.signUp('b@e.com', 'short')).error, 'Use at least 10 characters.'); assert.equal(c.signedIn(), false);
});
test('email sign in = free account; username sign in = owner; unverified is flagged', async () => {
  const { c } = setup({ server: (q, j) => q === 'a=login' ? (j.email === 'new@e.com' ? { status: 403, json: { ok: false, error: 'Confirm your email first.', unverified: true } } : { json: { ok: true, token: 'b'.repeat(64), device: 'D', email: j.email, plan: 'free' } }) : q === 'a=signin' ? { json: { ok: true, token: 'c'.repeat(64), device: 'D', plan: 'owner' } } : null });
  const u = await c.signIn('new@e.com', 'x'); assert.equal(u.ok, false); assert.equal(u.unverified, true); assert.equal(c.signedIn(), false);
  assert.equal((await c.signIn('Bob@E.com', 'pw')).ok, true); assert.equal(c.signedIn(), true); assert.equal(c.isOwner(), false); assert.equal(c.status().plan, 'free'); assert.equal(c.status().user, 'bob@e.com');
  assert.equal((await c.signIn('owner', 'pw')).ok, true); assert.equal(c.isOwner(), true);
});
test('a session saved before accounts existed is the owner (the owner stays signed in)', () => {
  const { c } = setup({ stored: { user: 'owner', device: 'PC', rev: 3, lastSync: 1, books: {}, gone: {} }, server: () => null }); assert.equal(c.signedIn(), true); assert.equal(c.isOwner(), true);
});
test('free account: books stay local, badge says "On this device", no book calls', async () => {
  const { c, calls, books } = setup({ stored: { user: 'b@e.com', plan: 'free', device: 'D', rev: 0, lastSync: 0, books: {}, gone: {} }, server: (q) => (q === 'a=sync' ? okSync() : null) });
  books.push({ id: 'b1', blob: new Blob(['x']), kind: 'epub' });
  assert.deepEqual(c.bookState('b1', true), { k: 'local' }); assert.equal(c.bookState('b2', false), null); assert.deepEqual(c.cloudBooks(), []);
  c.queueUpload('b1'); await c.sync();
  assert.deepEqual([...new Set(calls.map((x) => x.query))], ['a=sync']); assert.equal(await c.pendingCount(), 0);
});
test('saved words sync both ways, including removals', async () => {
  const { c, calls, wordsDb } = setup({ stored: { user: 'b@e.com', plan: 'free', device: 'D', rev: 0, lastSync: 0, books: {}, gone: {} },
    server: (q) => (q === 'a=sync' ? okSync({ items: [{ book: '__words', id: 'w:river', u: 500, deleted: false, data: { word: 'river', def: 'a stream', t: 500, u: 500 } }, { book: '__words', id: 'w:gone', u: 600, deleted: true, data: null }] }) : null) });
  wordsDb.set('cat', { word: 'cat', def: 'pet', t: 100, u: 100 }); wordsDb.set('gone', { word: 'gone', t: 50, u: 50 });
  assert.equal(await c.pendingCount(), 2);
  await c.sync(); const sent = JSON.parse(calls.find((x) => x.query === 'a=sync').body).items;
  assert(sent.some((i) => i.book === '__words' && i.id === 'w:cat' && i.data.def === 'pet')); assert.equal(wordsDb.get('river').def, 'a stream');
  assert.equal(wordsDb.has('gone'), false, 'a removal from another device is applied here and its tombstone cleaned up'); assert.equal(await c.pendingCount(), 0);
  wordsDb.set('cat', { word: 'cat', deleted: true, u: 900 }); await c.sync();
  assert(JSON.parse(calls.filter((x) => x.query === 'a=sync').at(-1).body).items.some((i) => i.id === 'w:cat' && i.deleted)); assert.equal(wordsDb.has('cat'), false);
});
test('reaching the free limit shows a clear message', async () => {
  const { c } = setup({ stored: { user: 'b@e.com', plan: 'free', device: 'D', rev: 0, lastSync: 0, books: {}, gone: {} }, server: (q) => (q === 'a=sync' ? okSync({ limited: true }) : null) });
  await c.sync(); assert.match(c.state.error, /limit reached/);
});
test('delete account clears this device; wrong password keeps the session', async () => {
  const { c } = setup({ stored: { user: 'b@e.com', plan: 'free', device: 'D', rev: 0, lastSync: 0, books: {}, gone: {} }, server: (q, j) => (q === 'a=delete_account' ? (j.password === 'right' ? { json: { ok: true } } : { status: 401, json: { ok: false, error: 'Wrong password.' } }) : null) });
  const bad = await c.deleteAccount('nope'); assert.equal(bad.ok, false); assert.equal(c.signedIn(), true);
  assert.equal((await c.deleteAccount('right')).ok, true); assert.equal(c.signedIn(), false);
});
test('forgot and resend always ask the server and report only ok or a rate-limit message', async () => {
  const { c } = setup({ server: (q) => (q === 'a=forgot' ? { json: { ok: true, message: 'x' } } : q === 'a=resend' ? { status: 429, json: { ok: false, error: 'Too many tries from your connection. Please wait an hour.' } } : null) });
  assert.equal((await c.mailAction('forgot', 'a@b.co')).ok, true); assert.match((await c.mailAction('resend', 'a@b.co')).error, /Too many/);
});
