// The lost-library guard, the parts that need no browser. Run: node --test test/library.test.mjs  (the rest: test/library-browser.mjs)
import test from 'node:test'; import assert from 'node:assert/strict';
import { judge, isLibraryError, libraryError, keepOpened, startNewLibrary, openLibrary, screenFor, refusal } from '../js/library.js';

const base = { marker: false, books: 0, expected: 0, had: false, dataLoss: false, lost: false };
const is = (over, want, what) => assert.equal(judge({ ...base, ...over }), want, what);
const store = (o = {}) => ({ getItem: (k) => o[k] ?? null, setItem: (k, v) => { o[k] = String(v); }, removeItem: (k) => { delete o[k]; }, o });
const err = (name) => new DOMException('x', name);

test('no false alarm', () => {
  is({}, 'ok', 'first visit, private window, or site data cleared on purpose (localStorage is gone too)');
  is({ books: 3 }, 'ok', 'update from 1.9.2: books, no record or count yet');
  is({ had: true }, 'ok', 'empty shelf, database remade');
  is({ marker: true, expected: 1 }, 'ok', 'own books removed, count behind');
  is({ marker: true, expected: 5 }, 'ok', 'removed in another tab');
  is({ dataLoss: true }, 'ok', 'data loss where nothing was ever held');
});
test('lost', () => {
  is({ expected: 2, had: true }, 'lost'); is({ expected: 2, had: true, dataLoss: true }, 'lost'); is({ had: true, dataLoss: true }, 'lost'); is({ lost: true }, 'lost', 'still at the next start');
});
test('which screen', () => {
  assert.equal(screenFor({ lost: true }, store()), 'lost');
  assert.equal(screenFor({ why: 'busy' }, store({ 'reader.lib': '1' })), 'busy');
  assert.equal(screenFor({ why: 'newer' }, store()), 'newer');
  assert.equal(screenFor(err('InvalidStateError'), store()), 'store', 'never worked here');
  assert.equal(screenFor(err('UnknownError'), store({ 'reader.lib': '1' })), 'unreadable');
});
test('only data errors are marked', () => {
  assert.ok(isLibraryError(libraryError(err('UnknownError'))));
  assert.ok(!isLibraryError(libraryError(err('NotFoundError'))) && !isLibraryError(new TypeError('x')));
});
test('new library: forgets the count, keeps reading places', () => {
  const s = store({ 'reader.count': '4', 'reader.lib': '1', 'reader.lost': '1', 'reader.last': 'a', 'reader.pos.a': '{}' });
  startNewLibrary(s);
  for (const k of ['reader.count', 'reader.lib', 'reader.lost', 'reader.last']) assert.ok(!(k in s.o), k);
  assert.equal(s.o['reader.pos.a'], '{}');
});
test('last opened: retried quietly, and a removed book does not come back', async () => {
  for (const [rows, want] of [[[{ id: 'a' }], 1], [[undefined], 0]]) {
    const puts = []; let n = 0, later;
    await keepOpened({ put: async (_, v) => { if (!n++) throw new Error('no'); puts.push(v); }, get: async () => rows.shift() }, { id: 'a', opened: 7 }, (f) => { later = f; });
    later(); await new Promise((r) => setTimeout(r, 5));
    assert.equal(puts.length, want);
  }
});
test('a failed open ends, resets, and says why', async () => {
  let resets = 0;
  const run = (idb, upgrade = () => {}, wait = 1000) => openLibrary({ name: 'x', ver: 2, upgrade, reset: () => resets++, idb, ls: store(), wait }).catch((e) => e);
  assert.ok(isLibraryError(await run({ open: () => ({}) }, undefined, 20)), 'never answers');
  const fail = async (name, upgrade) => { const r = {}; const p = run({ open: () => r }, upgrade); try { r.onupgradeneeded?.({}); } catch {} r.error = err(name); r.onerror(); return p; };
  assert.equal((await fail('VersionError')).why, 'newer');
  assert.ok(isLibraryError(await fail('UnknownError')));
  const fault = await fail('AbortError', () => { throw new TypeError('bad code'); });
  assert.ok(fault instanceof TypeError && !isLibraryError(fault));
  assert.equal(resets, 4);
  const b = {}; const late = run({ open: () => b }, undefined, 20); b.onblocked();
  assert.equal((await late).why, 'busy', 'blocked, and the open time runs out first');
});
test('a refused update is said; being offline stays silent', () => {
  assert.match(refusal({ state: 'error', message: "The update isn't signed correctly, so it was refused." }), /refused/);
  assert.equal(refusal({ state: 'refused', message: 'No.' }), 'No.');
  assert.equal(refusal({ state: 'error', message: "Couldn't reach the update site. Check your internet." }), '');
  assert.equal(refusal({ state: 'available' }), '');
});
