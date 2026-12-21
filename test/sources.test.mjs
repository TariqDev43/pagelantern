// Run: node --test test/sources.test.mjs   (no network)
import test from 'node:test'; import assert from 'node:assert/strict';
import { parseIa, parseWs, mergeResults, iaAuthor, titleKey, licenceLine, sniff } from '../js/sources.js';
test('iaAuthor reads archive.org creators', () => {
  assert.equal(iaAuthor(['Marcus Aurelius, Emperor of Rome, 121-180', 'Long, George']), 'Marcus Aurelius');
  assert.equal(iaAuthor('Jowett, Benjamin, 1817-1893'), 'Benjamin Jowett'); assert.equal(iaAuthor('René Descartes'), 'René Descartes'); assert.equal(iaAuthor(undefined), '');
});
test('parseIa keeps good items and drops odd identifiers', () => {
  const r = parseIa({ response: { docs: [
    { identifier: 'meditationsofmar00marc', title: 'The meditations of Marcus Aurelius / translated by George Long.', creator: ['Marcus Aurelius, Emperor of Rome, 121-180'], year: 1887, language: ['Eng'] },
    { identifier: '../evil', title: 'x' }, { identifier: 'a..b', title: 'x' }, { identifier: 'ok', title: '' }, null,
    { identifier: 'cc', title: 'T', licenseurl: 'https://creativecommons.org/licenses/by-sa/4.0/' }] } });
  assert.equal(r.length, 2); assert.equal(r[0].title, 'The meditations of Marcus Aurelius'); assert.equal(r[0].author, 'Marcus Aurelius'); assert.equal(r[1].lic, 'by-sa');
});
test('parseWs keeps only top-level public-domain works', () => {
  const pg = (title, cats, extra = {}, index = 1) => ({ title, index, categories: cats.map((c) => ({ title: 'Category:' + c })), ...extra });
  const r = parseWs({ query: { pages: [
    pg('The Meditations of the Emperor Marcus Antoninus', ['1944 works', 'PD-old'], {}, 2), pg('Meditations', ['PD-old'], { pageprops: { disambiguation: '' } }),
    pg('Book/Chapter 1', ['PD-old']), pg('Some Modern Text', ['Copyrighted']), pg('Encyclopædia Britannica, Ninth Edition', ['PD-old']), pg('Walden', ['PD-old'], {}, 1)] } });
  assert.deepEqual(r.map((x) => x.title), ['Walden', 'The Meditations of the Emperor Marcus Antoninus']); assert.equal(r[1].year, 1944);
});
test('mergeResults collapses duplicates, preferring Gutenberg, and interleaves', () => {
  const gb = [{ src: 'gb', id: '2680', title: 'Meditations', author: 'Marcus Aurelius' }, { src: 'gb', id: '1', title: 'Walden', author: 'Henry David Thoreau' }];
  const ia = [{ src: 'ia', id: 'x', title: 'Meditations', author: 'Marcus Aurelius' }, { src: 'ia', id: 'y', title: 'Meditations', author: 'René Descartes' }];
  const ws = [{ src: 'ws', id: 'The Meditations', title: 'The Meditations', author: '' }];
  const m = mergeResults({ gb, ia, ws });
  assert.equal(m.filter((x) => /Meditations/.test(x.title)).length, 2);   // Aurelius (3 copies -> 1) + Descartes
  const aur = m.find((x) => x.author === 'Marcus Aurelius'); assert.equal(aur.src, 'gb'); assert.equal(aur.alsoOn.length, 1);
  assert.ok(m.some((x) => x.src === 'ia' && x.author === 'René Descartes'));
  assert.equal(titleKey('The Republic: or, On Justice'), 'republic');
});
test('different authors with the same title stay separate; licence lines', () => {
  const m = mergeResults({ gb: [{ src: 'gb', id: '1', title: 'Emma', author: 'Jane Austen' }], ia: [{ src: 'ia', id: 'e', title: 'Emma', author: 'Emma Goldman' }] });
  assert.equal(m.length, 2);
  assert.match(licenceLine({ src: 'ia', year: 1887 }), /1887/); assert.match(licenceLine({ src: 'ws' }), /CC BY-SA/); assert.match(licenceLine({ src: 'gb' }), /Gutenberg/);
});
test('sniff tells epub from pdf from html', () => {
  assert.equal(sniff(Uint8Array.of(0x50, 0x4b, 3, 4)), 'epub'); assert.equal(sniff(new TextEncoder().encode('%PDF-1.7')), 'pdf'); assert.equal(sniff(new TextEncoder().encode('<html>')), null);
});
