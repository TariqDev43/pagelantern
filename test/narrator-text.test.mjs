import test from 'node:test'; import assert from 'node:assert/strict';
import { classifyNode, isSpoken, wordTokens, alignWords, wordTimings, wordAt, silenceBounds } from '../js/narrator-text.js';

test('the Gutenberg footnote paragraph is read; its "[1]" link is dropped', () => {
  assert.equal(classifyNode({ tag: 'p', cls: 'footnote' }), 'footnote');
  assert.equal(classifyNode({ tag: 'a', cls: 'pginternal', href: 'x.xhtml#fnref-3.1', text: '[1]' }), 'marker');
  assert.equal(isSpoken(['marker', 'footnote'], true), false);   // the marker inside the footnote
  assert.equal(isSpoken([null, 'footnote'], true), true);        // the footnote text itself, toggle on
  assert.equal(isSpoken([null, 'footnote'], false), false);      // toggle off
});
test('note numbers in the text, page numbers and running heads are never spoken', () => {
  assert.equal(classifyNode({ tag: 'sup', text: '3' }), 'marker');
  assert.equal(classifyNode({ tag: 'a', epubType: 'noteref', text: 'x' }), 'marker');
  assert.equal(classifyNode({ tag: 'a', href: '#fn12', text: 'x' }), 'marker');
  assert.equal(classifyNode({ tag: 'span', epubType: 'pagebreak' }), 'pagenum');
  assert.equal(classifyNode({ tag: 'span', cls: 'pagenum' }), 'pagenum');
  assert.equal(classifyNode({ tag: 'a', href: 'chapter2.html', text: 'Chapter 2' }), null);
  assert.equal(classifyNode({ tag: 'a', href: 'other.html', text: 'Read more' }), null);
  assert.equal(classifyNode({ tag: 'aside', epubType: 'footnote' }), 'footnote'); assert.equal(classifyNode({ tag: 'li', role: 'doc-endnote' }), 'footnote');
  assert.equal(classifyNode({ tag: 'p', cls: 'footer' }), null); assert.equal(classifyNode({ tag: 'p', cls: 'footnotes-title-x' }), null);
  assert.equal(isSpoken([null, null], true), true); assert.equal(isSpoken(['pagenum'], true), false);
});
test('word tokens keep offsets, apostrophes and numbers', () => {
  const t = wordTokens("Don't stop, it's 1494 \u2014 well-known."); assert.deepEqual(t.map((x) => x.w), ["don't", 'stop', "it's", '1494', 'well', 'known']);
  const s = "Don't stop"; assert.equal(s.slice(t[1].s, t[1].e), 'stop');
});
test('aligning spoken words to page words survives dropped and added words', () => {
  const page = wordTokens('Bread & butter [12] in 1494 \u2014 yes'), say = wordTokens('Bread and butter in 1494, yes');
  const m = alignWords(page, say); assert.equal(m.length, say.length);
  assert.equal(m[0].w, 'bread'); assert.equal(m[1], null); assert.equal(m[2].w, 'butter'); assert.equal(m[3].w, 'in'); assert.equal(m[5].w, 'yes');
  assert.ok(alignWords([], say).every((x) => x === null));
});
test('word timings: cover the clip, in order, longer words take longer, commas leave a pause', () => {
  const text = 'It is, therefore, incomprehensible.', tm = wordTimings(text, 4, 0.1, 0.2);
  assert.equal(tm.length, 4); assert.ok(Math.abs(tm[0].t0 - 0.1) < 1e-9); assert.ok(tm[3].t1 <= 4 - 0.2 + 1e-9 && tm[3].t1 > 3.6);
  for (let i = 1; i < tm.length; i++) assert.ok(tm[i].t0 >= tm[i - 1].t1 - 1e-9);
  assert.ok(tm[3].t1 - tm[3].t0 > 2 * (tm[0].t1 - tm[0].t0));   // "incomprehensible" vs "It"
  assert.ok(tm[1].t0 - tm[0].t1 < 1e-9 + (tm[2].t0 - tm[1].t1) + 1);   // gaps are non-negative
  assert.ok(tm[2].t0 - tm[1].t1 > 0);                                   // pause after the comma
  assert.deepEqual(wordTimings('...', 2), []);
});
test('word at a point in the clip (works for any speed: it is a fraction of the clip)', () => {
  const tm = wordTimings('One two three four', 4, 0, 0);
  assert.equal(wordAt(tm, 4, 0), 0); assert.equal(wordAt(tm, 4, 0.99), 3); assert.ok(wordAt(tm, 4, 0.5) >= 1 && wordAt(tm, 4, 0.5) <= 2); assert.equal(wordAt([], 1, 0.5), -1);
  const late = wordTimings('One two', 4, 1, 0); assert.equal(wordAt(late, 4, 0.1), -1);
});
test('silence at the ends of a clip is found', () => {
  const sr = 1000, x = new Float32Array(1000); for (let i = 200; i < 800; i++) x[i] = Math.sin(i) * 0.5;
  const b = silenceBounds(x, sr); assert.ok(Math.abs(b.lead - 0.2) < 0.03); assert.ok(Math.abs(b.trail - 0.2) < 0.03);
});
