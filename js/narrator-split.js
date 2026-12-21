// Sentence splitter for the narrator. Pure functions (tested in node). Works on offsets so the page can highlight what is being read.
const ABBR = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'vs', 'etc', 'vol', 'fig', 'gen', 'col', 'capt', 'lt', 'sgt', 'rev', 'hon', 'gov', 'sen', 'rep', 'cf', 'approx', 'inc', 'ltd', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'pp', 'viz', 'eg', 'ie']);
const LETTER = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/;
const CLOSERS = '"\'\u201D\u2019)]\u00BB';
export const MAX_LEN = 170;   // shorter pieces start sounding sooner on slow computers; Kokoro keeps the tone across comma cuts

function words(text, a, b) { return text.slice(a, b); }

/** text: the chapter text. breaks: offsets where a block (paragraph, heading) starts: always a boundary. Returns [{s, e}] trimmed, only ranges that contain a letter. */
export function splitSentences(text, breaks = []) {
  const out = [], hard = new Set(breaks);
  let start = 0; const n = text.length;
  const push = (a, b) => {
    while (a < b && /\s/.test(text[a])) a++; while (b > a && /\s/.test(text[b - 1])) b--;
    if (a >= b || !LETTER.test(text.slice(a, b))) return;
    while (b - a > MAX_LEN) {   // very long sentence: cut at the last ; : , or dash before the limit, else at a space
      const seg = text.slice(a, a + MAX_LEN); let cut = Math.max(seg.lastIndexOf('; '), seg.lastIndexOf(': '), seg.lastIndexOf(', '), seg.lastIndexOf(' \u2014 '), seg.lastIndexOf('\u2014'));
      if (cut < 60) cut = seg.lastIndexOf(' ');
      if (cut < 40) cut = MAX_LEN - 1;
      out.push({ s: a, e: a + cut + 1 }); a += cut + 1; while (a < b && /\s/.test(text[a])) a++;
    }
    if (a < b) out.push({ s: a, e: b });
  };
  for (let i = 0; i < n; i++) {
    if (i > start && hard.has(i)) { push(start, i); start = i; }
    const ch = text[i];
    if (ch === '.' || ch === '!' || ch === '?' || ch === '\u2026') {
      let j = i; while (j + 1 < n && '.!?\u2026'.includes(text[j + 1])) j++;
      let k = j; while (k + 1 < n && CLOSERS.includes(text[k + 1])) k++;
      const atEnd = k + 1 >= n, ws = !atEnd && /\s/.test(text[k + 1]);
      if (atEnd || ws || hard.has(k + 1)) {
        let ok = true;
        if (ch === '.' && j === i) {
          let w = i - 1; while (w >= start && /[A-Za-z]/.test(text[w])) w--;
          const word = text.slice(w + 1, i).toLowerCase();
          let nx = k + 1; while (nx < n && /\s/.test(text[nx])) nx++;
          const nextLower = nx < n && /[a-z]/.test(text[nx]);
          if (word && ABBR.has(word) && !hard.has(k + 1)) ok = false;                 // "Mr. Smith"
          else if (word.length === 1 && /[A-Z]/.test(text[w + 1] || '') && !hard.has(k + 1) && /[A-Z]/.test(text[nx] || '')) ok = false;   // "J. R. Tolkien"
          else if (/\d/.test(text[i - 1] || '') && nextLower) ok = false;               // "in 1850. and"
          else if (nextLower && word.length <= 2 && !hard.has(k + 1)) ok = false;       // "e.g. this"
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

/** What the voice actually says for one sentence: tidy spaces, a few symbols spelled out, bracketed footnote numbers dropped. */
export function speakable(t) {
  return t.replace(/\[\d{1,3}\]/g, ' ').replace(/&/g, ' and ').replace(/\s*\u2014\s*/g, ', ').replace(/\*+/g, '').replace(/\s+/g, ' ').trim();
}
