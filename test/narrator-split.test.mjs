import test from 'node:test'; import assert from 'node:assert/strict';
import { splitSentences, speakable, blankRanges, MAX_LEN } from '../js/narrator-split.js';
const sp = (t, b) => splitSentences(t, b).map((x) => t.slice(x.s, x.e));
test('basic sentences, quotes and ellipsis', () => {
  assert.deepEqual(sp('It was late. "Go home!" he said. Why not? Well\u2026 maybe.'), ['It was late.', '"Go home!"', 'he said.', 'Why not?', 'Well\u2026', 'maybe.']);
  assert.deepEqual(sp('She said, \u201CNo.\u201D Then she left.'), ['She said, \u201CNo.\u201D', 'Then she left.']);
});
test('abbreviations, initials and numbers do not split', () => {
  assert.deepEqual(sp('Mr. Smith met Dr. Jones at 3.5 percent. They left.'), ['Mr. Smith met Dr. Jones at 3.5 percent.', 'They left.']);
  assert.deepEqual(sp('J. R. Tolkien wrote it. Fine.'), ['J. R. Tolkien wrote it.', 'Fine.']);
  assert.deepEqual(sp('He sold apples, pears, etc. and then left. Done.'), ['He sold apples, pears, etc. and then left.', 'Done.']);
});
test('hard breaks (headings, paragraphs) always split; no-letter bits are skipped', () => {
  const t = 'CHAPTER I The start Once upon a time there was a king.'; const i = t.indexOf('Once');
  assert.deepEqual(sp(t, [i]), ['CHAPTER I The start', 'Once upon a time there was a king.']);
  assert.deepEqual(sp('* * * 12 . Hello there.'), ['Hello there.']);
});
test('offsets point at the original text', () => {
  const t = '  First one.   Second one.  '; const r = splitSentences(t);
  assert.equal(t.slice(r[0].s, r[0].e), 'First one.'); assert.equal(t.slice(r[1].s, r[1].e), 'Second one.');
});
test('long sentences are cut at a comma or space below the limit', () => {
  const t = Array.from({ length: 80 }, (_, i) => 'word' + i).join(', ') + '.'; const r = sp(t);
  assert.ok(r.length > 1); for (const s of r) assert.ok(s.length <= MAX_LEN, s.length); assert.equal(r.join(' ').replace(/\s+/g, ' ').length >= t.length - r.length, true);
  const nospace = 'x'.repeat(700); assert.ok(sp(nospace).every((s) => s.length <= MAX_LEN));
});
test('speakable and blankRanges', () => {
  assert.equal(speakable('He  said\u2014no [12] & left.'), 'He said, no and left.');
  const t = 'Hello 12 world'; assert.equal(blankRanges(t, [[6, 8]]), 'Hello    world'); assert.equal(blankRanges(t, []).length, t.length);
});
test('empty and weird input', () => { assert.deepEqual(splitSentences(''), []); assert.deepEqual(splitSentences('   \n  '), []); assert.deepEqual(sp('No end'), ['No end']); });
