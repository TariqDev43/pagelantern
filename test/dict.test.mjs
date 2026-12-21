// Run: node --test test/dict.test.mjs   (pure functions only; the real dictionary is never called)
import test from 'node:test'; import assert from 'node:assert/strict';
import { cleanWord, normalize } from '../js/dict.js';
test('cleanWord accepts one plain word only', () => {
  assert.equal(cleanWord('  Serendipity, '), 'serendipity'); assert.equal(cleanWord('don\u2019t'), "don't"); assert.equal(cleanWord('well-known.'), 'well-known');
  for (const b of ['two words', '', 'a/b', '123', 'x'.repeat(41), '\u00e9t\u00e9', null]) assert.equal(cleanWord(b), null, String(b));
});
test('normalize keeps 3 meanings, 5 synonyms, IPA and examples', () => {
  const data = [{ word: 'run', phonetic: '/\u0279\u028cn/', meanings: [
    { partOfSpeech: 'verb', synonyms: ['a', 'b', 'c', 'd', 'e', 'f'], definitions: [{ definition: 'd1', example: 'e1' }, { definition: 'd2' }, { definition: 'd3' }, { definition: 'd4' }] },
    { partOfSpeech: 'noun', definitions: [{ definition: 'n1' }] }] }];
  const r = normalize('run', data);
  assert.equal(r.phonetic, '/\u0279\u028cn/'); assert.equal(r.meanings.reduce((n, m) => n + m.defs.length, 0), 3);
  assert.equal(r.meanings[0].syn.length, 5); assert.equal(r.meanings[0].defs[0].ex, 'e1'); assert.equal(r.meanings.length, 1);
});
test('normalize returns null for nothing usable', () => { assert.equal(normalize('x', []), null); assert.equal(normalize('x', { title: 'No Definitions Found' }), null); assert.equal(normalize('x', [{ meanings: [] }]), null); });
