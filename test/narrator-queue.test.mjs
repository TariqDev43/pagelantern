import test from 'node:test'; import assert from 'node:assert/strict';
import { hash, cacheKey, LruIndex, firstChunk, buildClips, RtfMeter, rtfLabel, planNext, startDecision, nextStart, timeStretch, findResume, resumeLabel, resumeRecord, pickStart, FIRST_MAX } from '../js/narrator-queue.js';

test('cache key: stable, differs by book, voice and text; has no speed', () => {
  assert.equal(cacheKey('b1', 'af_heart', 'Hello there.'), cacheKey('b1', 'af_heart', 'Hello there.'));
  const ks = new Set([cacheKey('b1', 'af_heart', 'Hello there.'), cacheKey('b2', 'af_heart', 'Hello there.'), cacheKey('b1', 'am_adam', 'Hello there.'), cacheKey('b1', 'af_heart', 'Hello there!')]);
  assert.equal(ks.size, 4); assert.equal(cacheKey.length, 3); assert.notEqual(hash('a'), hash('b'));
});
test('LRU evicts least recently used, never the new entry, keeps total right', () => {
  const l = new LruIndex(100); assert.deepEqual(l.add('a', 40), []); l.add('b', 40); l.touch('a');
  assert.deepEqual(l.add('c', 40), ['b']); assert.equal(l.total, 80); assert.ok(l.has('a') && l.has('c') && !l.has('b'));
  assert.deepEqual(l.add('big', 150), ['a', 'c']); assert.ok(l.has('big')); assert.equal(l.total, 150);
  l.add('big', 10); assert.equal(l.total, 10); l.delete('big'); assert.equal(l.total, 0);
  const m = new LruIndex(100); m.add('x', 30); m.add('y', 30); const n = new LruIndex(100); n.load(m.dump()); assert.equal(n.total, 60); n.touch('x'); assert.deepEqual(n.add('z', 50), ['y']);
});
test('first chunk: short text untouched, long text cut at a comma within 60 chars', () => {
  assert.deepEqual(firstChunk('A short one.'), ['A short one.']);
  const t = 'When I was six years old I saw a magnificent picture, in a book about the primeval forest.';
  const [a, b] = firstChunk(t); assert.ok(a.length <= FIRST_MAX); assert.ok(a.endsWith(',')); assert.equal(a + ' ' + b, t);
  const nocomma = 'This sentence has no commas at all but it is certainly rather long indeed yes.'; const r = firstChunk(nocomma); assert.equal(r.length, 2); assert.ok(r[0].length <= FIRST_MAX); assert.equal(r.join(' '), nocomma);
  assert.deepEqual(firstChunk('x'.repeat(100)), ['x'.repeat(100)]);   // no space: leave it
  assert.deepEqual(firstChunk('Thirty characters of text, ok.'.repeat(1) + ' tiny'), ['Thirty characters of text, ok. tiny']);
});
test('buildClips: only the first sentence is split; indexes and last flags are right', () => {
  const s = [{ say: 'When I was six years old I saw a magnificent picture, in a book about the primeval forest.' }, { say: 'Second.' }, { say: 'Third.' }];
  const c = buildClips(s, 0); assert.equal(c.length, 4); assert.deepEqual(c.map((x) => [x.i, x.p, x.last]), [[0, 0, false], [0, 1, true], [1, 0, true], [2, 0, true]]);
  assert.equal(buildClips(s, 1).length, 2); assert.equal(buildClips(s, 0, false).length, 3); assert.equal(buildClips(s, 9).length, 0);
});
test('RTF meter and label', () => {
  const m = new RtfMeter(); assert.equal(m.rtf, null); m.add(2, 1000); m.add(4, 2000); assert.equal(m.rtf, 2);
  for (let i = 0; i < 6; i++) m.add(1, 5000); assert.ok(Math.abs(m.rtf - 0.2) < 1e-9); m.add(0, 100); m.add(1, 0); assert.ok(Math.abs(m.rtf - 0.2) < 1e-9);
  assert.match(rtfLabel(1.6, 'wasm'), /1\.6\u00D7 faster than reading/); assert.match(rtfLabel(0.4, 'wasm'), /0\.4\u00D7.*too slow/); assert.equal(rtfLabel(null), '');
  assert.match(rtfLabel(3, 'webgpu'), /graphics chip/);
});
test('planNext: done, wait on target or memory, else synth', () => {
  assert.equal(planNext({ nextIdx: 5, total: 5, bufferedSec: 0 }), 'done');
  assert.equal(planNext({ nextIdx: 1, total: 5, bufferedSec: 61 }), 'wait');
  assert.equal(planNext({ nextIdx: 1, total: 5, bufferedSec: 10, bufferedBytes: 51 * 1048576 }), 'wait');
  assert.equal(planNext({ nextIdx: 1, total: 5, bufferedSec: 10, bufferedBytes: 1000 }), 'synth');
});
test('start decision: fast engine starts at once, slow engine waits for a head start, then times out or is forced', () => {
  assert.equal(startDecision({ rtf: 3, bufferedSec: 1 }).start, true); assert.equal(startDecision({ rtf: null, bufferedSec: 1 }).start, true);
  assert.equal(startDecision({ rtf: 3, bufferedSec: 0, haveFirst: false }).start, false);
  assert.equal(startDecision({ rtf: 3, bufferedSec: 0.5, nextSynthSec: 9 }).why, 'next'); assert.equal(startDecision({ rtf: 3, bufferedSec: 3, nextSynthSec: 9 }).start, true); assert.equal(startDecision({ rtf: 3, bufferedSec: 0.5, nextSynthSec: 0 }).start, true);
  const d = startDecision({ rtf: 0.9, bufferedSec: 1 }); assert.equal(d.start, false); assert.ok(Math.abs(d.need - 6) < 1e-9); assert.equal(d.why, 'slow');
  assert.equal(startDecision({ rtf: 0.15, bufferedSec: 2 }).why, 'too-slow'); assert.equal(startDecision({ rtf: 0.5, bufferedSec: 5 }).why, 'too-slow');
  assert.ok(Math.abs(startDecision({ rtf: 0.9, bufferedSec: 5 }).need - 6) < 1e-9); assert.equal(startDecision({ rtf: 0.9, bufferedSec: 6.1 }).start, true);
  assert.equal(startDecision({ rtf: 0.9, bufferedSec: 1, waitedMs: 21000 }).why, 'timeout'); assert.equal(startDecision({ rtf: 0.1, bufferedSec: 1, forced: true }).why, 'forced');
});
test('gapless scheduling: next clip starts exactly at the previous end, or just after now when it ran dry', () => {
  assert.equal(nextStart(10, 12.5), 12.5); assert.equal(nextStart(10, 9), 10.05); assert.equal(nextStart(0, 0), 0.05);
});
test('time stretch: length follows the rate, pitch (zero-crossing count) stays', () => {
  const sr = 24000, x = new Float32Array(sr * 2); for (let i = 0; i < x.length; i++) x[i] = Math.sin(2 * Math.PI * 200 * i / sr);
  assert.equal(timeStretch(x, sr, 1), x);
  const zc = (a) => { let n = 0; for (let i = 1; i < a.length; i++) if ((a[i - 1] < 0) !== (a[i] < 0)) n++; return n / (a.length / sr); };
  for (const r of [1.25, 1.5, 2, 0.8]) {
    const y = timeStretch(x, sr, r); assert.ok(Math.abs(y.length / (x.length / r) - 1) < 0.02, `len ${r}`);
    assert.ok(Math.abs(zc(y.subarray(2000, y.length - 2000)) / zc(x) - 1) < 0.06, `pitch ${r}`);
    let peak = 0; for (const v of y) peak = Math.max(peak, Math.abs(v)); assert.ok(peak > 0.7 && peak < 1.3, `level ${r} ${peak}`);
  }
  assert.equal(timeStretch(new Float32Array(0), sr, 1.5).length, 0);
});
const S = [{ s: 0, say: 'Chapter One' }, { s: 20, say: 'Once when I was six years old I saw a picture.' }, { s: 80, say: 'It was a book.' }];
test('resume: found by offset, by words when the offset moved, -1 for other chapter / unknown', () => {
  const rec = resumeRecord('b', 3, S[1]); assert.equal(rec.q, S[1].say.slice(0, 48)); assert.equal(findResume(S, rec, 3), 1);
  assert.equal(findResume(S, rec, 4), -1); assert.equal(findResume(S, null, 3), -1); assert.equal(findResume([], rec, 3), -1);
  const moved = S.map((x) => ({ ...x, s: x.s + 7 })); assert.equal(findResume(moved, rec, 3), 1);
  assert.equal(findResume([{ s: 20, say: 'Completely different text now.' }], rec, 3), -1);
  assert.equal(findResume([{ s: 5, say: 'Other.' }], { ...rec, s: 99 }, 3), -1);
});
test('resume label shortens to whole words', () => {
  assert.equal(resumeLabel({ q: 'It was a book.' }), 'Resume from: \u201CIt was a book.\u2026\u201D');
  const l = resumeLabel(resumeRecord('b', 0, { s: 0, say: 'Once when I was six years old I saw a magnificent picture in a book' })); assert.ok(l.length < 70 && !/\s\u2026/.test(l), l);
});
test('pick start: chosen > resume (only on this page) > top of the page', () => {
  assert.deepEqual(pickStart({ explicit: 5, resumeIdx: 2, resumeOnPage: true, pageTopIdx: 1 }), { idx: 5, why: 'chosen' });
  assert.deepEqual(pickStart({ resumeIdx: 2, resumeOnPage: true, pageTopIdx: 1 }), { idx: 2, why: 'resume' });
  assert.deepEqual(pickStart({ resumeIdx: 2, resumeOnPage: false, pageTopIdx: 7 }), { idx: 7, why: 'page' });
  assert.deepEqual(pickStart({ resumeIdx: -1, resumeOnPage: true, pageTopIdx: 0 }), { idx: 0, why: 'page' });
  assert.deepEqual(pickStart({ explicit: 0, resumeIdx: 4, resumeOnPage: true, pageTopIdx: 3 }), { idx: 0, why: 'chosen' });
});
