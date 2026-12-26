// Narrator text rules and word timing (v1.7.1). Pure functions, tested in node (test/narrator-text.test.mjs).

/* ---- what gets read: footnote markers and page numbers are skipped; footnote paragraphs are read (unless "Read footnotes" is off) ---- */
const MARKER_TEXT = /^\s*[\[(]?(\d{1,3}|[*\u2020\u2021\u00A7])[\])]?\s*$/;
const NOTEREF_CLASS = /(^|\s)(noteref|footnote-ref|fnref|footnote-link)(\s|$)/;
const FN_CLASS = /(^|\s)(footnote|footnotes|endnote|endnotes|fn|fnote)(\s|$)/;
const PAGE_CLASS = /(^|\s)(pagenum|pageno|page-num|page-number|pagebreak|running-head|runninghead|folio)(\s|$)/;
const CHAR_BEFORE_PAGENUM = /^\s*\d{1,4}\s*$/;
/**
 * d = { tag, cls, epubType, role, href, text }  (lower-case tag; text = the element's text, only needed for a / sup)
 * returns 'marker' (never spoken), 'pagenum' (never spoken), 'footnote' (a whole footnote/endnote block: spoken only if the toggle is on) or null.
 */
export function classifyNode(d) {
  const cls = d.cls || '', et = d.epubType || '', role = d.role || '', tag = d.tag || '', href = d.href || '';
  if (/\b(noteref)\b/.test(et) || role === 'doc-noteref' || NOTEREF_CLASS.test(cls) || (tag === 'a' && /^#(fn|note|footnote|endnote)/i.test(href))) return 'marker';
  if (/\bpagebreak\b/.test(et) || role === 'doc-pagebreak' || PAGE_CLASS.test(cls)) return 'pagenum';
  if (/\b(footnote|endnote|footnotes|endnotes)\b/.test(et) || /^doc-(footnote|endnote)$/.test(role) || FN_CLASS.test(cls)) return 'footnote';
  if (tag === 'sup') return 'marker';
  if ((tag === 'a') && MARKER_TEXT.test(d.text || '')) return 'marker';   // a bare "[1]" link: a note number, the same in the text and at the start of its footnote
  return null;
}
/** Given the kinds of an element's ancestors (nearest first), is its text spoken? */
export function isSpoken(kinds, readFootnotes) {
  for (const k of kinds) { if (k === 'marker' || k === 'pagenum') return false; if (k === 'footnote' && !readFootnotes) return false; }
  return true;
}

/* ---- words ---- */
export const WORD_RE = /[A-Za-z\u00C0-\u024F0-9]+(?:['\u2019][A-Za-z\u00C0-\u024F]+)*/g;
/** word tokens with their offsets: [{w, s, e}] */
export function wordTokens(text) { const out = []; WORD_RE.lastIndex = 0; let m; while ((m = WORD_RE.exec(text))) out.push({ w: m[0].toLowerCase().replace(/\u2019/g, "'"), s: m.index, e: m.index + m[0].length }); return out; }
/**
 * Maps the words of the spoken text onto the words of the page text (they differ a little: "&" becomes "and", "[12]" is dropped, a dash becomes a comma).
 * Returns an array the length of sayTokens: the matching page token, or null.
 */
export function alignWords(pageTokens, sayTokens) {
  const out = []; let j = 0;
  for (const t of sayTokens) {
    let hit = -1; for (let k = j; k < Math.min(pageTokens.length, j + 4); k++) if (pageTokens[k].w === t.w) { hit = k; break; }
    if (hit >= 0) { out.push(pageTokens[hit]); j = hit + 1; } else out.push(null);
  }
  return out;
}

/* ---- when each word is spoken (the Kokoro ONNX model exposes only the waveform, no per-token durations, so this is an estimate) ---- */
const vowelGroups = (w) => Math.max(1, (w.toLowerCase().replace(/e$/, '').match(/[aeiouy\u00E0-\u00FF]+/g) || []).length);
function weight(tok, after) {
  const digits = /\d/.test(tok.w) ? tok.w.length * 2.6 : 0;
  const w = digits || tok.w.length * 1 + vowelGroups(tok.w) * 2;
  const pause = /[.!?\u2026]/.test(after) ? 6 : /[;:]/.test(after) ? 4 : /[,\u2014\u2013)]/.test(after) ? 3 : 0;
  return { w, pause };
}
/** lead/trail silence of a clip, in seconds (samples above 1.5% of the peak) */
export function silenceBounds(x, sr) {
  let peak = 0; for (let i = 0; i < x.length; i += 8) peak = Math.max(peak, Math.abs(x[i])); const th = peak * 0.015; let a = 0, b = x.length;
  while (a < x.length && Math.abs(x[a]) < th) a++; while (b > a && Math.abs(x[b - 1]) < th) b--; return { lead: a / sr, trail: (x.length - b) / sr };
}
/**
 * The clip without its own leading and trailing silence (so the pauses between sentences are the ones the player chooses): keeps `padLead`/`padTrail` seconds
 * of the silence and fades the cut ends over 6 ms (no clicks). Returns a copy (or the clip itself when there is nothing to cut or it is silent).
 */
export function trimSilence(x, sr, padLead = 0.012, padTrail = 0.03) {
  const b = silenceBounds(x, sr); if (b.lead + b.trail >= x.length / sr - 0.02) return x;
  const a = Math.max(0, Math.round((b.lead - padLead) * sr)), e = Math.min(x.length, x.length - Math.round(Math.max(0, b.trail - padTrail) * sr));
  if (a === 0 && e === x.length) return x;
  const y = x.slice(a, e), f = Math.min(Math.round(sr * 0.006), y.length >> 1);
  for (let i = 0; i < f; i++) { const g = i / f; if (a > 0) y[i] *= g; if (e < x.length) y[y.length - 1 - i] *= g; }
  return y;
}
/**
 * A comma pause the engine made too long (over `over` seconds of near-silence inside the clip) is shortened to `to` seconds; the speech itself is not touched.
 * The cut is in the middle of the silence (a few ms of near-silence on both sides, so no click). Returns the clip itself when nothing is that long.
 */
export function shortenPauses(x, sr, over = 0.4, to = 0.3) {
  let peak = 0; for (let i = 0; i < x.length; i += 8) peak = Math.max(peak, Math.abs(x[i])); const th = peak * 0.02; if (!th) return x;
  const win = Math.max(1, Math.round(sr * 0.01)), runs = []; let from = -1;
  for (let i = 0; i + win <= x.length; i += win) {
    let q = 0; for (let k = i; k < i + win; k++) { const a = Math.abs(x[k]); if (a > q) q = a; }
    if (q < th) { if (from < 0) from = i; } else if (from >= 0) { runs.push([from, i]); from = -1; }
  }
  const cuts = runs.filter(([a, b]) => (b - a) / sr > over); if (!cuts.length) return x;
  const cut = cuts.map(([a, b]) => { const drop = (b - a) - Math.round(to * sr), at = a + ((b - a - drop) >> 1); return [at, at + drop]; });
  let n = x.length; for (const [a, b] of cut) n -= b - a; const y = new Float32Array(n); let o = 0, p = 0;
  for (const [a, b] of cut) { y.set(x.subarray(p, a), o); o += a - p; p = b; } y.set(x.subarray(p), o);
  return y;
}
/**
 * text: what is spoken; dur: seconds of audio (at speed 1.0); lead/trail: silence at the ends. Returns [{t0, t1, tok}] in seconds, in order,
 * words share the speech time in proportion to length and syllables, with a share left for the pause after a comma or full stop.
 */
export function wordTimings(text, dur, lead = 0, trail = 0) {
  const toks = wordTokens(text); if (!toks.length) return [];
  const span = Math.max(0.05, dur - lead - trail), ws = toks.map((t, i) => weight(t, text.slice(t.e, i + 1 < toks.length ? toks[i + 1].s : text.length)));
  const last = ws.length - 1; ws[last].pause = 0;   // nothing audible after the last word
  const total = ws.reduce((a, x) => a + x.w + x.pause, 0); let at = lead; const out = [];
  ws.forEach((x, i) => { const w = (x.w / total) * span, p = (x.pause / total) * span; out.push({ t0: at, t1: at + w, tok: toks[i] }); at += w + p; });
  return out;
}
/** which word is being spoken at fraction f (0..1) of the clip: index into the timings, or -1 (before the first word / in a pause it keeps the last word) */
export function wordAt(timings, dur, f) {
  if (!timings.length) return -1; const t = f * dur; if (t < timings[0].t0) return -1;
  let lo = 0, hi = timings.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (timings[m].t0 <= t) lo = m; else hi = m - 1; } return lo;
}
