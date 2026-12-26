// Narrator read-ahead logic (v1.7.1). Pure functions, tested in node (test/narrator-queue.test.mjs). No DOM, no audio, no network.
import { wordTokens } from './narrator-text.js';
import { speechParts, firstClauseCut, unfinished, MAX_PHONEMES } from './narrator-split.js';

/* ---- small stable hash (cyrb53) for cache keys ---- */
export function hash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
/** Cache key: book + voice + sentence text. Speed is NOT part of it (clips are made at 1.0 and stretched when played). */
export const cacheKey = (bookId, voice, text) => `${bookId}|${voice}|${hash(text)}`;

/* ---- LRU index (sizes only; the audio itself lives in IndexedDB) ---- */
export class LruIndex {
  constructor(capBytes) { this.cap = capBytes; this.map = new Map(); this.total = 0; this.tick = 0; }
  has(k) { return this.map.has(k); }
  touch(k) { const e = this.map.get(k); if (e) e.t = ++this.tick; }
  /** adds (or refreshes) an entry; returns the keys that had to go to stay under the cap (least recently used first; the new one is never evicted) */
  add(k, bytes) {
    const old = this.map.get(k); if (old) this.total -= old.bytes;
    this.map.set(k, { bytes, t: ++this.tick }); this.total += bytes;
    const gone = [];
    if (this.total > this.cap) {
      const order = [...this.map.entries()].filter(([x]) => x !== k).sort((a, b) => a[1].t - b[1].t);
      for (const [x, e] of order) { if (this.total <= this.cap) break; this.map.delete(x); this.total -= e.bytes; gone.push(x); }
    }
    return gone;
  }
  delete(k) { const e = this.map.get(k); if (e) { this.total -= e.bytes; this.map.delete(k); } }
  clear() { this.map.clear(); this.total = 0; }
  get size() { return this.map.size; }
  dump() { return [...this.map.entries()].map(([k, e]) => [k, e.bytes, e.t]); }
  load(rows) { this.clear(); for (const [k, bytes, t] of rows) { this.map.set(k, { bytes, t }); this.total += bytes; this.tick = Math.max(this.tick, t); } }
}

/* ---- what the voice is given: whole sentences ---- */
/** Pauses between clips, in seconds at reading speed 1 (they shrink and grow with the speed). Each clip is trimmed of its own silence first, so these are the only pauses. */
export const PAUSE = { piece: 0.07, line: 0.3, sentence: 0.6, para: 0.95, heading: 1.2 };   // the voice's own comma pause is 0.35 to 0.5 s, so a sentence end must be clearly longer
export const pauseSec = (kind, speed = 1) => (PAUSE[kind] ?? PAUSE.sentence) / Math.min(3, Math.max(0.5, speed || 1));
/** How long the first sentence of a Play may be before it is cut (characters). The aim is a first sound within ~3 s: the engine makes `rtf` seconds of speech per second, speech runs ~14.5 characters a second.
 * So a fast engine (rtf 7 or more: 300 characters in 3 s) never cuts; a slower one cuts only a first sentence that would take longer than that (never below 60 characters); speed not measured yet: 220. */
export const FIRST_SECONDS = 3, CHARS_PER_SEC = 14.5;
export function firstLimit(rtf) { if (rtf == null) return 220; const n = Math.round(FIRST_SECONDS * rtf * CHARS_PER_SEC); return n >= 300 ? Infinity : Math.max(60, n); }
/** The engine pieces of one sentence: [text...]. Whole unless it is longer than the engine takes, or (slow engine) it is the first one of a Play. */
export function enginePieces(say, { maxPh = MAX_PHONEMES, first = false, firstMax = Infinity } = {}) {
  let parts = [say];
  if (first) { const c = firstClauseCut(say, firstMax); if (c) parts = c; }
  parts = parts.flatMap((t) => speechParts(t, maxPh));
  return parts.map((t, i) => (i < parts.length - 1 ? unfinished(t) : t));
}
/**
 * Flat list of clips to synthesize/play from sentence `start`. One clip per sentence; more only for a sentence the engine cannot take whole (or the first one on a slow engine).
 * clip = { i: sentence, p: piece, text, last, base: spoken words before it in the sentence, cb: characters before it, tot: characters of the sentence, gap: kind of pause after it }
 */
export function buildClips(sents, start, opts = {}) {
  const out = [];
  for (let i = Math.max(0, start); i < sents.length; i++) {
    const x = sents[i], parts = enginePieces(x.say, { maxPh: opts.maxPh, first: i === start && opts.firstMax != null && opts.firstMax !== Infinity, firstMax: opts.firstMax });
    let base = 0, cb = 0; parts.forEach((text, p) => { const last = p === parts.length - 1; out.push({ i, p, text, last, base, cb, tot: x.say.length, gap: last ? x.after || 'sentence' : 'piece' }); base += wordTokens(text).length; cb += text.length + 1; });
  }
  return out;
}

/* ---- speed of the voice engine (real-time factor = seconds of audio made per second of work) ---- */
export class RtfMeter {
  constructor(n = 6) { this.n = n; this.rows = []; }
  add(audioSec, ms) { if (audioSec > 0 && ms > 0) { this.rows.push([audioSec, ms]); if (this.rows.length > this.n) this.rows.shift(); } }
  get rtf() { if (!this.rows.length) return null; let a = 0, m = 0; for (const [x, y] of this.rows) { a += x; m += y; } return a / (m / 1000); }
}
export function rtfLabel(rtf, device) {
  if (rtf == null) return '';
  const r = rtf >= 10 ? rtf.toFixed(0) : rtf.toFixed(1);
  const via = device === 'webgpu' ? 'graphics chip' : device === 'wasm' ? 'processor' : '';
  return rtf >= 1 ? `Voice engine: ${r}\u00D7 faster than reading${via ? ' (' + via + ')' : ''}` : `${r}\u00D7 of reading speed (too slow: try a lighter voice or System voices)${via ? ' (' + via + ')' : ''}`;
}

/* ---- read-ahead scheduling ---- */
export const TARGET_SEC = 60, CAP_BYTES = 50 * 1048576, MAX_WAIT_MS = 20000, STAY_AHEAD_SEC = 60, MAX_NEED_SEC = 30;
/** What the producer does next: 'done' (nothing left), 'wait' (enough is ready or memory is full), 'synth' (make the next clip). */
export function planNext({ nextIdx, total, bufferedSec, bufferedBytes = 0, targetSec = TARGET_SEC, capBytes = CAP_BYTES }) {
  if (nextIdx >= total) return 'done';
  if (bufferedSec >= targetSec || bufferedBytes >= capBytes) return 'wait';
  return 'synth';
}
/** When playback may start. Fast engine: as soon as the first clip is ready. Slow engine (rtf < 1): wait for a head start so the playhead does not catch up. */
export function startDecision({ rtf, bufferedSec, waitedMs = 0, forced = false, haveFirst = true, nextSynthSec = 0, stayAhead = STAY_AHEAD_SEC, maxNeed = MAX_NEED_SEC, maxWaitMs = MAX_WAIT_MS }) {
  if (!haveFirst) return { start: false, need: 0, why: 'first' };
  if (forced) return { start: true, need: 0, why: 'forced' };
  if (rtf == null) return { start: true, need: 0, why: 'fast' };
  if (rtf >= 1) { const lead = Math.min(2.5, nextSynthSec / rtf); return bufferedSec >= lead ? { start: true, need: lead, why: 'fast' } : { start: false, need: lead, why: 'next' }; }   // fast engine: just enough audio to cover making the next clip
  const need = Math.min(maxNeed, stayAhead * (1 - rtf));   // buffer B so that B + t*rtf - t >= 0 for t up to stayAhead
  if (bufferedSec >= need) return { start: true, need, why: 'buffered' };
  if (waitedMs >= maxWaitMs) return { start: true, need, why: 'timeout' };
  if (((need - bufferedSec) / rtf) * 1000 > maxWaitMs - waitedMs) return { start: true, need, why: 'too-slow' };   // the head start cannot be made in a sensible time: waiting only delays the pauses
  return { start: false, need, why: 'slow' };
}
/** Back-to-back start time for the next clip: right after the previous one, or just after now when the buffer ran dry. */
export const nextStart = (now, prevEnd, lead = 0.05) => Math.max(now + lead, prevEnd || 0);

/* ---- change speed without changing pitch (WSOLA time stretch). rate > 1 = faster. Clips are cached at 1.0. ---- */
export function timeStretch(x, sr, rate) {
  if (!x.length || Math.abs(rate - 1) < 0.01) return x;
  const win = Math.max(64, Math.round(sr * 0.032)) & ~1, hs = win >> 1, ha = Math.round(hs * rate), seek = Math.round(sr * 0.008), step = 3;
  const w = new Float32Array(win); for (let i = 0; i < win; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win);
  const outLen = Math.ceil(x.length / rate) + win, y = new Float32Array(outLen), norm = new Float32Array(outLen);
  let prevPos = 0, pos = 0, o = 0;
  while (o + win <= outLen) {
    let best = pos;
    if (o > 0) {   // pick the offset whose start best continues the previous window's natural continuation
      const target = prevPos + hs; let bestC = -Infinity;
      for (let d = -seek; d <= seek; d += 1) {
        const p = pos + d; if (p < 0 || p + win > x.length) continue;
        let c = 0; for (let k = 0; k < hs; k += step) c += x[p + k] * x[target + k];
        if (c > bestC) { bestC = c; best = p; }
      }
    }
    if (best + win > x.length) { if (best >= x.length) break; }
    for (let i = 0; i < win; i++) { const v = best + i < x.length ? x[best + i] : 0; y[o + i] += v * w[i]; norm[o + i] += w[i]; }
    prevPos = best; pos += ha; o += hs;
    if (pos >= x.length) break;
  }
  const n = Math.min(outLen, Math.round(x.length / rate)); const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = norm[i] > 1e-3 ? y[i] / norm[i] : 0;
  return out;
}

/* ---- resume point (last sentence read, per book) ---- */
export const QUOTE_LEN = 48;
export const quoteOf = (say) => say.slice(0, QUOTE_LEN);
export const resumeRecord = (bookId, c, sent) => ({ bookId, c, s: sent.s, q: quoteOf(sent.say), t: Date.now() });
/** Finds the saved sentence in this chapter's sentence list. By offset first; if the text there changed (other layout/edition) by its first words. -1 when not found. */
export function findResume(sents, rec, c) {
  if (!rec || rec.c !== c || !sents.length) return -1;
  const at = sents.findIndex((x) => x.s === rec.s); if (at >= 0 && sents[at].say.startsWith(rec.q.slice(0, 24))) return at;
  const byText = sents.findIndex((x) => x.say.startsWith(rec.q)); if (byText >= 0) return byText;
  // saved by an older version that cut long sentences into pieces: the saved piece now sits inside a whole sentence
  const key = rec.q.slice(0, 24); let best = -1, bd = Infinity;
  sents.forEach((x, i) => { if (key.length >= 12 && x.say.includes(key)) { const d = Math.abs(x.s - rec.s); if (d < bd) { bd = d; best = i; } } });
  return best;
}
/** The bar text: "Resume from: “Once when I was six years…”" */
export function resumeLabel(rec) { const q = rec.q.trim(); return `Resume from: \u201C${q.length >= QUOTE_LEN ? q.replace(/\s+\S*$/, '') : q}\u2026\u201D`; }
/**
 * Where Play starts. Priority: 1) the reader chose a spot (selection, margin play button, Alt+click), 2) the saved resume sentence, if it is on the page being viewed,
 * 3) the top of the visible page. `explicit` and the others are sentence indexes or -1.
 */
export function pickStart({ explicit = -1, resumeIdx = -1, resumeOnPage = false, pageTopIdx = 0 }) {
  if (explicit >= 0) return { idx: explicit, why: 'chosen' };
  if (resumeIdx >= 0 && resumeOnPage) return { idx: resumeIdx, why: 'resume' };
  return { idx: Math.max(0, pageTopIdx), why: 'page' };
}
