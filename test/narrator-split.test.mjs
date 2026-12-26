import test from 'node:test'; import assert from 'node:assert/strict';
import { splitSentences, speakable, blankRanges, assemble, pauseKinds, speechParts, firstClauseCut, phonemeEstimate, unfinished, MAX_PHONEMES } from '../js/narrator-split.js';
const sp = (t, b) => splitSentences(t, b).map((x) => t.slice(x.s, x.e));

/* ---- 1. splitting real-looking prose: all the examples are written for this test (nothing copied from a book) ---- */
const CASES = [
  // plain sentences
  ['The tide came in. The boats rocked. Nobody woke.', ['The tide came in.', 'The boats rocked.', 'Nobody woke.']],
  ['Is it far? It is not! Go on.', ['Is it far?', 'It is not!', 'Go on.']],
  // dialogue: a tag after a question or an exclamation belongs to the speech
  ['"Where?" he said. She pointed.', ['"Where?" he said.', 'She pointed.']],
  ['\u201CWhere are you going?\u201D asked Tom. Nobody answered.', ['\u201CWhere are you going?\u201D asked Tom.', 'Nobody answered.']],
  ['"Stop!" Mara cried. The cart slowed.', ['"Stop!" Mara cried.', 'The cart slowed.']],
  ['"Stop!" The cart slowed.', ['"Stop!"', 'The cart slowed.']],
  ['"Go home!" she whispered, and shut the door.', ['"Go home!" she whispered, and shut the door.']],
  ['He shouted, "Stop!" and ran.', ['He shouted, "Stop!" and ran.']],
  ['\u201CI know,\u201D she said. \u201CBut why now?\u201D Then silence.', ['\u201CI know,\u201D she said.', '\u201CBut why now?\u201D', 'Then silence.']],
  ['"Come in." He waited. "Please."', ['"Come in."', 'He waited.', '"Please."']],
  ['\u201CHe left.\u201D she said.', ['\u201CHe left.\u201D she said.']],
  // ellipsis
  ['Well\u2026 maybe so. We shall see.', ['Well\u2026 maybe so.', 'We shall see.']],
  ['It was... hard to say. Very hard.', ['It was... hard to say.', 'Very hard.']],
  ['He waited\u2026 Then the door opened.', ['He waited\u2026', 'Then the door opened.']],
  ['And then... nothing.', ['And then... nothing.']],
  // initials, titles, abbreviations
  ['J. R. Hale wrote it. Fine.', ['J. R. Hale wrote it.', 'Fine.']],
  ['Mr. and Mrs. Penn met Dr. Lowe. They left.', ['Mr. and Mrs. Penn met Dr. Lowe.', 'They left.']],
  ['She asked Prof. Ng about it. He nodded.', ['She asked Prof. Ng about it.', 'He nodded.']],
  ['We sold tea, rice, etc. and went home. Done.', ['We sold tea, rice, etc. and went home.', 'Done.']],
  ['We sold tea, rice, etc. Then we left.', ['We sold tea, rice, etc.', 'Then we left.']],
  ['See No. 5 for details. It helps.', ['See No. 5 for details.', 'It helps.']],
  ['Not so. No. Never.', ['Not so.', 'No.', 'Never.']],
  ['It began in Dec. 1850 and ended soon. Later came more.', ['It began in Dec. 1850 and ended soon.', 'Later came more.']],
  ['Bring tools, e.g. a saw or a hammer. Be quick.', ['Bring tools, e.g. a saw or a hammer.', 'Be quick.']],
  ['They met at 5 p.m. sharp. Dinner followed.', ['They met at 5 p.m. sharp.', 'Dinner followed.']],
  ['Nobody was braver than I. Then it ended.', ['Nobody was braver than I.', 'Then it ended.']],
  ['It cost 3.5 dollars, not 4.25. We paid.', ['It cost 3.5 dollars, not 4.25.', 'We paid.']],
  ['In 1850. and then later it burned.', ['In 1850. and then later it burned.']],
  // colons, semicolons, dashes
  ['He said: go now; I will follow. Then he ran.', ['He said: go now; I will follow.', 'Then he ran.']],
  ['She stopped\u2014breathless\u2014and looked back. Nothing.', ['She stopped\u2014breathless\u2014and looked back.', 'Nothing.']],
  ['The list was short: tea, rice, salt. That was all.', ['The list was short: tea, rice, salt.', 'That was all.']],
  // closers
  ['(He left early.) The room emptied.', ['(He left early.)', 'The room emptied.']],
  ['She called it \u2018home.\u2019 Then she slept.', ['She called it \u2018home.\u2019', 'Then she slept.']],
  ['Was it "the end"? Maybe.', ['Was it "the end"?', 'Maybe.']],
  // very long sentences are NOT cut by the splitter
  ['The old harbour, which had seen ten thousand ships, and the lighthouse, which had saved a thousand more, and the long grey wall, which had held back the sea for three hundred years, all stood silent in the morning mist, waiting for the fishing fleet that would never come home again.', null],
  // odd input
  ['No end', ['No end']],
  ['... ... !', []],
  ['   ', []],
  ['Hello 12 world', ['Hello 12 world']],
  ['Chapter 12. The storm', ['Chapter 12.', 'The storm']],
];
for (const [text, want] of CASES) {
  test('split: ' + JSON.stringify(text).slice(0, 56), () => {
    const got = sp(text);
    if (want === null) { assert.equal(got.length, 1); assert.ok(got[0].length > 250); assert.equal(got[0], text); } else assert.deepEqual(got, want);
  });
}
test('hard breaks (headings, paragraphs) always split; no-letter bits are skipped', () => {
  const t = 'CHAPTER I The start Once upon a time there was a king.'; const i = t.indexOf('Once');
  assert.deepEqual(sp(t, [i]), ['CHAPTER I The start', 'Once upon a time there was a king.']);
  const t2 = '"Where?" he said'; assert.deepEqual(sp(t2 + 'Then it stopped.', [t2.length]), [t2, 'Then it stopped.']);   // a new paragraph is never glued on
  assert.deepEqual(sp('* * * 12 . Hello there.'), ['Hello there.']);
});
test('offsets point at the original text', () => {
  const t = '  First one.   Second one.  '; const r = splitSentences(t);
  assert.equal(t.slice(r[0].s, r[0].e), 'First one.'); assert.equal(t.slice(r[1].s, r[1].e), 'Second one.');
});
test('a sentence is never cut for length: one range, however long', () => {
  const t = Array.from({ length: 120 }, (_, i) => 'word' + i).join(', ') + '.'; assert.equal(splitSentences(t).length, 1);
  assert.equal(splitSentences('x'.repeat(2000)).length, 1);
});

/* ---- 2. what the voice says ---- */
test('speakable: dashes become commas, footnote numbers and stars go, spaces tidy', () => {
  assert.equal(speakable('He  said\u2014no [12] & left.'), 'He said, no and left.');
  assert.equal(speakable('\u2014 Hello there, he said.'), 'Hello there, he said.');
  assert.equal(speakable('"I will\u2014"'), '"I will"');
  assert.equal(speakable('Wait \u2013 what?'), 'Wait, what?');
  assert.equal(speakable('Well, \u2014 yes.'), 'Well, yes.');
  assert.equal(speakable('A *star* shone.'), 'A star shone.');
});
test('blankRanges keeps offsets', () => {
  const t = 'Hello 12 world'; assert.equal(blankRanges(t, [[6, 8]]), 'Hello    world'); assert.equal(blankRanges(t, []).length, t.length);
});
test('empty and weird input', () => { assert.deepEqual(splitSentences(''), []); assert.deepEqual(splitSentences('   \n  '), []); });

/* ---- 3. the page as events: blocks, inline pieces, line breaks, page numbers, verse ---- */
const T = (data, block = 1, o = {}) => ({ t: 'text', data, spoken: true, block, kind: 'p', ...o });
const BR = (block = 1) => ({ t: 'br', block });
const run = (events) => { const a = assemble(events); const sp = blankRanges(a.text, a.skips); const sents = splitSentences(sp, a.breaks).map((x) => ({ ...x, say: speakable(sp.slice(x.s, x.e)) })); pauseKinds(sents, a.marks, sp); return { a, sents }; };
const says = (events) => run(events).sents.map((x) => x.say);
test('events: inline pieces of one paragraph (italic, drop cap, small caps, split nodes) stay one sentence', () => {
  assert.deepEqual(says([T('It was '), T('the best', 1), T(' of times, it was the worst.'), T(' Then it ended.')]), ['It was the best of times, it was the worst.', 'Then it ended.']);
  assert.deepEqual(says([T('T'), T('he night was long. Another began.')]), ['The night was long.', 'Another began.']);   // drop cap
  assert.deepEqual(says([T('THE '), T('beginning'), T(' of the end was near.')]), ['THE beginning of the end was near.']);
});
test('events: a new paragraph or heading is a hard boundary even without a full stop', () => {
  const r = says([T('CHAPTER ONE', 1, { kind: 'h' }), T('The rain fell.', 2), T('And fell.', 3)]); assert.deepEqual(r, ['CHAPTER ONE', 'The rain fell.', 'And fell.']);
});
test('events: <br> in prose is a space, in verse a phrase boundary', () => {
  assert.deepEqual(says([T('The road went on'), BR(), T('and on until night.')]), ['The road went on and on until night.']);
  const verse = says([T('Roses are red'), BR(), T('Violets are blue'), BR(), T('Sugar is sweet'), BR(), T('And so are you')]);
  assert.deepEqual(verse, ['Roses are red', 'Violets are blue', 'Sugar is sweet', 'And so are you']);
});
test('events: a page number between two halves of a sentence does not break it; between two sentences it does not matter', () => {
  const pg = { spoken: false, kind: 'p' };
  assert.deepEqual(says([T('He walked to the'), T('12', 5, pg), T('river and sat down. Then he slept.', 2)]), ['He walked to the river and sat down.', 'Then he slept.']);
  assert.deepEqual(says([T('He walked to the river.'), T('12', 5, pg), T('Then he slept.', 2)]), ['He walked to the river.', 'Then he slept.']);
  assert.equal(says([T('Heading without stop'), T('12', 5, pg), T('A capital start is never glued on? Maybe.', 2)]).length, 3);
});
test('events: footnote numbers inside a sentence are skipped but the sentence stays whole', () => {
  const { a, sents } = run([T('The king'), T('3', 1, { spoken: false }), T(' ruled for ten years. The queen'), T('[4]', 1, { spoken: false }), T(' ruled for twenty.')]);
  assert.equal(sents.length, 2); assert.equal(a.skips.length, 2);
});
test('events: nodes keep their offsets in the text', () => {
  const ev = [T('One two. '), T('Three', 1), BR(), T('four.')]; const a = assemble(ev);
  for (const nd of a.nodes) assert.equal(a.text.slice(nd.s, nd.e), ev[nd.ei].data);
});

/* ---- 4. pauses after a sentence ---- */
test('pause kinds: sentence, end of paragraph, heading (tag or short block with no full stop), verse line', () => {
  const r = run([T('A TITLE', 1, { kind: 'h' }), T('The first sentence. The second one.', 2), T('Last paragraph here.', 3), T('Part Two', 4), T('Some more text follows.', 5)]);
  assert.deepEqual(r.sents.map((x) => x.after), ['heading', 'sentence', 'para', 'para', 'heading', 'para']);
  const v = run([T('Roses are red'), BR(), T('Violets are blue'), BR(), T('Sugar is sweet'), BR(), T('And so are you')]);
  assert.deepEqual(v.sents.map((x) => x.after), ['line', 'line', 'line', 'para']);
  const li = run([T('Tea', 1, { kind: 'li' }), T('Rice', 2, { kind: 'li' }), T('Salt and pepper to taste.', 3)]); assert.deepEqual(li.sents.map((x) => x.after), ['para', 'para', 'para']);
});

/* ---- 5. cutting for the engine ---- */
const LONG = 'The old harbour, which had seen ten thousand ships, and the lighthouse, which had saved a thousand more, and the long grey wall, which had held back the sea for three hundred years, all stood silent in the morning mist, waiting for the fishing fleet that would never come home again, while the gulls wheeled over the empty quay and the water lapped at the stones as it always had.';
test('speechParts: a sentence that fits stays whole (the common case)', () => {
  assert.deepEqual(speechParts('Short one.'), ['Short one.']);
  const mid = 'A'.repeat(1) + ' ' + 'word '.repeat(50).trim() + '.'; assert.ok(phonemeEstimate(mid) < MAX_PHONEMES); assert.deepEqual(speechParts(mid), [mid]);
});
test('speechParts: only above the engine limit; cut at clause boundaries, balanced, nothing lost, each piece within the limit', () => {
  assert.ok(phonemeEstimate(LONG) > MAX_PHONEMES);
  const parts = speechParts(LONG); assert.ok(parts.length >= 2);
  for (const p of parts) assert.ok(phonemeEstimate(p) <= MAX_PHONEMES, p.length);
  assert.equal(parts.join(' '), LONG);
  assert.ok(/[,;:]$/.test(parts[0]), parts[0].slice(-20));   // a clause boundary, not a plain space
});
test('speechParts: a very long run with no comma still cuts at spaces; no space at all is hard-cut', () => {
  const t = Array.from({ length: 140 }, (_, i) => 'word' + i).join(' ') + '.'; const parts = speechParts(t); assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(phonemeEstimate(p) <= MAX_PHONEMES); assert.equal(parts.join(' '), t);
  const nospace = 'x'.repeat(900); const q = speechParts(nospace); assert.ok(q.length > 2); for (const p of q) assert.ok(phonemeEstimate(p) <= MAX_PHONEMES); assert.equal(q.join(''), nospace);
});
test('speechParts: digits and capital runs count more (they are spelled out)', () => {
  assert.ok(phonemeEstimate('1234567890'.repeat(5)) > phonemeEstimate('abcdefghij'.repeat(5)) * 2);
  assert.ok(phonemeEstimate('NASA NATO') > phonemeEstimate('nasa nato'));
});
test('firstClauseCut: slow engine only; a clause boundary, never a plain space; null when there is none', () => {
  assert.equal(firstClauseCut('Short sentence here.', 90), null);
  const c = firstClauseCut('When the first light of the morning crept over the hills, the farmers slowly woke and the bells began to ring across the valley.', 90);
  assert.ok(c && /,$/.test(c[0]) && c[0].length <= 90 && c.join(' ').startsWith('When the first light'));
  assert.equal(firstClauseCut('word '.repeat(40).trim() + '.', 90), null);
});
test('unfinished: a piece that is not last does not end on ; or :', () => { assert.equal(unfinished('first part;'), 'first part,'); assert.equal(unfinished('first part,'), 'first part,'); assert.equal(unfinished('a: '), 'a,'); });

/* ---- 6. long sentences (170 to 500+ characters): the old 170-character cut was the real cause of the broken flow ---- */
const L = [
  'When the last ferry had gone and the lamps along the quay were lit one by one, the old keeper climbed the narrow stairs of the lighthouse and stood for a while at the window, watching the dark water.',   // ~200
  'She had promised herself that she would not look back, that she would walk down the long hill without a word, and yet at the bend in the road, where the hedges grew thick and the first swallows were already circling, she turned and saw the house small and grey behind her.',   // ~270
  'The market that morning was louder than anyone could remember, with the fish sellers calling out their prices, the children chasing a runaway goat between the stalls, the bakers carrying trays of bread still warm from the ovens, and an old man in the corner who played the same three notes on a battered flute as if nothing else in the world mattered.',   // ~350
  'It was not that the engineers had failed to see the danger, for they had written about it more than once in the margins of their reports, nor that the council had refused to listen, since several of its members had walked the length of the old wall themselves and come back pale, but rather that every person who might have spoken plainly had found a good reason to wait until the spring, and then until the summer, and then until it was too late for anything but regret.',   // ~470
];
for (const [k, t] of L.entries()) {
  test(`long sentence ${k + 1} (${t.length} chars): one sentence, one highlight range`, () => {
    assert.ok(t.length >= 170); const r = sp(t + ' Then silence.'); assert.equal(r.length, 2); assert.equal(r[0], t);
  });
}
test('long sentences 170 to ~300 characters go to the voice whole (one clip); longer ones are cut only at clauses, each piece inside the engine limit', () => {
  for (const t of L.slice(0, 2)) assert.deepEqual(speechParts(t), [t], t.length + ' chars');
  for (const t of L.slice(2)) { const p = speechParts(t); assert.ok(p.length >= 2); assert.equal(p.join(' '), t); for (const x of p) { assert.ok(phonemeEstimate(x) <= MAX_PHONEMES); } assert.ok(p.slice(0, -1).every((x) => /[,;:]$/.test(x))); }
});
test('a sentence far beyond the engine limit (800+ characters) is cut into balanced clause pieces, nothing lost', () => {
  const huge = L[3].replace(/\.$/, '') + ', and ' + L[2].charAt(0).toLowerCase() + L[2].slice(1).replace(/\.$/, '') + ', and ' + L[1].charAt(0).toLowerCase() + L[1].slice(1); assert.ok(huge.length > 1000);
  assert.equal(sp(huge).length, 1); const p = speechParts(huge); assert.ok(p.length >= 3);
  for (const x of p) assert.ok(phonemeEstimate(x) <= MAX_PHONEMES && x.length > 60); assert.equal(p.join(' '), huge);
});
test('firstClauseCut: if the first comma is past the limit, still cut at it (shortest first piece), never in a word', () => {
  const t = 'The old keeper climbed the narrow stairs of the lighthouse as he had done every evening for forty years, and stood at the window watching the dark water and thinking of every ship that had passed him by.';
  const c = firstClauseCut(t, 60); assert.ok(c && /years,$/.test(c[0]) && c.join(' ') === t);
});
