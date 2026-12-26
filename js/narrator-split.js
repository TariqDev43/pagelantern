// Sentence splitter for the narrator (v1.8.3). Pure functions (tested in node). Works on offsets so the page can highlight what is being read.
// One sentence = one highlight = one spoken phrase. A sentence is cut for the voice engine only when it is longer than the engine can take in one go (see speechParts).

/* Titles: the next word is a name, never the start of a sentence. */
const TITLES = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'mt', 'vs', 'capt', 'lt', 'sgt', 'rev', 'hon', 'gov', 'sen', 'rep', 'gen', 'col', 'maj', 'adm', 'cmdr', 'mme', 'mlle', 'messrs', 'cf']);
/* Abbreviations that can also end a sentence: no break when a number or a lower-case word follows, a break when a capital follows ("in Dec. The"). */
const ABBR = new Set(['etc', 'inc', 'ltd', 'co', 'corp', 'dept', 'est', 'jr', 'sr', 'bros', 'esq', 'vol', 'fig', 'pp', 'ch', 'ca', 'approx', 'viz', 'no', 'nos', 'op', 'ed', 'eds', 'al', 'ave', 'blvd', 'oz', 'lb', 'ft', 'sq', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'eg', 'ie']);
const LETTER = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/;
const CLOSERS = '"\'\u201D\u2019)]\u00BB';
const QUOTES = '"\u201D\u00BB\u2019\'';
const SAID = 'said|asked|replied|cried|shouted|whispered|answered|thought|added|called|murmured|exclaimed|continued|demanded|observed|remarked|returned|rejoined|inquired|enquired|retorted|muttered|sighed|laughed|growled|declared|suggested|urged|begged|explained|wondered|panted|snapped|roared|yelled|screamed|breathed|stammered|cried|says|asks|replies';
const TAG = new RegExp('^(?:(?:mr|mrs|ms|miss|dr|sir|lady|lord|madam)\\.?\\s+)?(?:[A-Z][\\w\\u2019\']*|he|she|i|they|we|it|you)(?:\\s+[A-Z][\\w\\u2019\']*)?\\s+(?:' + SAID + ')\\b', 'i');   // `"Go!" Tom said.` / `"Go!" she cried.`
const TERM = new Set(['.', '!', '?', '\u2026']);

/** text: the chapter text. breaks: offsets where a block (paragraph, heading) starts: always a boundary. Returns [{s, e}] trimmed, only ranges that contain a letter. Never cuts a sentence for length. */
export function splitSentences(text, breaks = []) {
  const out = [], hard = new Set(breaks);
  let start = 0; const n = text.length;
  const push = (a, b) => {
    while (a < b && /\s/.test(text[a])) a++; while (b > a && /\s/.test(text[b - 1])) b--;
    if (a >= b || !LETTER.test(text.slice(a, b))) return;
    out.push({ s: a, e: b });
  };
  for (let i = 0; i < n; i++) {
    if (i > start && hard.has(i)) { push(start, i); start = i; }
    const ch = text[i];
    if (TERM.has(ch)) {
      let j = i; while (j + 1 < n && '.!?\u2026'.includes(text[j + 1])) j++;
      let k = j; while (k + 1 < n && CLOSERS.includes(text[k + 1])) k++;
      const atEnd = k + 1 >= n, ws = !atEnd && /\s/.test(text[k + 1]);
      if (atEnd || ws || hard.has(k + 1)) {
        let ok = true; const brk = hard.has(k + 1);
        let nx = k + 1; while (nx < n && /\s/.test(text[nx])) nx++;
        const nextCh = nx < n ? text[nx] : '', nextLower = /[a-z\u00DF-\u00FF]/.test(nextCh), nextDigit = /\d/.test(nextCh);
        const closedQuote = k > j && [...text.slice(j + 1, k + 1)].some((c) => QUOTES.includes(c));
        if (!brk && !atEnd) {
          if (ch === '.' && j === i) {
            let w = i - 1; while (w >= start && /[A-Za-z]/.test(text[w])) w--;
            const word = text.slice(w + 1, i).toLowerCase(), before = text.slice(Math.max(start, i - 5), i);
            if (word && TITLES.has(word)) ok = false;                                          // "Mr. Smith"
            else if (word && ABBR.has(word) && (nextLower || nextDigit)) ok = false;            // "etc. and", "No. 5", "Dec. 25"
            else if (/(^|[^A-Za-z])(e\.g|i\.e|a\.m|p\.m|u\.s|u\.k)$/i.test(before) && (nextLower || nextDigit)) ok = false;
            else if (word.length === 1 && /[A-Z]/.test(text[w + 1] || '') && /[A-Z]/.test(nextCh)) {   // "J. R. Tolkien" (but a lone "I." ends a sentence: "than I. Then")
              ok = text[w + 1] !== 'I' || /[A-Z]\.\s*$/.test(text.slice(Math.max(start, w - 3), w + 1)) ? false : true;
            }
            else if (/\d/.test(text[i - 1] || '') && nextLower) ok = false;                     // "in 1850. and"
            else if (nextLower && word.length <= 2) ok = false;                                  // "e.g. this"
            else if (closedQuote && nextLower) ok = false;                                       // `"I know." he said`
          } else if (ch === '.') {                                                               // "..." in the middle of a sentence
            if (nextLower) ok = false;
          } else {                                                                               // ? ! … : a dialogue tag or a continuation follows
            if (nextLower) ok = false;
            else if (closedQuote && ch !== '\u2026' && TAG.test(text.slice(nx, nx + 60))) ok = false;   // `"Where?" Tom said.`
          }
        }
        if (ok) { push(start, k + 1); start = k + 1; }
        i = Math.max(i, k);
      } else i = Math.max(i, j);
    }
  }
  push(start, n);
  return out;
}

/** Text used for speaking: same length as the page text, with footnote numbers and the like blanked (so offsets still line up). */
export function blankRanges(text, ranges) {
  if (!ranges.length) return text;
  const a = text.split('');
  for (const [s, e] of ranges) for (let i = Math.max(0, s); i < Math.min(a.length, e); i++) a[i] = ' ';
  return a.join('');
}

/** What the voice actually says for one sentence: tidy spaces, a few symbols spelled out, bracketed footnote numbers dropped, dashes as commas. */
export function speakable(t) {
  return t.replace(/\[\d{1,3}\]/g, ' ').replace(/&/g, ' and ').replace(/\s*[\u2014\u2015]\s*|\s+\u2013\s+/g, ', ').replace(/\*+/g, '').replace(/\s+/g, ' ')
    .replace(/(^|[\s"\u201C\u2018(])[,\s]+/g, '$1').replace(/,(\s*,)+/g, ',').replace(/,\s*([.!?\u2026])/g, '$1').replace(/,\s*([\u201D"\u2019')\]]*)$/, '$1').trim();
}

/* ---- text of a chapter from a flat list of events (the page turns its DOM into these; see collectEvents in narrator.js) ---- */
const TERMINAL = /[.!?\u2026"\u201D\u2019')\]]$/;
/**
 * events: [{t:'text', data, spoken, block, kind}] or [{t:'br', block}].  block = any id, one per paragraph/heading/list item; kind = 'h' (heading), 'li' or 'p'.
 * spoken=false: page numbers and footnote marks: kept in the text (so offsets match the page) but never read, and they never start a new block.
 * Returns { text, nodes: [{ei, s, e}] (ei = index into events), skips: [[s,e]], breaks: [offset], marks: [{at, kind}] }.
 * - a new block is a hard boundary, except when a page number sat between two halves of a sentence (previous text did not end, next one starts lower-case)
 * - <br> inside prose is a space; inside verse (3+ short lines) every line is its own phrase
 */
export function assemble(events) {
  // pass 1: which blocks are verse (a few short lines separated by <br>)
  const lines = new Map();
  for (const ev of events) {
    if (ev.block == null) continue; let L = lines.get(ev.block); if (!L) lines.set(ev.block, L = { cur: 0, segs: [] });
    if (ev.t === 'br') { L.segs.push(L.cur); L.cur = 0; } else if (ev.spoken) L.cur += ev.data.trim().length;
  }
  const verse = new Set(); for (const [b, L] of lines) { if (L.segs.length >= 2) { L.segs.push(L.cur); const segs = L.segs.filter((x) => x > 0); if (segs.length >= 3 && Math.max(...segs) <= 90) verse.add(b); } }

  let text = ''; const nodes = [], skips = [], breaks = [], marks = [];
  let prevBlock, hasPrev = false, sawUnspoken = false, pendingBr = null;
  const lastChar = () => { for (let i = text.length - 1; i >= 0; i--) if (!/\s/.test(text[i])) return text[i]; return ''; };
  for (let ei = 0; ei < events.length; ei++) {
    const ev = events[ei];
    if (ev.t === 'br') { pendingBr = ev; continue; }
    const d = ev.data, blank = !/\S/.test(d);
    if (blank) { nodes.push({ ei, s: text.length, e: text.length + d.length }); text += d; continue; }
    if (!ev.spoken) { sawUnspoken = true; skips.push([text.length, text.length + d.length]); nodes.push({ ei, s: text.length, e: text.length + d.length }); text += d; continue; }
    let boundary = !hasPrev || ev.block !== prevBlock, kind = ev.kind || 'p';
    if (verse.has(ev.block)) kind = 'line';
    if (boundary && hasPrev && sawUnspoken && !pendingBr) {   // `... and then<page 12>went on.`: one sentence across a page-number block
      const first = d.trim()[0]; if (!TERMINAL.test(lastChar()) && lastChar() !== '' && /[a-z]/.test(first)) boundary = false;
    }
    if (!boundary && pendingBr) {
      if (verse.has(ev.block)) { boundary = true; kind = 'line'; }
      else if (!/\s$/.test(text) && !/^\s/.test(d)) text += ' ';   // a line break inside prose is a space
    }
    if (boundary) { breaks.push(text.length); marks.push({ at: text.length, kind }); }
    prevBlock = ev.block; hasPrev = true; sawUnspoken = false; pendingBr = null;
    nodes.push({ ei, s: text.length, e: text.length + d.length }); text += d;
  }
  return { text, nodes, skips, breaks, marks };
}

/**
 * Says what comes after each sentence, for the pause: 'sentence', 'para' (last of its paragraph / list item), 'heading' (last of a heading, or a short block with no
 * full stop such as "CHAPTER ONE"), 'line' (a verse line). sents: [{s, e, say}] in order; marks: from assemble; spoken: the chapter text (for the length of a block).
 */
export function pauseKinds(sents, marks, spoken) {
  let m = 0;
  sents.forEach((x, i) => {
    while (m + 1 < marks.length && marks[m + 1].at <= x.s) m++;
    const cur = marks[m] && marks[m].at <= x.s ? marks[m] : null;
    const next = sents[i + 1], nextMark = marks[m + 1], endsBlock = !next || (nextMark && nextMark.at <= next.s && nextMark.at >= x.e);
    if (!endsBlock) { x.after = 'sentence'; return; }
    const kind = cur ? cur.kind : 'p';
    if (kind === 'h') { x.after = 'heading'; return; }
    if (kind === 'line') { x.after = next && nextMark && nextMark.kind === 'line' ? 'line' : 'para'; return; }
    const start = cur ? cur.at : x.s, end = nextMark ? nextMark.at : spoken.length, blockText = spoken.slice(start, end).trim();
    const only = x.s - start < 3 || /^\s*$/.test(spoken.slice(start, x.s));
    x.after = kind === 'p' && only && blockText.length <= 80 && !TERMINAL.test(blockText) && next ? 'heading' : 'para';
  });
  return sents;
}

/* ---- cutting a sentence for the voice engine ---- */
/** Kokoro takes at most 510 phonemes in one go; anything past that is silently dropped (kokoro-js truncates). Keep a wide margin (measured: 1.1 phonemes per character on prose, 1.33 at the 95th percentile). */
export const MAX_PHONEMES = 400;
/** A cheap upper-ish estimate of the phonemes of a text: 1.3 per character, digits and capital runs (read letter by letter) cost more. */
export function phonemeEstimate(t) {
  let n = t.length * 1.3; const d = t.match(/\d/g); if (d) n += d.length * 3; const c = t.match(/[A-Z]{2,}/g); if (c) for (const x of c) n += x.length * 1.2;
  return Math.ceil(n);
}
const CONJ = /\s(?=(?:and|but|or|which|who|whom|whose|that|because|while|when|where|although|though|until|so|yet|if|as|then|for|before|after|since)\s)/g;
/** candidate cut points (index of the first char of the next piece) with a strength: 3 = after ; or :, 2 = after a comma, 1 = before a conjunction, 0 = any space */
function cutPoints(t) {
  const pts = []; let m;
  const re = /([;:,])(["\u201D\u2019')\]]*)\s+(?=\S)/g;
  while ((m = re.exec(t))) pts.push({ at: m.index + m[0].length, end: m.index + m[1].length + m[2].length, str: m[1] === ',' ? 2 : 3 });
  CONJ.lastIndex = 0; while ((m = CONJ.exec(t))) pts.push({ at: m.index + 1, end: m.index, str: 1 });
  const sp = /\s+/g; while ((m = sp.exec(t))) pts.push({ at: m.index + m[0].length, end: m.index, str: 0 });
  return pts;
}
/** One cut near `target` (chars) so that both sides are at least `minSide` long: strongest boundary wins, then closeness to the target. null when the text has no room. */
function bestCut(t, target, minSide, minStr = 0) {
  let best = null, bestScore = -Infinity;
  for (const p of cutPoints(t)) {
    if (p.str < minStr || p.end < minSide || t.length - p.at < minSide) continue;
    const score = p.str * 45 - Math.abs(p.end - target);
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best;
}
/** Pieces of a sentence that the engine can take (each <= maxPh phonemes). A sentence that fits stays whole. Cuts go to clause boundaries (comma, ; :, a conjunction), balanced, never in the middle of a word. */
export function speechParts(say, maxPh = MAX_PHONEMES) {
  if (phonemeEstimate(say) <= maxPh) return [say];
  const n = Math.ceil(phonemeEstimate(say) / (maxPh * 0.8)), target = say.length / n;
  const c = bestCut(say, target, 25) || bestCut(say, target, 8);
  if (!c) {   // no space at all: hard cut
    const at = Math.max(1, Math.floor(maxPh / 1.3) - 1); return [say.slice(0, at), ...speechParts(say.slice(at), maxPh)];
  }
  return [say.slice(0, c.end).trim(), ...speechParts(say.slice(c.at).trim(), maxPh)];
}
/** Slow engine only: the first sentence of a Play is cut at its first strong clause boundary (comma, ; :) that falls at or before `firstMax` characters, so the first sound comes sooner. null = no good place (then it stays whole). */
export function firstClauseCut(say, firstMax = 90) {
  if (say.length <= firstMax) return null;
  const ok = (p, minStr) => p.str >= minStr && p.end >= 25 && say.length - p.at >= 25;
  let best = null; for (const p of cutPoints(say)) if (ok(p, 2) && p.end <= firstMax) best = p;   // the last comma/; : that still fits
  if (!best) { for (const p of cutPoints(say)) if (ok(p, 2)) { best = p; break; } }                // none fits: the first one there is (the shortest first piece)
  if (!best) { for (const p of cutPoints(say)) if (ok(p, 1) && p.end <= firstMax * 1.5) { best = p; break; } }   // a conjunction ("and", "which", "because"...) is a clause boundary too
  return best ? [say.slice(0, best.end).trim(), say.slice(best.at).trim()] : null;
}
/** A piece that is not the last one: it must not sound finished. A trailing ; or : becomes a comma (a comma keeps the voice up and level). */
export const unfinished = (t) => t.replace(/[;:]\s*$/, ',');
