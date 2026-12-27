import { VERSION } from './version.js';
import * as db from './db.js';
import { isLibraryError, showUnreadable, notSaved, updateNote, refusal, keepOpened } from './library.js';
import { openEpub } from './epub.js';
import { initDiscover } from './discover.js';
import { initCloud } from './cloud.js';
import { cleanAuthor } from './names.js';
import { initDict, define as defineWord, cleanWord, wordsStore } from './dict.js';
import { initNarrator } from './narrator.js';
import { loadFeatures } from './config.js';
import { desktopPill, webPill, startWatcher, progressLabel, fmtSize } from './updatepill.js';

const $ = (s, r = document) => r.querySelector(s);
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); } kids.forEach(k => e.append(k)); return e; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------------- settings ---------------- */
const FONTS = {
  literata: { label: 'Literata', note: 'Made for long reads', css: '"Literata", Georgia, serif', fam: 'Literata' },
  garamond: { label: 'EB Garamond', note: 'Classic print', css: '"EB Garamond", Georgia, serif', fam: 'EB Garamond' },
  lora: { label: 'Lora', note: 'Soft, calligraphic', css: '"Lora", Georgia, serif', fam: 'Lora' },
  crimson: { label: 'Crimson Pro', note: 'Bookish, compact', css: '"Crimson Pro", Georgia, serif', fam: 'Crimson Pro' },
  merriweather: { label: 'Merriweather', note: 'Sturdy on screens', css: '"Merriweather", Georgia, serif', fam: 'Merriweather' },
  fell: { label: 'IM Fell English', note: '17th-century print', css: '"IM Fell English", Georgia, serif', fam: 'IM Fell English' },
  cormorant: { label: 'Cormorant Garamond', note: 'Elegant old-style', css: '"Cormorant Garamond", Georgia, serif', fam: 'Cormorant Garamond' },
  oldstandard: { label: 'Old Standard TT', note: '19th-century scholarly', css: '"Old Standard TT", Georgia, serif', fam: 'Old Standard TT' },
  baskerville: { label: 'Libre Baskerville', note: 'Crisp, wide, Georgian', css: '"Libre Baskerville", Georgia, serif', fam: 'Libre Baskerville' },
  goudy: { label: 'Sorts Mill Goudy', note: 'Warm Renaissance', css: '"Sorts Mill Goudy", Georgia, serif', fam: 'Sorts Mill Goudy' },
  atkinson: { label: 'Atkinson Hyperlegible', note: 'Clear sans-serif', css: '"Atkinson Hyperlegible", system-ui, sans-serif', fam: 'Atkinson Hyperlegible' },
};
const THEMES = {
  paper: { label: 'Paper', dark: false, sw: ['#fbf9f4', '#26231f'] },
  sepia: { label: 'Sepia', dark: false, sw: ['#f3e7cf', '#3a2e1f'] },
  parchment: { label: 'Parchment', dark: false, sw: ['#e9d9b0', '#33281a'] },
  night: { label: 'Night', dark: true, sw: ['#202227', '#e8e6e3'] },
  forest: { label: 'Forest', dark: true, sw: ['#1c2721', '#dce6da'] },
  slate: { label: 'Slate', dark: true, sw: ['#232a34', '#e1e6ee'] },
};
const DEF = { style: 'classic', font: 'literata', size: 19, lh: 1.6, margin: 44, pages: 'auto', fancy: 'off', mode: 'auto', lightTheme: 'paper', darkTheme: 'night' };
let S = { ...DEF, ...safeJson(localStorage.getItem('reader.settings'), {}) };
if (!FONTS[S.font]) S.font = DEF.font;
if (S.style !== 'modern') S.style = 'classic';
if (!['off', 'sc', 'fraktur'].includes(S.fancy)) S.fancy = 'off';
function safeJson(t, d) { try { return t ? JSON.parse(t) : d; } catch { return d; } }
const saveSettings = () => localStorage.setItem('reader.settings', JSON.stringify(S));
const osDark = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => S.mode === 'dark' || (S.mode === 'auto' && osDark.matches);
function applyTheme() {
  const t = isDark() ? S.darkTheme : S.lightTheme;
  const tn = THEMES[t] ? t : (isDark() ? 'night' : 'paper');
  document.documentElement.dataset.theme = tn;
  document.documentElement.dataset.paper = (S.style === 'classic' ? tn === 'night' : THEMES[tn].dark) ? 'dark' : 'light';
  renderThemeList();
}
osDark.addEventListener('change', () => { if (S.mode === 'auto') applyTheme(); });
function applyStyle() { document.documentElement.dataset.style = S.style; document.body.classList.toggle('classic', S.style === 'classic'); }
/* One-time procedural textures (canvas -> dataURL, cached as CSS variables): parchment stains, leather grain. */
function makeTex(kind) {
  const N = 384; const c = el('canvas'); c.width = c.height = N; const g = c.getContext('2d');
  let seed = kind === 'grain' ? 7 : kind === 'light' ? 21 : 13; const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const img = g.createImageData(N, N), d = img.data;
  if (kind === 'grain') {
    for (let i = 0; i < N * N; i++) { const v = rnd() < .5 ? 0 : 255, a = rnd() * 34; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = a; }
    g.putImageData(img, 0, 0);
    g.globalAlpha = .06; g.strokeStyle = '#000'; for (let k = 0; k < 160; k++) { const x = rnd() * N, y = rnd() * N, r = 3 + rnd() * 9; g.beginPath(); g.arc(x, y, r, 0, 6.3); g.stroke(); }
    return c.toDataURL('image/png');
  }
  const col = kind === 'light' ? [255, 228, 170] : [112, 70, 24], amp = kind === 'light' ? .35 : 1;
  for (let i = 0; i < N * N; i++) { d[i * 4] = col[0]; d[i * 4 + 1] = col[1]; d[i * 4 + 2] = col[2]; d[i * 4 + 3] = rnd() * 16 * amp; }
  g.putImageData(img, 0, 0);
  for (let k = 0; k < 48; k++) {
    const x = rnd() * N, y = rnd() * N, r = 24 + rnd() * 100, a = (.025 + rnd() * .07) * amp;
    for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) {
      const gr = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r); gr.addColorStop(0, `rgba(${col},${a})`); gr.addColorStop(1, `rgba(${col},0)`);
      g.fillStyle = gr; g.fillRect(x + dx - r, y + dy - r, r * 2, r * 2);
    }
  }
  g.fillStyle = `rgba(${col},${.22 * amp})`; for (let k = 0; k < 420; k++) { const s = 1 + rnd() * 1.6; g.fillRect(rnd() * N, rnd() * N, s, s); }
  return c.toDataURL('image/png');
}
function initTextures() {
  const r = document.documentElement.style;
  r.setProperty('--texd', `url(${makeTex('dark')})`); r.setProperty('--texl', `url(${makeTex('light')})`); r.setProperty('--grain', `url(${makeTex('grain')})`);
}
function applyType() {
  const r = document.documentElement.style;
  r.setProperty('--book-font', FONTS[S.font].css); r.setProperty('--fs', S.size + 'px'); r.setProperty('--lh', String(S.lh));
  document.documentElement.dataset.fancy = S.fancy;
}

/* ---------------- elements ---------------- */
const book = $('#book'), flow = $('#flow'), stage = $('#stage');
const runL = $('#runL'), runR = $('#runR'), pnL = $('#pnL'), pnR = $('#pnR');
const cvL = $('#cvL'), cvR = $('#cvR');
const slider = $('#slider');
let measureEl = null;

/* ---------------- state ---------------- */
let narr = null;           // narrator (read aloud), set up below
let cur = null;            // open book session
let L = null;              // layout
const pos = { c: 0, s: 0, n: 1 };
let origPage = 1, origN = 1;
let spreads = [], words = [], sig = '';
let renderGen = 0, measureGen = 0, turning = false, dragging = false;

/* ---------------- toast / busy ---------------- */
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }
function busy(msg) { const b = $('#busy'); if (msg) { $('#busyMsg').textContent = msg; b.hidden = false; } else b.hidden = true; }

/* ---------------- layout ---------------- */
// Phones, upright or sideways: the same query as the phone rules in css/reader.css. Slim frame and margins, small header and footer, two pages when sideways.
const phoneMq = matchMedia('(max-width:560px),(max-height:500px)');
function computePhoneLayout() {
  const sr = stage.getBoundingClientRect(), classic = S.style === 'classic', wide = innerWidth > innerHeight && innerWidth >= 560;
  const frame = classic ? 24 : 12;   // the cover (10 px a side in Classic) and a little air
  const cols = S.pages === '2' || (S.pages === 'auto' && wide) ? 2 : 1;
  const H = Math.floor(clamp(sr.height - frame, 160, 980)), P = Math.floor(clamp(sr.width - frame, 240, cols === 2 ? 1380 : 760) / cols), W = P * cols;
  const m = clamp(Math.round(S.margin * .45), 12, 60), hdr = wide ? 22 : 36, ftr = wide ? 20 : 34;
  const colW = P - 2 * m, gap = 2 * m;
  return { single: cols === 1, cols, W, H, P, m, hdr, ftr, colW, gap, flowH: H - hdr - ftr, stride: cols * (colW + gap), phone: true, sig: ['phone', W, H, cols, m, S.font, S.size, S.lh, S.style, S.fancy].join('|') };
}
function computeLayout() {
  if (phoneMq.matches) return computePhoneLayout();
  const sr = stage.getBoundingClientRect();
  const classic = S.style === 'classic';
  const availW = Math.max(280, sr.width - (classic ? 96 : 40)), availH = Math.max(300, sr.height - (classic ? 76 : 14 + 34));
  const single = S.pages === '1' || (S.pages === 'auto' && window.innerWidth < 900);
  const cols = single ? 1 : 2;
  let W, H;
  if (single) { H = Math.floor(Math.min(availH, 980)); W = Math.floor(Math.min(availW, H * 0.78, 760)); }
  else { H = Math.floor(Math.min(availH, 900)); W = Math.floor(Math.min(availW, H * 1.46, 1380)); H = Math.min(H, Math.floor(W / 1.18)); }
  const P = single ? W : Math.floor(W / 2); W = single ? W : P * 2;
  const m = clamp(Math.round(S.margin * (single && W < 520 ? 0.6 : 1)), 14, 120);
  const hdr = 54, ftr = 48;
  const colW = P - 2 * m, gap = 2 * m;
  const flowH = H - hdr - ftr;
  return { single, cols, W, H, P, m, hdr, ftr, colW, gap, flowH, stride: cols * (colW + gap), sig: [W, H, cols, m, S.font, S.size, S.lh, S.style, S.fancy].join('|') };
}
function applyLayout() {
  L = computeLayout();
  document.body.classList.toggle('single', L.single);
  Object.assign(book.style, { width: L.W + 'px', height: L.H + 'px' });
  book.style.setProperty('--em', (L.m + (L.phone ? 10 : 14)) + 'px'); book.style.setProperty('--imgh', (L.flowH - 8) + 'px'); book.style.setProperty('--hdr', L.hdr + 'px'); book.style.setProperty('--ftr', L.ftr + 'px');
  const fw = L.cols * L.colW + (L.cols - 1) * L.gap;
  Object.assign(flow.style, { left: L.m + 'px', top: L.hdr + 'px', width: fw + 'px', height: L.flowH + 'px', columnWidth: L.colW + 'px', columnCount: String(L.cols), columnGap: L.gap + 'px' });
  const rw = L.colW;
  Object.assign(runL.style, { left: L.m + 'px', width: rw + 'px' });
  Object.assign(runR.style, { left: (L.single ? L.m : L.P + L.m) + 'px', width: rw + 'px' });
  Object.assign(pnL.style, { left: L.m + 'px' }); Object.assign(pnR.style, { right: (L.single ? 'auto' : (L.m + (S.style === 'classic' ? 30 : 0)) + 'px'), left: L.single ? (L.W - L.m - 30 - (S.style === 'classic' ? 30 : 0)) + 'px' : 'auto', textAlign: 'right' });
  if (L.single) { pnL.style.display = 'none'; pnR.style.display = ''; } else { pnL.style.display = ''; pnR.style.display = ''; }
  if (measureEl) Object.assign(measureEl.style, { width: fw + 'px', height: L.flowH + 'px', columnWidth: L.colW + 'px', columnCount: String(L.cols), columnGap: L.gap + 'px' });
}
async function ensureFont() {
  const f = FONTS[S.font].fam;
  const hf = S.fancy === 'sc' ? 'IM Fell English SC' : S.fancy === 'fraktur' ? 'UnifrakturMaguntia' : null;
  try { await Promise.all(['400', 'italic 400', '700'].map(w => document.fonts.load(`${w} 18px "${f}"`)).concat(hf ? [document.fonts.load(`400 18px "${hf}"`)] : [])); } catch {}
}
async function imagesReady(root) {
  const imgs = [...root.querySelectorAll('img')]; if (!imgs.length) return;
  await Promise.race([Promise.all(imgs.map(i => i.decode ? i.decode().catch(() => {}) : Promise.resolve())), sleep(500)]);
}
const countSpreads = (node) => { const cols = Math.round((node.scrollWidth + L.gap) / (L.colW + L.gap)); return Math.max(1, Math.ceil(cols / L.cols - 1e-6)); };
const wordCount = (node) => (node.textContent.match(/\S+/g) || []).length;

/* ---------------- book geometry (page numbers, progress) ---------------- */
function estSpreads(c) {
  if (spreads[c] !== undefined) return spreads[c];
  let sw = 0, sp = 0; spreads.forEach((n, i) => { if (n !== undefined) { sw += cur.chapters[i].weight; sp += n; } });
  const prior = cur.kind === 'epub' ? 2600 : 1800;   // bytes (chars) per spread, used until real counts arrive
  const ratio = (sp + 3) / (sw + 3 * prior);
  return Math.max(1, Math.round(cur.chapters[c].weight * ratio));
}
function prefixSpreads(c) { let t = 0; for (let i = 0; i < c; i++) t += estSpreads(i); return t; }
function totalSpreads() { let t = 0; for (let i = 0; i < cur.chapters.length; i++) t += estSpreads(i); return t; }
const allMeasured = () => cur.chapters.every((_, i) => spreads[i] !== undefined);

/* ---------------- chapter render ---------------- */
async function renderChapter(c, target = { s: 0 }, dir = 0) {
  const gen = ++renderGen;
  c = clamp(c, 0, cur.chapters.length - 1); goingTo = { c, target };
  const ch = cur.chapters[c];
  let html, title; try { ({ html, title } = await ch.load()); } catch (e) { if (gen === renderGen) goingTo = null; throw e; }
  if (gen !== renderGen) return;
  if (!ch.title && title) ch.title = title;
  flow.lang = cur.meta.lang || 'en';
  flow.innerHTML = html; flow.scrollLeft = 0; applyHighlights(c);
  await ensureFont(); await imagesReady(flow);
  if (gen !== renderGen) return;
  const n = countSpreads(flow); spreads[c] = n; words[c] = wordCount(flow);
  let s = 0; const keep = typeof target.keep === 'number' ? target.keep : null;
  if (target === 'end') s = n - 1;
  else if (typeof target.offset === 'number') s = offsetSpread(target.offset);
  else if (keep !== null) s = keepSpread(keep);
  else if (target.frag) s = anchorSpread(target.frag);
  else if (typeof target.f === 'number') s = Math.floor(target.f * n + 1e-6);
  else s = target.s || 0;
  pos.c = c; pos.n = n; pos.s = clamp(s, 0, n - 1); placeOf = cur.id; goingTo = null;
  flow.scrollLeft = pos.s * L.stride;
  pageTop = keep ?? firstOffset();
  animateIn(dir); chrome(keep !== null); savePos(); hidePop();
  if (target.flash) flashRange(target.flash[0], target.flash[1]);
  if (!measuring) measureAll();
}
function anchorSpread(frag) {
  let t; try { t = flow.querySelector('#' + CSS.escape(frag)) || flow.querySelector(`[name="${CSS.escape(frag)}"]`); } catch {}
  if (!t) return 0;
  const x = t.getBoundingClientRect().left - flow.getBoundingClientRect().left + flow.scrollLeft;
  return Math.floor(Math.floor(x / (L.colW + L.gap)) / L.cols);
}
/* The place in the text where the page on screen starts. It is noted at every page turn, so turning the phone or changing the text size
   comes back to the same words (and turning it back again lands on the same page). */
let pageTop = null;
let goingTo = null;   // the place renderChapter is on its way to: a resize in the middle goes there too, not back to the page before
let placeOf = '';     // the book that pos/origPage belong to: while another book is still opening, nothing is saved
let origTop = 0;      // original PDF pages: the page being read when two pages show (they start on an odd one), so turning back lands on it
/* What is saved for a book. `at` is the exact spot in the text; it counts only together with its own c and f, so a place written by an older
   version (which knows only c and f) still wins when it is newer. */
function placeNow() {
  const f = pos.n ? pos.s / pos.n : 0, o = { mode: cur.mode, c: pos.c, f, page: origTop || origPage, t: Date.now() };
  if (cur.mode !== 'orig' && pageTop != null) o.at = { c: pos.c, f, o: pageTop };
  return o;
}
const placeTarget = (p) => (p?.at && p.at.c === p.c && p.at.f === p.f && p.at.o >= 0 ? { keep: p.at.o } : { f: p?.f || 0 });
function firstOffset() {
  if (!pos.s) return 0;
  const left = flow.getBoundingClientRect().left - flow.scrollLeft, r = document.createRange();
  const at = (n, i) => { r.setStart(n, i); r.setEnd(n, i + 1); const q = r.getClientRects()[0]; return q ? Math.floor(Math.floor((q.left - left + 1) / (L.colW + L.gap)) / L.cols) : -1; };
  let base = 0;
  for (const n of textNodes(flow)) {
    const t = n.data, last = t.trimEnd().length - 1;
    if (last >= 0 && at(n, last) >= pos.s) {
      let a = t.length - t.trimStart().length, b = last;
      while (a < b) { let m = (a + b) >> 1; while (m > a && /\s/.test(t[m])) m--; if (at(n, m) >= pos.s) b = m; else { a = m + 1; while (a < b && /\s/.test(t[a])) a++; } }
      return base + b;
    }
    base += t.length;
  }
  return null;
}
function keepSpread(off) { let p = 0; for (const n of textNodes(flow)) { const l = n.data.length; if (off < p + l) return charSpread(n, off - p); p += l; } return 0; }
function flip(dir) {
  const leaf = $('#leaf'); leaf.className = 'leaf ' + (dir > 0 ? 'fwd' : 'back'); leaf.hidden = false;
  const s = dir > 0 ? -1 : 1, T = (deg) => `perspective(1800px) rotateY(${s * deg}deg)`;
  const an = leaf.animate([{ transform: T(0), opacity: 1 }, { transform: T(90), opacity: 1, offset: .5 }, { transform: T(150), opacity: .9, offset: .82 }, { transform: T(180), opacity: 0 }], { duration: 420, easing: 'cubic-bezier(.4,.05,.3,1)' });
  an.onfinish = an.oncancel = () => { leaf.hidden = true; };
}
function animateIn(dir) {
  if (reduced || !dir) return;
  if (S.style === 'classic') { flip(dir); return; }
  flow.animate([{ opacity: 0, transform: `translateX(${dir * 16}px)` }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.7,.2,1)' });
}
function showSpread(s, dir) { pos.s = clamp(s, 0, pos.n - 1); flow.scrollLeft = pos.s * L.stride; pageTop = firstOffset(); animateIn(dir); chrome(); savePos(); }

/* ---------------- original PDF pages ---------------- */
let origGen = 0;
async function renderOrig(dir = 0) {
  const gen = ++origGen;
  const m = L.phone ? 6 : 16, bw = L.P - 2 * m, bh = L.H - 2 * m;
  origPage = clamp(origPage, 1, origN); placeOf = cur.id; origTop = 0;
  if (L.cols === 2 && origPage % 2 === 0) { origTop = origPage; origPage -= 1; }   // spreads are (1,2) (3,4) ...
  cvR.style.display = L.cols === 2 && origPage + 1 <= origN ? '' : 'none';
  await Promise.all([
    cur.renderPage(origPage, cvL, bw, bh),
    L.cols === 2 && origPage + 1 <= origN ? cur.renderPage(origPage + 1, cvR, bw, bh) : null,
  ].filter(Boolean));
  if (gen !== origGen) return;
  const place = (cv, off) => { cv.style.left = Math.round(off + (L.P - parseFloat(cv.style.width || 0)) / 2) + 'px'; };
  place(cvL, 0); if (L.cols === 2) place(cvR, L.P);
  animateIn(dir); chrome(); savePos();
}

/* ---------------- chrome (header, page numbers, progress) ---------------- */
function chrome(sameText = false) {
  if (!cur) return;
  const orig = cur.mode === 'orig';
  $('#bookTitle').textContent = cur.meta.title;
  let left, right, leftNo, rightNo, pct, rightText;
  if (orig) {
    leftNo = origPage; rightNo = L.cols === 2 && origPage + 1 <= origN ? origPage + 1 : null;
    pct = origN > 1 ? (origPage - 1) / (origN - 1) : 1;
    left = `Page ${origPage}${rightNo ? '–' + rightNo : ''} of ${origN}`; rightText = Math.round(((rightNo || origPage) / origN) * 100) + '%';
  } else {
    const g = prefixSpreads(pos.c) + pos.s, tot = totalSpreads();
    leftNo = g * L.cols + 1; rightNo = L.cols === 2 ? leftNo + 1 : null;
    const totalPages = tot * L.cols;
    pct = tot > 1 ? g / (tot - 1) : 1;
    const ch = cur.chapters[pos.c];
    runL.textContent = cur.meta.title; runR.textContent = ch.title || '';
    const wc = words[pos.c] || ch.weight / 6; const remain = Math.round(wc * (pos.n - pos.s - 1) / pos.n); const mins = Math.ceil(remain / 230);
    const lastP = pos.s === pos.n - 1;
    left = L.cols === 2 ? `Pages ${leftNo}–${Math.min(rightNo, totalPages)} of ${totalPages}${allMeasured() ? '' : '+'}` : `Page ${leftNo} of ${totalPages}${allMeasured() ? '' : '+'}`;
    const known = words[pos.c] > 0 && pos.n > 1;
    rightText = `${Math.round(pct * 100)}%` + (!known ? '' : lastP ? '  ·  end of chapter' : mins < 1 ? '  ·  < 1 min left in chapter' : `  ·  ${mins} min left in chapter`);
    $('#gotoInput').max = totalPages;
  }
  { const sr = $('#sr'); if (sr && sr.dataset.last !== left) { sr.dataset.last = left; clearTimeout(chrome._t); chrome._t = setTimeout(() => { sr.textContent = left; }, 400); } }
  pnL.textContent = leftNo; pnR.textContent = rightNo ?? (L.single ? leftNo : '');
  $('#progLeft').textContent = left; $('#progRight').textContent = rightText;
  if (!dragging) slider.value = Math.round(pct * 1000);
  markToc();
  const frac = pct || 0; book.style.setProperty('--bl', (4 + 11 * frac).toFixed(1) + 'px'); book.style.setProperty('--br', (4 + 11 * (1 - frac)).toFixed(1) + 'px');
  renderRibbons();
  narr?.pageChanged(sameText);
}
let saveT;
function savePos() {
  if (!cur) return; clearTimeout(saveT);
  saveT = setTimeout(() => {
    if (!cur || placeOf !== cur.id) return;
    let pct;
    if (cur.mode === 'orig') pct = (origPage - 1) / Math.max(1, origN - 1);
    else { const tot = totalSpreads(); pct = tot > 1 ? (prefixSpreads(pos.c) + pos.s) / (tot - 1) : 1; }
    localStorage.setItem('reader.pos.' + cur.id, JSON.stringify({ ...placeNow(), pct })); saveSnip();
  }, 250);
}
window.addEventListener('pagehide', () => { clearTimeout(saveT); if (cur && placeOf === cur.id) { const old = safeJson(localStorage.getItem('reader.pos.' + cur.id), {}); localStorage.setItem('reader.pos.' + cur.id, JSON.stringify({ ...placeNow(), pct: old.pct })); } });

/* ---------------- turning ---------------- */
async function turn(dir) {
  if (!cur || turning) return; turning = true; hidePop();
  try {
    if (cur.mode === 'orig') { const np = origPage + dir * L.cols; if (np < 1 || np > origN) return; origPage = np; await renderOrig(dir); return; }
    const ns = pos.s + dir;
    if (ns >= 0 && ns < pos.n) showSpread(ns, dir);
    else if (dir > 0 && pos.c < cur.chapters.length - 1) await renderChapter(pos.c + 1, { s: 0 }, dir);
    else if (dir < 0 && pos.c > 0) await renderChapter(pos.c - 1, 'end', dir);
    else toast(dir > 0 ? 'The end' : 'The first page');
  } finally { turning = false; }
}
async function seekFraction(fr) {
  if (!cur) return;
  if (cur.mode === 'orig') { origPage = clamp(Math.round(fr * (origN - 1)) + 1, 1, origN); return renderOrig(); }
  await gotoGlobalSpread(Math.round(fr * (totalSpreads() - 1)));
}
async function gotoGlobalSpread(g) {
  g = clamp(g, 0, totalSpreads() - 1);
  let c = 0; while (c < cur.chapters.length - 1 && prefixSpreads(c + 1) <= g) c++;
  await renderChapter(c, { s: g - prefixSpreads(c) }, 0);
}

/* ---------------- background measuring (real page counts) ---------------- */
let measuring = false;
async function measureAll() {
  if (!cur || cur.mode === 'orig') return;
  if (!measureEl) { measureEl = el('div', { class: 'flow measure', 'aria-hidden': 'true' }); book.append(measureEl); applyLayout(); }
  const my = ++measureGen; measuring = true;
  const keep = cur;
  try {
    await ensureFont();
    for (let c = 0; c < keep.chapters.length; c++) {
      if (my !== measureGen || cur !== keep) return;
      if (spreads[c] !== undefined) continue;
      const { html } = await keep.chapters[c].load();
      measureEl.lang = keep.meta.lang || 'en'; measureEl.innerHTML = html; measureEl.scrollLeft = 0;
      await imagesReady(measureEl);
      if (my !== measureGen) return;
      spreads[c] = countSpreads(measureEl); words[c] = wordCount(measureEl);
      if (c % 4 === 0) { chrome(); await sleep(0); }
    }
    measureEl.innerHTML = ''; chrome(); savePos();
  } finally { if (my === measureGen) measuring = false; }
}
function relayout(keepFraction = true) {
  if (!cur) return;
  const f = pos.n ? pos.s / pos.n : 0;
  const old = L?.sig;
  applyLayout();
  if (L.sig === old) return;
  measureGen++; measuring = false; spreads = []; words = [];
  if (cur.mode === 'orig') { if (origTop) origPage = origTop; renderOrig(); return; }
  if (goingTo) { renderChapter(goingTo.c, goingTo.target); return; }
  if (placeOf !== cur.id) return;   // still opening: openBook lays the page out itself
  renderChapter(pos.c, keepFraction && pageTop != null ? { keep: pageTop } : { f: keepFraction ? f : 0 });
}

/* ---------------- optional services (pagelantern.config.json) ---------------- */
const features = await loadFeatures();
for (const [k, on] of Object.entries({ proxy: features.proxies, cloud: features.cloud, updates: features.updates || !features.desktop })) document.documentElement.classList.toggle('no-' + k, !on);

/* ---------------- library ---------------- */
const posOf = (id) => safeJson(localStorage.getItem('reader.pos.' + id), null);
/* ---------------- cloud shelf (v1.4.0) ---------------- */
const cloud = initCloud({
  enabled: features.cloud, toast, deviceDefault: window.readerApp ? 'Windows PC' : 'Browser', words: wordsStore,
  onChange: async ({ shelf, books = [] }) => {
    if (shelf && !$('#library').hidden) renderShelf();
    if (cur && books.includes(cur.id)) { await loadAnns(); refreshHL(); renderRibbons(); notesChanged(); }
    if (!$('#allnotes').hidden && books.length) renderAll();
  },
});
function libHint(n) {
  const s = cloud.status(), h = $('#libHint');
  if (cloud.signedIn() && !cloud.isOwner()) { h.textContent = cloud.state.error ? `Account: ${cloud.state.error}` : `Your books stay on this device. Notes, reading place and saved words sync to your account · last sync ${fmtAgo(s.lastSync)}`; return; }
  if (!features.cloud) { h.textContent = features.desktop ? 'Books stay on this device. Nothing is uploaded.' : 'Books stay in this browser. Nothing is uploaded.'; return; }
  if (!cloud.signedIn()) { h.textContent = n ? 'Books stay on this device. Sign in (cloud icon, top right) to use them on your other devices.' : 'Add your first book below. Books stay on this device until you sign in to your cloud shelf.'; return; }
  h.textContent = cloud.state.syncing ? 'Syncing with your cloud shelf…' : cloud.state.error ? `Cloud shelf: ${cloud.state.error}` : `Synced to your cloud shelf · last sync ${fmtAgo(s.lastSync)}`;
}
/* ---- v1.5.0 "Study library": hero + wooden shelves ---- */
const GB_PICKS = [
  { id: '1342', title: 'Pride and Prejudice', short: 'Pride & Prejudice', author: 'Jane Austen', c: ['#1f3a5a', '#2b5079'], w: 46, h: 168 },
  { id: '84', title: 'Frankenstein', short: 'Frankenstein', author: 'Mary Shelley', c: ['#3a2a52', '#52397a'], w: 40, h: 150 },
  { id: '2701', title: 'Moby Dick', short: 'Moby Dick', author: 'Herman Melville', c: ['#1f4a3a', '#2c6a52'], w: 54, h: 158 },
  { id: '98', title: 'A Tale of Two Cities', short: 'Two Cities', author: 'Charles Dickens', c: ['#6a2b1d', '#8f3d28'], w: 44, h: 140 },
  { id: '11', title: "Alice's Adventures in Wonderland", short: 'Alice', author: 'Lewis Carroll', c: ['#5a4a1a', '#7c6724'], w: 40, h: 122 },
  { id: '345', title: 'Dracula', short: 'Dracula', author: 'Bram Stoker', c: ['#4a1a26', '#6e2638'], w: 48, h: 150 },
  { id: '1661', title: 'The Adventures of Sherlock Holmes', short: 'Sherlock Holmes', author: 'Arthur Conan Doyle', c: ['#24324a', '#364b6e'], w: 44, h: 164 },
];
const hash = (str) => { let h = 2166136261; for (const ch of str || '') { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const LEATHER = [[352, 46, 24], [18, 40, 22], [28, 44, 23], [152, 34, 20], [205, 38, 24], [268, 26, 25], [40, 34, 21], [335, 30, 23]];
function genCover(b, au) {
  const [h, s, l] = LEATHER[hash(b.title + au) % LEATHER.length];
  const c = el('div', { class: 'cover lcov', style: `--lh:${h};--ls:${s}%;--ll:${l}%` }, el('b', { text: b.title }), el('i', { text: au || b.kind.toUpperCase() }));
  return c;
}
/* a real cover is kept unless it is tiny, oddly shaped or neon; then the leather cover is used instead */
function vetCover(img, wrap, b, au) {
  const bad = () => { if (wrap.isConnected) wrap.replaceWith(genCover(b, au)); };
  const check = () => {
    const w = img.naturalWidth, h = img.naturalHeight; if (!w || !h) return bad();
    const r = w / h; if (w < 90 || r < .45 || r > .85) return bad();
    try {
      const cv = document.createElement('canvas'); cv.width = cv.height = 12; const x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 12, 12);
      const d = x.getImageData(0, 0, 12, 12).data; let sat = 0, lum = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) { const mx = Math.max(d[i], d[i + 1], d[i + 2]) / 255, mn = Math.min(d[i], d[i + 1], d[i + 2]) / 255; sat += mx ? (mx - mn) / mx : 0; lum += (mx + mn) / 2; n++; }
      sat /= n; lum /= n; if (sat > .82 && lum > .35 && lum < .7) bad();
    } catch {}
  };
  if (img.complete) check(); else { img.addEventListener('load', check, { once: true }); img.addEventListener('error', bad, { once: true }); }
}
const snipOf = (id) => safeJson(localStorage.getItem('reader.snip.' + id), null);
function pickSnippet(paras, startIdx) {
  const ok = (t) => t.length >= 80 && (t.replace(/[^A-Z]/g, '').length / t.replace(/[^A-Za-z]/g, '').length || 0) < .5 && !/^(contents|chapter [ivxlc\d]+\.?$)/i.test(t);
  const good = paras.map(p => p.replace(/\s+/g, ' ').trim()).map((t, i) => ({ t, i })).filter(x => ok(x.t));
  if (!good.length) return null;
  let from = good.findIndex(x => x.i >= startIdx); if (from < 0) from = 0;
  let out = ''; for (let k = from; k < good.length && out.length < 800; k++) out += (out ? ' ' : '') + good[k].t;
  for (let k = 0; k < from && out.length < 520; k++) out += ' ' + good[k].t;   // short at the end of a chapter: fill from the chapter start
  out = out.slice(0, 800);
  let cut = out.lastIndexOf(' ', Math.min(out.length - 1, 400)); if (cut < 100) cut = Math.floor(out.length / 2);
  const left = out.slice(0, cut).trim(); let right = out.slice(cut).trim(); if (out.length >= 800) right = right.replace(/\s\S*$/, '…');
  return right ? { a: left, b: right } : { a: left.slice(0, Math.floor(left.length / 2)).replace(/\s\S*$/, ''), b: left.slice(Math.floor(left.length / 2)) };
}
function saveSnip() {
  if (!cur || cur.mode === 'orig') return;
  try {
    const ps = [...flow.querySelectorAll('p, div')].filter(n => !n.querySelector('p, div, ul, ol, table') && n.textContent.trim());
    let idx = Math.min(ps.length - 1, Math.floor(ps.length * (pos.n ? pos.s / pos.n : 0)));
    const rl = runL.getBoundingClientRect(), g = document.caretRangeFromPoint?.(rl.left + 14, rl.bottom + 28);
    if (g && flow.contains(g.startContainer)) { const el0 = g.startContainer.nodeType === 1 ? g.startContainer : g.startContainer.parentElement; const k = ps.findIndex(n => n === el0 || n.contains(el0)); if (k >= 0) idx = k; }
    const sn = pickSnippet(ps.map(n => n.textContent), idx); if (!sn) return;
    const t0 = cur.chapters[pos.c]?.title;
    localStorage.setItem('reader.snip.' + cur.id, JSON.stringify({ title: cur.meta.title || '', ch: t0 && !/^(null|undefined)$/i.test(t0) ? t0 : '', ...sn, nl: pnL.textContent, nr: L.single ? '' : pnR.textContent }));
  } catch {}
}
const fileTitle = (t) => { t = (t || '').trim(); return /^[a-z0-9_.-]+$/.test(t) ? t.replace(/\.(epub|pdf)$/i, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : t; };
let shelfEls = [], shelfPer = 0, lastShelfBooks = [];
function perRow() {
  const w = $('#shelfwrap').clientWidth;
  if (phoneMq.matches) { const g = getComputedStyle($('#shelf')), v = (k) => parseFloat(g.getPropertyValue(k)); return Math.max(1, Math.floor((w - 2 * v('--side') + v('--bgap')) / (v('--bw') + v('--bgap')))); }
  const inner = w - 2 * (16 + 24) + 22; return Math.max(2, Math.floor(inner / (120 + 22)));
}
function layoutShelf(force) {
  const per = perRow(); if (!force && per === shelfPer) return; shelfPer = per;
  const shelf = $('#shelf'); shelf.replaceChildren();
  for (let i = 0; i < shelfEls.length; i += per) {
    const row = el('div', { class: 'case' }, el('div', { class: 'back' }), el('div', { class: 'plank' }));
    row.firstChild.append(...shelfEls.slice(i, i + per)); shelf.append(row);
  }
}
async function renderHero(books) {
  const hero = $('#hero'); hero.replaceChildren();
  const page = (cls, ...kids) => el('div', { class: 'hpg ' + cls, lang: 'en' }, ...kids);
  let lead, text, side;
  if (!books.length) {
    side = el('div', { class: 'hero-side' }, el('p', { class: 'eyebrow', text: 'Welcome' }), el('h2', { class: 'ht', text: 'Your library is empty' }),
      el('p', { class: 'au', text: 'Every great shelf starts with one book.' }));
    const go = el('button', { class: 'btn primary lbtn disc-btn', type: 'button', text: 'Discover free books' }); go.addEventListener('click', () => $('#btnDiscover').click());
    const pick = el('button', { class: 'btn lbtn', type: 'button', text: 'Choose a file' }); pick.addEventListener('click', () => fileInput.click());
    side.append(el('div', { class: 'acts' }, go, pick));
    text = [page('', el('h3', { text: 'Welcome' }), el('p', { text: 'Here is a quiet place to read. Your books stand on the shelf below, and the one you opened last waits here, open at the very page where you stopped.' })),
      page('r', el('p', { text: features.proxies ? 'Drop an EPUB or PDF anywhere on this page, or borrow a classic that is free to read. Your place, your notes and your highlights are kept for you.' : 'Drop an EPUB or PDF anywhere on this page, or open the sample book. Your place, your notes and your highlights are kept for you.' }))];
    lead = null;
  } else {
    const b = books[0], au = cleanAuthor(b.author), dt = fileTitle(b.title), p = posOf(b.id), pct = p?.pct != null ? Math.round(p.pct * 100) : 0;
    let sn = snipOf(b.id); if (sn && sn.title && sn.title !== (b.title || '') && sn.title !== dt) sn = null; /* never show another book's page */ const notes = (await db.annsOfBook(b.id).catch(() => [])).filter(x => x.type !== 'bm').length;
    const ch = /^(null|undefined)$/i.test(sn?.ch || '') ? '' : (sn?.ch || '');
    if (sn?.a) text = [page('', ch ? el('h3', { text: ch }) : null, el('p', { text: sn.a }), el('span', { class: 'n', text: sn.nl || '' })), page('r', el('p', { text: sn.b || '' }), el('span', { class: 'n', text: sn.nr || '' }))];
    else text = [page('tp', el('h3', { text: b.kind === 'pdf' ? 'PDF' : 'EPUB' }), el('p', { class: 'tpt', text: dt }), el('p', { class: 'tpa', text: au })), page('r', el('p', { text: b.inCloudOnly ? 'This book is on your cloud shelf. Open it to download it to this device.' : 'Not opened yet. The first page is waiting for you.' }))];
    const prog = el('div', { class: 'hprog' }, el('div', { class: 'pbar', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Progress' }, Object.assign(el('i'), { style: `width:${pct}%` })),
      el('span', { text: [pct ? pct + '% read' : (b.inCloudOnly ? 'In the cloud' : 'Not started'), ch, notes ? notes + (notes === 1 ? ' note' : ' notes') : ''].filter(Boolean).join(' · ') }));
    const go = el('button', { class: 'btn primary lbtn', type: 'button', text: pct ? 'Continue reading' : 'Start reading' }); go.addEventListener('click', () => openFromShelf(b));
    const nb = el('button', { class: 'btn lbtn', type: 'button', text: 'Open notes' });
    nb.addEventListener('click', async () => { await openFromShelf(b); if (cur?.id === b.id) openNotes(); });
    side = el('div', { class: 'hero-side' }, el('p', { class: 'eyebrow', text: pct ? 'Continue reading' : 'Next up' }), el('h2', { class: 'ht' + (dt.length > 28 ? ' long' : ''), text: dt, title: dt }), el('p', { class: 'au', text: au }), prog, el('div', { class: 'acts' }, go, nb));
    lead = `${dt}${au ? ' by ' + au : ''}, ${pct ? 'open near ' + pct + '% read' : 'not started'}`;
  }
  const caps = ['c1', 'c2', 'c3', 'c4'].map(c => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'hcap ' + c); s.setAttribute('aria-hidden', 'true'); s.setAttribute('viewBox', '0 0 56 56'); s.innerHTML = '<use href="#cap"/>'; return s; });
  const open = el('div', { class: 'hopen' + (books.length ? '' : ' welcome'), 'aria-hidden': 'true' }, ...caps, el('div', { class: 'hpages' }, el('i', { class: 'hribbon' }), ...text));
  hero.replaceChildren(open, side);   // (not append: two quick taps on Library drew the book twice)
  hero.setAttribute('aria-label', lead ? 'Continue reading: ' + lead : 'Welcome'); fitHero();
}
async function renderShelf() {
  try { await drawShelf(); } catch (e) { if (!isLibraryError(e)) throw e; showUnreadable(e); }   // never an empty shelf in place of an error
}
async function drawShelf() {
  const local = (await db.all('books')).sort((a, b) => (b.opened || b.added) - (a.opened || a.added));
  const have = new Set(local.map(b => b.id));
  const away = cloud.cloudBooks().filter(b => !have.has(b.id)).sort((a, b) => (b.added || 0) - (a.added || 0)).map(b => ({ ...b, inCloudOnly: true }));
  const books = [...local, ...away];
  shelfN = books.length; libHint(books.length); $('#btnDiscover').hidden = !books.length;
  shelfEls = [];
  for (const b of books) {
    const au = cleanAuthor(b.author); const dt = fileTitle(b.title);
    if (au !== (b.author || '') && !b.inCloudOnly) { b.author = au; db.put('books', b).catch(() => {}); }
    const p = posOf(b.id), pct = p?.pct != null ? Math.round(p.pct * 100) : 0;
    const pcText = pct ? pct + '%' : (b.inCloudOnly ? 'cloud' : 'new');
    let cover;
    if (b.cover) { const img = el('img', { src: b.cover, alt: '' }); cover = el('div', { class: 'cover' }, img); vetCover(img, cover, b, au); } else cover = genCover({ ...b, title: dt }, au);
    const base = `${dt}${au ? ' by ' + au : ''}, ${pct ? pct + '% read' : (b.inCloudOnly ? 'in your cloud shelf' : 'not started')}`;
    const open = el('button', { class: 'cardmain', type: 'button', 'data-lbl': base, 'aria-label': base, title: dt + (au ? ' · ' + au : '') }, cover,
      el('span', { class: 'plate', 'aria-hidden': 'true' }, el('b', { text: dt }), el('span', { text: pcText })));
    const del = el('button', { class: 'del', type: 'button', title: 'Remove ' + b.title, 'aria-label': 'Remove ' + b.title }, Object.assign(el('span'), { textContent: '×', 'aria-hidden': 'true' }));
    const badge = el('button', { class: 'sbadge', type: 'button', 'data-bid': b.id, 'data-local': b.inCloudOnly ? '0' : '1', hidden: '' });
    const card = el('div', { class: 'bk card shelfcard' }, open, badge, del);
    open.addEventListener('click', () => openFromShelf(b));
    badge.addEventListener('click', () => { const s = cloud.bookState(b.id, !b.inCloudOnly); if (s?.k === 'failed') cloud.retry(b.id); else if (s?.k === 'cloud') openFromShelf(b); });
    del.addEventListener('click', (e) => { e.stopPropagation(); removeBook(b); });
    shelfEls.push(card);
  }
  const drop = el('div', { class: 'drop add', id: 'drop', tabindex: '0', role: 'button', 'aria-label': 'Add a book: drop an EPUB or PDF here, or press Enter to choose a file', title: 'Drop an EPUB or PDF anywhere, or click to choose' }, el('span', {}, el('b', { text: '＋', 'aria-hidden': 'true' }), 'Add a book', el('small', { text: 'EPUB or PDF' })));
  drop.addEventListener('click', (e) => { e.preventDefault(); fileInput.click(); });
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  shelfEls.push(drop);
  layoutShelf(true); updateBadges(); await renderHero(books);
}
let shelfN = 0;
new ResizeObserver(() => { if (!$('#library').hidden && shelfEls.length) layoutShelf(false); }).observe($('#shelfwrap'));
/* Home book on phones: its pages are small, so the text is cut on a whole line and runs on from the left page to the right one. */
function fitHero() {
  const [l, r] = document.querySelectorAll('#hero .hpg p'); if (!l || !r || l.closest('.tp, .welcome')) return;
  l._t ??= l.textContent; r._t ??= r.textContent;
  for (const p of [l, r]) { p.textContent = p._t; p.style.maxHeight = ''; }
  if (!phoneMq.matches) return;
  const words = (l._t + ' ' + r._t).split(/\s+/).filter(Boolean);
  const fill = (p, from, dots) => {
    const pg = p.parentElement, cs = getComputedStyle(pg), lh = parseFloat(getComputedStyle(p).lineHeight), max = Math.floor((pg.clientHeight - parseFloat(cs.paddingBottom) - (p.offsetTop) + 1) / lh) * lh;
    p.style.maxHeight = max + 'px'; let a = 0, b = words.length - from; const put = (n) => { p.textContent = words.slice(from, from + n).join(' ') + (dots && from + n < words.length ? '…' : ''); return p.scrollHeight <= max + 1; };
    while (a < b) { const m = (a + b + 1) >> 1; if (put(m)) a = m; else b = m - 1; } put(a); return from + a;
  };
  fill(r, fill(l, 0, false), true);
}
let heroW = 0; new ResizeObserver(() => { const w = $('#hero').clientWidth; if (w && w !== heroW) { heroW = w; fitHero(); } }).observe($('#hero'));
document.fonts?.addEventListener?.('loadingdone', () => { if (!$('#library').hidden) fitHero(); });
phoneMq.addEventListener('change', () => { if (!$('#library').hidden && shelfEls.length) layoutShelf(true); });
function renderBorrow() {
  const box = $('#borrow'); if (box.children.length) return;
  for (const g of GB_PICKS) {
    const b = el('button', { class: 'sp1', type: 'button', style: `background:linear-gradient(90deg,${g.c[0]},${g.c[1]} 50%,${g.c[0]});width:${g.w}px;height:${g.h}px`, 'aria-label': `${g.title} by ${g.author}, free to borrow, opens in Discover`, title: `${g.title} · ${g.author}` }, el('span', { text: g.short }));
    b.addEventListener('click', () => { $('#library').hidden = true; $('#discover').hidden = false; $('#discover').scrollTop = 0; discover.show(); discover.openItem({ id: g.id, title: g.title, author: g.author }); });
    box.append(b);
  }
}
const BADGE = { local: ['', 'On this device'], synced: ['✓', 'Synced'], up: ['↑', 'Uploading'], wait: ['⏳', 'Waiting to upload'], down: ['↓', 'Downloading'], cloud: ['☁', 'In cloud only (tap to download)'], failed: ['⚠', 'Failed (tap to retry)'] };
function updateBadges() {
  document.querySelectorAll('.sbadge').forEach(n => {
    const s = cloud.bookState(n.dataset.bid, n.dataset.local === '1');
    if (!s) { n.hidden = true; return; }
    const [g, label] = BADGE[s.k]; const pc = s.pct != null ? ' ' + s.pct + '%' : '';
    n.hidden = false; n.className = 'sbadge ' + s.k; n.textContent = s.k === 'local' ? 'On this device' : g + pc;
    const full = label + (s.pct != null ? ' ' + s.pct + '%' : '') + (s.why ? ': ' + s.why : ''); n.title = full; n.setAttribute('aria-label', full);
    const m = n.closest('.shelfcard')?.querySelector('.cardmain'); if (m) m.setAttribute('aria-label', m.dataset.lbl + ', ' + ({ synced: 'synced', up: 'uploading', wait: 'waiting to upload', down: 'downloading', cloud: 'in cloud only', failed: 'sync failed', local: 'on this device' }[s.k] || label.toLowerCase()));
    n.disabled = !(s.k === 'failed' || s.k === 'cloud');
  });
}
async function openFromShelf(b) {
  if (!b.inCloudOnly) return openBook(b.id);
  try { busy(`Downloading ${b.title}…`); await cloud.downloadBook(b.id, (n, t) => busy(`Downloading ${b.title} ${Math.round(n / t * 100)}%`)); busy(); await openBook(b.id); }
  catch (e) { busy(); toast('Could not download: ' + (e.message || e)); }
}
async function removeBook(b) {
  const inCloud = cloud.signedIn() && cloud.inCloud(b.id);
  const wipe = async () => { await db.del('books', b.id); await db.del('parsed', b.id); localStorage.removeItem('reader.pos.' + b.id); localStorage.removeItem('reader.snip.' + b.id); };
  try {
    if (inCloud) {
      if (!b.inCloudOnly && confirm(`Remove "${b.title}" from this device only?\n\nIt stays in your cloud shelf and on your other devices.`)) { await wipe(); return renderShelf(); }
      if (!confirm(`Delete "${b.title}" everywhere?\n\nThis removes the book, its notes and highlights from the cloud and from all your devices. This cannot be undone.`)) return;
      await cloud.deleteEverywhere(b.id); await db.delAnnsOfBook(b.id, true); await wipe(); cloud.sync(); return renderShelf();
    }
    if (!confirm(`Remove "${b.title}" from this shelf?`)) return;
    const mine = await db.annsOfBook(b.id); const nn = mine.filter(x => x.type !== 'bm').length;
    const keep = nn ? confirm(`Keep your ${nn} note${nn > 1 ? 's' : ''} and highlight${nn > 1 ? 's' : ''} for this book?\n\nOK = keep them (they stay in All notes)\nCancel = delete them too`) : false;
    await wipe(); if (!keep) await db.delAnnsOfBook(b.id); renderShelf();
  } catch (e) { toast('Could not remove: ' + (e.message || e)); }
}
async function sha(file) {
  const buf = await file.slice(0, 262144).arrayBuffer();
  try { const h = await crypto.subtle.digest('SHA-1', buf); return [...new Uint8Array(h)].slice(0, 9).map(b => b.toString(16).padStart(2, '0')).join('') + '-' + file.size.toString(36); }
  catch { return (file.name + file.size).replace(/\W/g, '').slice(0, 40); }
}
async function coverFromBlob(blob) {
  try {
    const bm = await createImageBitmap(blob); const w = 240, h = Math.round(bm.height * w / bm.width);
    const cv = el('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').drawImage(bm, 0, 0, w, h); return cv.toDataURL('image/jpeg', .82);
  } catch { return null; }
}
async function importFile(file) {
  try {
    busy('Adding ' + file.name + '…');
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    const isPdf = String.fromCharCode(...head).startsWith('%PDF'); const isZip = head[0] === 0x50 && head[1] === 0x4b;
    if (!isPdf && !isZip) throw new Error('That file is not an EPUB or a PDF');
    const id = await sha(file);
    if (await db.get('books', id)) { busy(); return openBook(id); }
    let rec;
    if (isZip) {
      const b = await openEpub(file); const cover = b.cover ? await coverFromBlob(b.cover) : null; b.dispose?.();
      rec = { id, kind: 'epub', title: b.meta.title, author: cleanAuthor(b.meta.author), cover, size: file.size, added: Date.now(), blob: file };
    } else {
      const { openPdf } = await import('./pdf.js');
      const b = await openPdf(file, { onProgress: (i, n) => busy(`Reading page ${i} of ${n}…`) });
      const cover = await b.cover().catch(() => null);
      rec = { id, kind: 'pdf', title: b.meta.title || file.name.replace(/\.pdf$/i, ''), author: cleanAuthor(b.meta.author), cover, size: file.size, added: Date.now(), blob: file };
      await db.put('parsed', { id, ...b.parsed }); b.dispose();
    }
    await db.put('books', rec); busy(); cloud.queueUpload(id);
    await openBook(id);
  } catch (e) { console.error(e); busy(); toast('Could not open that file: ' + (e.message || e)); }
}

/* ---------------- open / close a book ---------------- */
async function openBook(id, opts = {}) {
  narr?.bookClosed(); savePosNow();
  try {
    busy('Opening…');
    const rec = await db.get('books', id); if (!rec) throw new Error('Book not found');
    if (cur) { cur.dispose?.(); }
    measureGen++; measuring = false; spreads = []; words = []; sig = '';
    let b;
    if (rec.kind === 'epub') b = await openEpub(rec.blob);
    else {
      const { openPdf } = await import('./pdf.js');
      const cached = await db.get('parsed', id);
      b = await openPdf(rec.blob, { cached, onProgress: (i, n) => busy(`Reading page ${i} of ${n}…`) });
      if (!cached || cached.v !== b.parsed.v) await db.put('parsed', { id, ...b.parsed });
      origN = b.numPages;
    }
    if (!b.meta.title) b.meta.title = rec.title;
    if (cloud.signedIn()) { busy('Checking your cloud shelf…'); await Promise.race([cloud.sync(), sleep(2500)]); busy('Opening…'); }
    const saved = posOf(id);
    cur = { id, ...b, mode: 'book' }; placeOf = ''; goingTo = null; origTop = 0;
    if (rec.kind === 'pdf') { cur.mode = saved?.mode || (b.scanned ? 'orig' : 'book'); origPage = saved?.page || 1; }
    document.body.classList.remove('view-library'); document.body.classList.add('reading', 'view-reader');
    $('#library').hidden = true; $('#discover').hidden = true; $('#reader').hidden = false; $('#bottombar').hidden = false;
    $('#btnMode').hidden = rec.kind !== 'pdf';
    document.body.classList.toggle('original', cur.mode === 'orig'); modeLabel();
    rec.opened = Date.now(); keepOpened(db, rec);
    localStorage.setItem('reader.last', id);
    buildToc(); await loadAnns(); $('#allnotes').hidden = true; $('#library').hidden = true;   // (was hideAllNotes(), which re-showed the shelf behind the book)
    await sleep(30); applyLayout();
    if (cur.mode === 'orig') await renderOrig();
    else await renderChapter(clamp(saved?.c ?? 0, 0, cur.chapters.length - 1), placeTarget(saved));
    busy(); wake(); narr?.bookOpened();
    if (opts.jump) await goAnn(opts.jump, id);
  } catch (e) { console.error(e); busy(); toast('Could not open book: ' + (e.message || e)); showLibrary(); }
}
function showLibrary() {
  narr?.bookClosed();
  if (cur) { savePosNow(); saveSnip(); setTimeout(() => cloud.sync(), 50); }
  closePanels(); hidePop(); anns = [];
  localStorage.removeItem('reader.last');
  document.body.classList.remove('reading', 'view-reader', 'idle', 'original'); document.body.classList.add('view-library');
  $('#library').hidden = false; $('#allnotes').hidden = true; $('#discover').hidden = true; $('#reader').hidden = true; $('#bottombar').hidden = true;
  measureGen++; measuring = false; origGen++; renderGen++;
  if (cur) { cur.dispose?.(); cur = null; }
  renderShelf();
}
function savePosNow() { clearTimeout(saveT); if (!cur || placeOf !== cur.id) return; const tot = cur.mode === 'orig' ? null : totalSpreads(); const pct = cur.mode === 'orig' ? (origPage - 1) / Math.max(1, origN - 1) : (tot > 1 ? (prefixSpreads(pos.c) + pos.s) / (tot - 1) : 1); localStorage.setItem('reader.pos.' + cur.id, JSON.stringify({ ...placeNow(), pct })); }
function modeLabel() { $('#btnModeLabel').textContent = cur?.mode === 'orig' ? 'Book mode' : 'Original'; }
async function switchMode() {
  narr?.bookClosed();
  if (!cur || cur.kind !== 'pdf') return;
  const chs = cur.chapters;
  if (cur.mode === 'book') {
    const ch = chs[pos.c], [a, b] = ch.pages; origPage = clamp(a + Math.floor((pos.s / pos.n) * (b - a + 1)), 1, origN);
    cur.mode = 'orig'; document.body.classList.add('original'); modeLabel(); renderGen++; await renderOrig();
  } else {
    let c = 0; chs.forEach((x, i) => { if (x.pages[0] <= origPage) c = i; });
    const [a, b] = chs[c].pages; const f = clamp((origPage - a) / Math.max(1, b - a + 1), 0, 1);
    cur.mode = 'book'; document.body.classList.remove('original'); modeLabel(); origGen++;
    applyLayout(); await renderChapter(c, { f });
  }
  savePosNow();
}

/* ---------------- annotations: highlights, notes, bookmarks (IndexedDB 'anns', per book id) ---------------- */
let anns = [], lastSel = null;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 9));
const annSave = (x) => { x.u = Date.now(); return db.put('anns', x).catch(e => { console.error(e); notSaved(); }); };   // u = last change (cloud shelf: newest change wins)
const annDel = (id) => { const x = anns.find(a => a.id === id) || {}; return db.put('anns', { id, bookId: x.bookId ?? cur?.id, deleted: true, u: Date.now() }).catch(e => { console.error(e); notSaved('delete'); }); };   // a tombstone, so other devices delete it too
const bms = () => anns.filter(x => x.type === 'bm');
async function loadAnns() {
  anns = cur ? await db.annsOfBook(cur.id) : [];
  const old = cur && safeJson(localStorage.getItem('reader.marks.' + cur.id), null);   // v1.1 ribbons -> bookmarks
  if (old?.length) { for (const m of old) { const x = { id: uid(), bookId: cur.id, bt: cur.meta.title, type: 'bm', c: m.c, f: m.f, page: m.page, col: m.col, title: m.title, t: m.t || Date.now() }; anns.push(x); await annSave(x); } localStorage.removeItem('reader.marks.' + cur.id); }
}
/* --- text anchoring (offsets into the chapter's text; quote + prefix/suffix to re-anchor) --- */
function textNodes(root) { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const o = []; let n; while ((n = w.nextNode())) o.push(n); return o; }
const offsetOf = (node, off) => { const r = document.createRange(); r.setStart(flow, 0); r.setEnd(node, off); return r.toString().length; };
function locate(off) { let p = 0; for (const n of textNodes(flow)) { const l = n.data.length; if (off <= p + l) return { node: n, off: off - p }; p += l; } return null; }
function wrapRange(s, e, cls, id) {
  let p = 0; const todo = [];
  for (const n of textNodes(flow)) { const l = n.data.length, ns = p, ne = p + l; p = ne; if (ne <= s) continue; if (ns >= e) break; todo.push([n, Math.max(s, ns) - ns, Math.min(e, ne) - ns]); }
  for (const [n, a1, b1] of todo) {
    if (a1 >= b1) continue; const part = n.data.slice(a1, b1); if (!/\S/.test(part) && part.includes('\n')) continue;
    const r = document.createRange(); r.setStart(n, a1); r.setEnd(n, b1); const m = document.createElement('mark'); m.className = cls; if (id) m.dataset.id = id; r.surroundContents(m);
  }
}
function unwrap(sel) { flow.querySelectorAll(sel).forEach(m => m.replaceWith(...m.childNodes)); flow.normalize(); }
function anchor(x, T) {
  if (T.slice(x.start, x.end) === x.quote) return [x.start, x.end];
  let best = null, bs = -1, i = -1;
  while ((i = T.indexOf(x.quote, i + 1)) >= 0) { let sc = 0; if (x.prefix && T.slice(Math.max(0, i - x.prefix.length), i) === x.prefix) sc += 2; if (x.suffix && T.slice(i + x.quote.length, i + x.quote.length + x.suffix.length) === x.suffix) sc += 2; if (sc > bs) { bs = sc; best = i; } }
  if (best === null) return null; x.start = best; x.end = best + x.quote.length; annSave(x); return [x.start, x.end];
}
const noteCount = (hid) => anns.filter(n => n.type === 'note' && n.links.some(l => l.hid === hid)).length;
function applyHighlights(c) {
  if (!anns.length) return; const T = flow.textContent;
  for (const x of anns) if (x.type === 'hl' && x.c === c) { const r = anchor(x, T); if (r) wrapRange(r[0], r[1], 'hl hl-' + x.color + (noteCount(x.id) ? ' hasnote' : ''), x.id); }
}
function refreshHL() { unwrap('mark.hl'); applyHighlights(pos.c); }
function offsetSpread(off) {
  const t = locate(Math.min(off, flow.textContent.length)); if (!t) return 0;
  const r = document.createRange(); r.setStart(t.node, t.off); r.setEnd(t.node, Math.min(t.node.data.length, t.off + 1));
  const rc = r.getClientRects()[0] || r.getBoundingClientRect();
  const x = rc.left - flow.getBoundingClientRect().left + flow.scrollLeft;
  return Math.max(0, Math.floor(Math.floor(x / (L.colW + L.gap)) / L.cols));
}
function flashRange(s, e) { wrapRange(s, e, 'flash', null); setTimeout(() => { if (flow.querySelector('mark.flash')) unwrap('mark.flash'); }, 1900); }
function curPct() { const tot = totalSpreads(); return tot > 1 ? (prefixSpreads(pos.c) + pos.s) / (tot - 1) : 1; }
function makePassage(s, e) {
  const T = flow.textContent; while (s < e && /\s/.test(T[s])) s++; while (e > s && /\s/.test(T[e - 1])) e--;
  return { c: pos.c, start: s, end: e, quote: T.slice(s, e), prefix: T.slice(Math.max(0, s - 30), s), suffix: T.slice(e, e + 30), ct: cur.chapters[pos.c].title || '', cf: s / (T.length || 1), bpct: curPct() };
}
const linkOf = (x) => ({ hid: x.id, c: x.c, start: x.start, end: x.end, quote: x.quote, prefix: x.prefix, suffix: x.suffix, ct: x.ct, cf: x.cf, bpct: x.bpct });
function captureSelection() {
  if (!cur || cur.mode === 'orig') return null;
  const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0); if (!flow.contains(r.commonAncestorContainer) || !sel.toString().trim()) return null;
  const p = makePassage(offsetOf(r.startContainer, r.startOffset), offsetOf(r.endContainer, r.endOffset)); if (!p.quote) return null;
  const rects = r.getClientRects(); p.rect = rects.length ? rects[rects.length - 1] : r.getBoundingClientRect(); return p;
}
/* --- popover --- */
const pop = $('#pop'); const HLC = { y: 'Yellow', g: 'Green', b: 'Blue', p: 'Pink' };
function hidePop() { pop.hidden = true; }
function showPop(rect, mode, hl) {
  pop.replaceChildren();
  const dots = el('div', { class: 'pop-dots' });
  for (const k of Object.keys(HLC)) {
    const d = el('button', { class: 'dot hl-' + k, title: HLC[k], 'aria-label': (mode === 'edit' ? 'Change to ' : 'Highlight ') + HLC[k].toLowerCase(), 'aria-pressed': String(mode === 'edit' && hl.color === k) });
    d.addEventListener('mousedown', (e) => e.preventDefault());
    d.addEventListener('click', async () => { if (mode === 'new') await createHighlight(k); else { hl.color = k; annSave(hl); refreshHL(); notesChanged(); hidePop(); } });
    dots.append(d);
  }
  pop.append(dots, el('i', { class: 'sep' }));
  const mk = (txt, fn, cls = '') => { const b = el('button', { class: 'pbtn ' + cls, text: txt }); b.addEventListener('mousedown', (e) => e.preventDefault()); b.addEventListener('click', fn); return b; };
  if (mode === 'new') {
    pop.append(mk('Add note', async () => { const h = await createHighlight('y'); newNote([linkOf(h)]); }), ...(features.proxies && cleanWord(lastSel.quote) ? [mk('Define', () => { defineWord(lastSel.quote, lastSel.rect); hidePop(); })] : []), ...(cur && cur.mode !== 'orig' && narr ? [mk('\u25B6 Read from here', () => { hidePop(); narr.readFromSelection(); })] : []), mk('Copy', async () => { try { await navigator.clipboard.writeText(lastSel.quote); } catch { document.execCommand?.('copy'); } toast('Copied'); hidePop(); }));
  } else {
    pop.append(mk('Note', () => { const ex = anns.find(n => n.type === 'note' && n.links.some(l => l.hid === hl.id)); if (ex) { openNotes('notes'); startEdit(ex.id); } else newNote([linkOf(hl)]); }), mk('Delete', async () => { anns = anns.filter(x => x !== hl); await annDel(hl.id); refreshHL(); notesChanged(); hidePop(); toast('Highlight deleted'); }, 'danger'));
  }
  pop.hidden = false; const w = pop.offsetWidth, h = pop.offsetHeight;
  let left = clamp(rect.left + rect.width / 2 - w / 2, 8, innerWidth - w - 8), top = rect.top - h - 10; if (top < 64) top = rect.bottom + 10;
  if (phoneMq.matches) { top = rect.bottom + 30; if (top + h > innerHeight - 8) top = Math.max(8, rect.top - h - 10); }   // below the words and their handles: the phone puts its own copy menu above them
  pop.style.left = left + 'px'; pop.style.top = top + 'px';
}
async function createHighlight(color) {
  const x = { id: uid(), bookId: cur.id, bt: cur.meta.title, type: 'hl', ...lastSel, color, t: Date.now() }; delete x.rect;
  anns.push(x); await annSave(x); getSelection().removeAllRanges(); refreshHL(); hidePop(); notesChanged(); return x;
}
function afterSelect(e) {
  if (e.target.closest?.('#pop')) return;
  setTimeout(() => {
    const p = captureSelection();
    if (p) { lastSel = p; showPop(p.rect, 'new'); return; }
    const m = e.target.closest?.('mark.hl'); const hl = m && flow.contains(m) && anns.find(x => x.id === m.dataset.id);
    if (hl) showPop(m.getBoundingClientRect(), 'edit', hl); else hidePop();
  }, 12);
}
flow.addEventListener('mouseup', afterSelect); flow.addEventListener('touchend', afterSelect);
document.addEventListener('mousedown', (e) => { if (!pop.hidden && !e.target.closest('#pop')) hidePop(); });
if (features.proxies) initDict({ flow, hideMenu: hidePop });   // the dictionary needs the proxy (dict/) or the desktop bridge
/* --- narrator (read aloud, v1.7.0) --- */
function charSpread(node, i) {
  const r = document.createRange(); r.setStart(node, i); r.setEnd(node, Math.min(node.data.length, i + 1));
  const rc = r.getClientRects()[0] || r.getBoundingClientRect();
  const x = rc.left - flow.getBoundingClientRect().left + flow.scrollLeft;
  return Math.max(0, Math.floor(Math.floor(x / (L.colW + L.gap)) / L.cols));
}
narr = initNarrator({
  natural: features.proxies, flow, toast, openPanel, closePanels, showSpread, charSpread,
  pos: () => ({ c: pos.c, s: pos.s }), title: () => cur?.meta.title, bookId: () => cur?.id,
  canRead: () => !!cur && cur.mode !== 'orig',
  nextChapter: async () => { if (!cur || pos.c >= cur.chapters.length - 1) return false; await renderChapter(pos.c + 1, { s: 0 }, 1); return true; },
});
window.readerNarr = narr;   // handle for tests and the console
/* --- bookmarks + ribbons --- */
const RIB = ['#a4262c', '#2f6f4e', '#1f4e8c', '#c98a1b'];
function curPlace() {
  if (cur.mode === 'orig') { const o = { page: origPage }; if (cur.kind === 'pdf') { const c = chapterOfPage(origPage), [a, b] = cur.chapters[c].pages; o.c = c; o.f = clamp((origPage - a) / Math.max(1, b - a + 1), 0, 1); } return o; }
  const o = { c: pos.c, f: pos.n ? pos.s / pos.n : 0 };
  if (cur.kind === 'pdf') { const [a, b] = cur.chapters[pos.c].pages; o.page = clamp(a + Math.floor(o.f * (b - a + 1)), 1, origN); }
  return o;
}
function isHere(m) {
  if (cur.mode === 'orig') return m.page != null && m.page >= origPage && m.page < origPage + L.cols;
  return m.c === pos.c && Math.floor(m.f * pos.n + 1e-6) === pos.s;
}
async function goPlace(m) {
  if (cur.mode === 'orig') { if (m.page) { origPage = m.page; return renderOrig(); } return; }
  closePanels(); return renderChapter(m.c, { f: m.f }, 1);
}
async function toggleMark() {
  if (!cur) return; const here = bms().find(isHere);
  if (here) { anns = anns.filter(x => x !== here); await annDel(here.id); toast('Bookmark removed'); renderRibbons(); notesChanged(); return; }
  const vis = bms().sort((x, y) => x.t - y.t).slice(-3); const used = new Set(vis.map(m => m.col)); let col = RIB.findIndex((_, i) => !used.has(i)); if (col < 0) col = 0;
  const p = curPlace(); const x = { id: uid(), bookId: cur.id, bt: cur.meta.title, type: 'bm', ...p, col, title: cur.mode === 'orig' ? `Page ${origPage}` : (cur.chapters[pos.c].title || cur.meta.title), bpct: cur.mode === 'orig' ? (origPage - 1) / Math.max(1, origN - 1) : curPct(), t: Date.now() };
  anns.push(x); await annSave(x); toast('Bookmark added'); renderRibbons(); notesChanged();
}
function renderRibbons() {
  const box = $('#ribbons'); if (!box || !cur) return; box.replaceChildren();
  bms().sort((x, y) => x.t - y.t).slice(-4).forEach((m, i) => {
    const right = (L.single ? 40 : L.m + 56) + i * 30;
    const wrap = el('div', { class: 'ribbon-wrap', style: `right:${right}px` });
    const b = el('button', { class: 'ribbon' + (isHere(m) ? ' here' : ''), style: `--rc:${RIB[m.col % 4]}`, title: `${niceTitle(m.title || 'Bookmark')} (click to go, right-click to remove)`, 'aria-label': 'Bookmark: ' + (m.title || '') });
    b.addEventListener('click', () => { if (!b._lp) goPlace(m); b._lp = false; });
    const rm = async () => { anns = anns.filter(x => x !== m); await annDel(m.id); toast('Bookmark removed'); renderRibbons(); notesChanged(); };
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); rm(); });
    let lp; b.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') return; lp = setTimeout(() => { b._lp = true; rm(); }, 600); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => b.addEventListener(ev, () => clearTimeout(lp)));
    wrap.append(b); box.append(wrap);
  });
}
/* --- notes drawer --- */
let nTab = 'notes', editing = null, nQuery = '', nSort = 'book';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function md(t) {   // tiny markdown: **bold**, *italic*, "- " lists, line breaks
  const out = []; let list = false;
  for (const raw of t.split('\n')) {
    let l = esc(raw).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<i>$2</i>');
    const li = /^\s*[-*]\s+(.*)$/.exec(l);
    if (li) { if (!list) { out.push('<ul>'); list = true; } out.push('<li>' + li[1] + '</li>'); }
    else { if (list) { out.push('</ul>'); list = false; } out.push(l.trim() ? '<p>' + l + '</p>' : ''); }
  }
  if (list) out.push('</ul>'); return out.join('');
}
const pageOfAnn = (x) => { const f = x.cf ?? x.f ?? 0; return (prefixSpreads(x.c) + Math.floor(f * estSpreads(x.c))) * L.cols + 1; };
const whereOf = (x) => { const bk = cur && x.bookId === cur.id; return (x.ct ? niceTitle(x.ct) + ' · ' : '') + (bk && x.c != null ? 'p. ' + pageOfAnn(x) : Math.round((x.bpct || 0) * 100) + '%'); };
const ordKey = (x) => { const l = x.type === 'note' ? x.links[0] : x; return l ? (l.c ?? 0) * 1e7 + Math.floor((l.cf ?? l.f ?? 0) * 1e6) : 9e12; };
function notesChanged() { if (!$('#notesPanel').hidden) renderNotes(); }
function openNotes(tab) { if (tab) nTab = tab; openPanel('#notesPanel'); renderNotes(); }
function chipsOf(n, bookId, editable) {
  const wrap = el('div', { class: 'chips' });
  n.links.forEach((l, i) => {
    const c = el('button', { class: 'chip', title: 'Go to this passage' }, el('span', { class: 'q', text: '“' + (l.quote.length > 110 ? l.quote.slice(0, 108) + '…' : l.quote) + '”' }), el('span', { class: 'w', text: whereOf({ ...l, bookId }) }));
    c.addEventListener('click', () => goAnn(l, bookId)); const row = el('div', { class: 'chiprow' }, c); wrap.append(row);
    if (editable) { const x = el('button', { class: 'chip-x', title: 'Unlink', 'aria-label': 'Unlink passage', text: '×' }); x.addEventListener('click', () => { n.links.splice(i, 1); annSave(n); renderNotes(); startEdit(n.id); }); row.append(x); }
  });
  return wrap;
}
function startEdit(id) { editing = id; nTab = 'notes'; renderNotes(); const t = $('#nList textarea'); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } }
async function newNote(links = []) {
  const n = { id: uid(), bookId: cur.id, bt: cur.meta.title, type: 'note', text: '', links, t: Date.now() };
  anns.push(n); await annSave(n); hidePop(); openNotes('notes'); startEdit(n.id);
}
function noteCard(n) {
  const card = el('article', { class: 'ncard' });
  if (editing === n.id) {
    const ta = el('textarea', { rows: '5', placeholder: 'Write a note. **bold**, *italic*, “- ” for lists.', 'aria-label': 'Note text' }); ta.value = n.text;
    const lk = el('button', { class: 'btn small', text: 'Link current selection' });
    lk.addEventListener('click', () => { const p = captureSelection() || lastSel; if (!p || p.c == null) { toast('Select some text in the book first'); return; } n.links.push({ c: p.c, start: p.start, end: p.end, quote: p.quote, prefix: p.prefix, suffix: p.suffix, ct: p.ct, cf: p.cf, bpct: p.bpct }); n.text = ta.value; annSave(n); renderNotes(); startEdit(n.id); });
    const save = el('button', { class: 'btn small primary', text: 'Save' });
    save.addEventListener('click', async () => { n.text = ta.value.trim(); if (!n.text && !n.links.length) { anns = anns.filter(x => x !== n); await annDel(n.id); } else await annSave(n); editing = null; refreshHL(); renderNotes(); });
    const del = el('button', { class: 'btn small', text: 'Delete' }); del.addEventListener('click', async () => { if (!confirm('Delete this note?')) return; anns = anns.filter(x => x !== n); await annDel(n.id); editing = null; refreshHL(); renderNotes(); });
    card.append(chipsOf(n, n.bookId, true), ta, el('div', { class: 'nrow' }, lk, el('span', { class: 'grow' }), del, save));
  } else {
    if (n.text) { const b = el('div', { class: 'ntext' }); b.innerHTML = md(n.text); card.append(b); } else card.append(el('div', { class: 'ntext muted', text: '(empty note)' }));
    if (n.links.length) card.append(chipsOf(n, n.bookId, false));
    const ed = el('button', { class: 'btn small', text: 'Edit' }); ed.addEventListener('click', () => startEdit(n.id));
    card.append(el('div', { class: 'nrow' }, el('span', { class: 'muted small', text: new Date(n.t).toLocaleDateString() }), el('span', { class: 'grow' }), ed));
  }
  return card;
}
function hlCard(x) {
  const card = el('article', { class: 'ncard hlcard' }); card.append(el('i', { class: 'hbar hl-' + x.color }));
  const q = el('button', { class: 'hlq' }, el('span', { class: 'q', text: '“' + x.quote + '”' }), el('span', { class: 'w', text: whereOf(x) })); q.addEventListener('click', () => goAnn(x, x.bookId)); card.append(q);
  const n = noteCount(x.id); const row = el('div', { class: 'nrow' });
  const note = el('button', { class: 'btn small', text: n ? 'Open note' : 'Add note' }); note.addEventListener('click', () => { const ex = anns.find(m => m.type === 'note' && m.links.some(l => l.hid === x.id)); if (ex) startEdit(ex.id); else newNote([linkOf(x)]); });
  const del = el('button', { class: 'btn small', text: 'Delete' }); del.addEventListener('click', async () => { anns = anns.filter(y => y !== x); await annDel(x.id); refreshHL(); renderNotes(); });
  row.append(el('span', { class: 'pop-dots mini' }, ...Object.keys(HLC).map(k => { const d = el('button', { class: 'dot hl-' + k, title: HLC[k], 'aria-label': 'Change to ' + HLC[k].toLowerCase(), 'aria-pressed': String(x.color === k) }); d.addEventListener('click', () => { x.color = k; annSave(x); refreshHL(); renderNotes(); }); return d; })), el('span', { class: 'grow' }), note, del);
  card.append(row); return card;
}
function bmCard(x) {
  const card = el('article', { class: 'ncard bmcard' }); card.append(el('i', { class: 'rib', style: `background:${RIB[x.col % 4]}` }));
  const b = el('button', { class: 'hlq' }, el('span', { class: 'q', text: niceTitle(x.title || 'Bookmark') }), el('span', { class: 'w', text: whereOf({ ...x, ct: '' }) + ' · ' + new Date(x.t).toLocaleDateString() })); b.addEventListener('click', () => goPlace(x));
  const del = el('button', { class: 'btn small', text: 'Delete' }); del.addEventListener('click', async () => { anns = anns.filter(y => y !== x); await annDel(x.id); renderRibbons(); renderNotes(); });
  card.append(b, del); return card;
}
const matchQ = (x, q) => !q || ((x.text || '') + ' ' + (x.quote || '') + ' ' + (x.title || '') + ' ' + (x.links || []).map(l => l.quote).join(' ')).toLowerCase().includes(q);
function renderNotes() {
  if (!cur) return;
  const q = nQuery.trim().toLowerCase(), notes = anns.filter(x => x.type === 'note'), hls = anns.filter(x => x.type === 'hl'), bm = bms();
  $('#cntN').textContent = notes.length || ''; $('#cntH').textContent = hls.length || ''; $('#cntB').textContent = bm.length || '';
  document.querySelectorAll('#notesPanel [data-tab]').forEach(t => t.setAttribute('aria-selected', String(t.dataset.tab === nTab)));
  $('#nActions').hidden = nTab !== 'notes';
  const cmp = (x, y) => nSort === 'new' ? y.t - x.t : ordKey(x) - ordKey(y) || y.t - x.t;
  const src = nTab === 'notes' ? notes : nTab === 'hl' ? hls : bm;
  const list = src.filter(x => matchQ(x, q)).sort(cmp); const box = $('#nList'); box.replaceChildren();
  if (!list.length) box.append(el('p', { class: 'empty muted', text: q ? 'Nothing matches.' : nTab === 'notes' ? 'No notes yet. Select text in the book and tap Add note, or use + New note.' : nTab === 'hl' ? 'No highlights yet. Select text in the book and pick a colour.' : 'No bookmarks yet. Use the ribbon button in the top bar.' }));
  for (const x of list) box.append(nTab === 'notes' ? noteCard(x) : nTab === 'hl' ? hlCard(x) : bmCard(x));
}
async function goAnn(l, bookId = cur?.id) {
  if (!cur || cur.id !== bookId) { if (!(await db.get('books', bookId))) { toast('That book was removed from the shelf'); return; } return openBook(bookId, { jump: l }); }
  if (cur.mode === 'orig') { cur.mode = 'book'; document.body.classList.remove('original'); modeLabel(); applyLayout(); }
  closePanels(); await renderChapter(clamp(l.c, 0, cur.chapters.length - 1), { offset: l.start, flash: [l.start, l.end] }, 1);
}
function buildMd(bookId, list, title) {
  const mine = list.filter(x => x.bookId === bookId); const when = (x) => (x.ct ? niceTitle(x.ct) + ', ' : '') + (cur && cur.id === bookId && x.c != null ? 'p. ' + pageOfAnn(x) : Math.round((x.bpct || 0) * 100) + '%');
  const quote = (t) => t.split('\n').map(s => '> ' + s).join('\n');
  const out = [`# ${title}`, cur?.meta?.author && cur.id === bookId ? `*${cur.meta.author}*` : '', `\nExported ${new Date().toLocaleDateString()} from Pagelantern.\n`];
  const notes = mine.filter(x => x.type === 'note').sort((a1, b1) => ordKey(a1) - ordKey(b1)), hls = mine.filter(x => x.type === 'hl').sort((a1, b1) => ordKey(a1) - ordKey(b1)), bm = mine.filter(x => x.type === 'bm').sort((a1, b1) => ordKey(a1) - ordKey(b1));
  if (notes.length) { out.push('## Notes\n'); for (const n of notes) { for (const l of n.links) out.push(quote(l.quote) + `\n> — *${when({ ...l, bookId })}*\n`); out.push((n.text || '*(no text)*') + '\n', '---\n'); } }
  if (hls.length) { out.push('## Highlights\n'); for (const x of hls) out.push(quote(x.quote) + `\n> — *${when(x)}* (${HLC[x.color].toLowerCase()})\n`); }
  if (bm.length) { out.push('## Bookmarks\n'); for (const x of bm) out.push(`- ${niceTitle(x.title || 'Bookmark')} (${Math.round((x.bpct || 0) * 100)}%)`); }
  return out.filter(s => s !== undefined).join('\n');
}
function exportMd(bookId = cur.id, list = anns, title = cur.meta.title) {
  const blob = new Blob([buildMd(bookId, list, title)], { type: 'text/markdown' }); const a1 = el('a', { href: URL.createObjectURL(blob), download: title.replace(/[^\w .-]+/g, '').trim().slice(0, 60) + ' - notes.md' });
  document.body.append(a1); a1.click(); setTimeout(() => { URL.revokeObjectURL(a1.href); a1.remove(); }, 500); toast('Notes exported');
}
/* --- all notes (every book) --- */
async function renderAll() {
  const q = $('#allSearch').value.trim().toLowerCase(); const [all, books] = [await db.allAnns(), await db.all('books')];
  const bk = new Map(books.map(b => [b.id, b])); const groups = new Map();
  for (const x of all) { if (x.type === 'bm' || !matchQ(x, q)) continue; if (!groups.has(x.bookId)) groups.set(x.bookId, []); groups.get(x.bookId).push(x); }
  const box = $('#allList'); box.replaceChildren();
  if (!groups.size) box.append(el('p', { class: 'empty muted', text: q ? 'Nothing matches.' : 'No notes or highlights yet. Select text while reading to start.' }));
  for (const [id, list] of groups) {
    const b = bk.get(id), t = b?.title || list[0].bt || 'Unknown book';
    const head = el('div', { class: 'ghead' }, el('h2', { text: t + (b ? '' : ' (removed)') }), el('span', { class: 'muted small', text: list.length + ' items' }));
    const ex = el('button', { class: 'btn small', text: 'Export' }); ex.addEventListener('click', () => exportMd(id, all, t)); head.append(ex);
    const sec = el('section', { class: 'group' }, head);
    list.sort((x, y) => ordKey(x) - ordKey(y)).forEach(x => {
      const c = x.type === 'note' ? (() => { const card = el('article', { class: 'ncard' }); if (x.text) { const d = el('div', { class: 'ntext' }); d.innerHTML = md(x.text); card.append(d); } if (x.links.length) card.append(chipsOf(x, id, false)); return card; })() : (() => { const card = el('article', { class: 'ncard hlcard' }, el('i', { class: 'hbar hl-' + x.color })); const qb = el('button', { class: 'hlq' }, el('span', { class: 'q', text: '“' + x.quote + '”' }), el('span', { class: 'w', text: whereOf(x) })); qb.addEventListener('click', () => goAnn(x, id)); card.append(qb); return card; })();
      sec.append(c);
    });
    box.append(sec);
  }
}
async function showAllNotes() { $('#library').hidden = true; $('#allnotes').hidden = false; await renderAll(); }
function hideAllNotes() { $('#allnotes').hidden = true; $('#library').hidden = false; }

/* ---------------- TOC + go to ---------------- */
const SMALL = new Set('a an and as at but by for in of on or the to with from nor'.split(' '));
function niceTitle(t) {   // "CHAPTER XIX. THAT ONE SHOULD..." -> "Chapter XIX. That one should..."
  if (!t || t !== t.toUpperCase() || !/[A-Z]{3}/.test(t)) return t;
  return t.toLowerCase().replace(/(^|[\s.:—–-]+)([a-zà-ÿ])([a-zà-ÿ']*)/g, (m, sep, c, rest, off) => { const w = c + rest; return sep + (off > 0 && SMALL.has(w) ? w : c.toUpperCase() + rest); }).replace(/\b([ivxlc]{2,6})\b/g, x => x.toUpperCase());
}
function buildToc() {
  const list = $('#tocList'); list.replaceChildren();
  const entries = cur.toc.length ? cur.toc : cur.chapters.map((c, i) => ({ label: c.title || 'Part ' + (i + 1), c: i, frag: '', depth: 0 }));
  cur._toc = entries;
  entries.forEach((t, i) => {
    const b = el('button', { 'data-i': String(i), style: `padding-left:${20 + t.depth * 16}px`, text: niceTitle(t.label) });
    b.addEventListener('click', () => { closePanels(); jumpTo(t.c, t.frag); });
    list.append(b);
  });
}
async function jumpTo(c, frag) {
  if (cur.mode === 'orig') { const p = cur.chapters[c]?.pages?.[0]; if (p) { origPage = p; return renderOrig(); } cur.mode = 'book'; document.body.classList.remove('original'); modeLabel(); applyLayout(); }
  await renderChapter(c, frag ? { frag } : { s: 0 });
}
function markToc() {
  if (!cur?._toc) return;
  let at = -1; cur._toc.forEach((t, i) => { if (t.c <= (cur.mode === 'orig' ? chapterOfPage(origPage) : pos.c)) at = i; });
  document.querySelectorAll('#tocList button').forEach((b, i) => b.classList.toggle('cur', i === at));
}
const chapterOfPage = (p) => { let c = 0; cur.chapters.forEach((x, i) => { if (x.pages && x.pages[0] <= p) c = i; }); return c; };
async function gotoPage() {
  const p = parseInt($('#gotoInput').value, 10); if (!p || !cur) return;
  closePanels();
  if (cur.mode === 'orig') { origPage = clamp(p, 1, origN); return renderOrig(); }
  await gotoGlobalSpread(Math.floor((clamp(p, 1, totalSpreads() * L.cols) - 1) / L.cols));
}

/* ---------------- panels ---------------- */
let panelOpener = null;
function openPanel(id) {
  const from = document.activeElement; closePanels(true); if (from && from !== document.body) panelOpener = from;
  closePop(); const p = $(id); p.hidden = false; $('#scrim').hidden = false;
  document.querySelectorAll('#topbar, #library, #allnotes, #discover, #reader, #bottombar').forEach(n => n.setAttribute('inert', ''));
  setTimeout(() => ((matchMedia('(pointer:coarse)').matches ? null : $('input,select,button:not([data-close])', p)) || p).focus?.(), 30);   // touch: focus the panel itself, or the on-screen keyboard jumps up over it
  if (id === '#tocPanel') { markToc(); p.scrollTop = 0; const n = $('#tocList .cur'); if (n && n.getBoundingClientRect().bottom > innerHeight - 24) n.scrollIntoView({ block: 'center' }); }   // short lists stay at the top, so "Go to page" is whole
}
function closePanels(keepFocus) {
  const was = panelOpen();
  document.querySelectorAll('.panel').forEach(p => p.hidden = true); $('#scrim').hidden = true;
  document.querySelectorAll('[inert]').forEach(n => n.removeAttribute('inert'));
  if (was && !keepFocus && panelOpener?.isConnected) { panelOpener.focus?.(); panelOpener = null; }
}
// keep Tab inside an open panel
addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !panelOpen()) return;
  const p = [...document.querySelectorAll('.panel')].find(x => !x.hidden); if (!p) return;
  const f = [...p.querySelectorAll('button,input,select,textarea,a[href],[tabindex]:not([tabindex="-1"])')].filter(x => !x.disabled && !x.hidden && x.offsetParent !== null);
  if (!f.length) { e.preventDefault(); return; }
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && (document.activeElement === first || document.activeElement === p)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
const panelOpen = () => !$('#scrim').hidden;

function renderThemeList() {
  const list = $('#themeList'); if (!list) return; list.replaceChildren();
  const active = document.documentElement.dataset.theme;
  for (const [k, t] of Object.entries(THEMES)) {
    const sw = el('i', { text: 'Aa', style: `background:${t.sw[0]};color:${t.sw[1]}` });
    const b = el('button', { class: 'theme', 'aria-pressed': String(k === active), title: t.label }, sw, el('span', { text: t.label }));
    b.addEventListener('click', () => { S.mode = t.dark ? 'dark' : 'light'; S[t.dark ? 'darkTheme' : 'lightTheme'] = k; saveSettings(); applyTheme(); });
    list.append(b);
  }
  $('#modeNote').textContent = S.mode === 'auto' ? 'Follows your system light/dark setting until you pick a theme or use the sun/moon button.' : `${isDark() ? 'Dark' : 'Light'} mode. Use the sun/moon button to switch.`;
}
function buildSettings() {
  const fl = $('#fontList');
  for (const [k, f] of Object.entries(FONTS)) {
    const b = el('button', { class: 'fontbtn', 'aria-pressed': String(k === S.font), style: `font-family:${f.css}` }, document.createTextNode(f.label), el('small', { text: f.note }));
    b.addEventListener('click', () => { S.font = k; saveSettings(); applyType(); fl.querySelectorAll('.fontbtn').forEach(x => x.setAttribute('aria-pressed', String(x === b))); relayoutSoon(); });
    fl.append(b);
  }
  const bind = (id, out, key, fmt) => { const r = $(id), o = $(out); r.value = S[key]; o.textContent = fmt(S[key]); r.addEventListener('input', () => { S[key] = parseFloat(r.value); o.textContent = fmt(S[key]); saveSettings(); applyType(); relayoutSoon(); }); };
  bind('#rSize', '#oSize', 'size', v => v + ' px'); bind('#rLh', '#oLh', 'lh', v => v.toFixed(2)); bind('#rMargin', '#oMargin', 'margin', v => v + ' px');
  const seg = $('#segPages'); const mark = () => seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === S.pages)));
  seg.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { S.pages = b.dataset.v; saveSettings(); mark(); relayoutSoon(); })); mark();
  const sfa = $('#segFancy'); const markF = () => sfa.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === S.fancy)));
  sfa.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { S.fancy = b.dataset.v; saveSettings(); applyType(); markF(); relayoutSoon(); })); markF();
  const sst = $('#segStyle'); const markS = () => sst.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === S.style)));
  sst.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { S.style = b.dataset.v; saveSettings(); applyStyle(); applyTheme(); markS(); relayoutSoon(); })); markS();
  $('#verText').textContent = 'v' + VERSION;
}
let rlT; const relayoutSoon = () => { clearTimeout(rlT); rlT = setTimeout(() => relayout(), 140); };

async function checkUpdate() {
  const msg = $('#updMsg'); msg.textContent = 'Checking…';
  if (window.readerApp) { // desktop app: signed updates through the app's own updater
    const btn = $('#btnUpdate');
    if (btn.dataset.restart) { window.readerApp.restart(); return; }
    if (btn.dataset.download) { downloadUpdate(); return; }
    try {
      const r = await window.readerApp.checkForUpdates(); msg.textContent = r.message;
      const d = desktopPill(r);
      if (r.state === 'ready') { btn.dataset.restart = '1'; btn.textContent = 'Restart to update'; showPill(d); }
      else if (r.state === 'available') { btn.dataset.download = '1'; btn.textContent = r.size ? `Download (${fmtSize(r.size)})` : 'Download'; showPill(d); }
    } catch { msg.textContent = 'Could not check. Are you online?'; }
    return;
  }
  try {
    const t = await (await fetch('js/version.js?' + Date.now(), { cache: 'no-store' })).text();
    const v = /VERSION\s*=\s*'([^']+)'/.exec(t)?.[1];
    msg.textContent = v && v !== VERSION ? `New version ${v} found. Reloading…` : `You are on the latest version (v${VERSION}). Refreshing files…`;
    const files = ['./', 'index.html', 'css/reader.css', 'css/fonts.css', 'js/app.js', 'js/db.js', 'js/library.js', 'js/epub.js', 'js/pdf.js', 'js/discover.js', 'js/sources.js', 'js/dict.js', 'js/narrator.js', 'js/narrator-split.js', 'js/narrator-queue.js', 'js/voice-cache.js', 'js/tts-worker.js', 'css/narrator.css', 'js/cloud.js', 'js/names.js', 'js/updatepill.js', 'js/version.js'];
    await Promise.all(files.map(f => fetch(f, { cache: 'reload' }).catch(() => {})));
    savePosNow(); await sleep(500); location.reload();
  } catch { msg.textContent = 'Could not check. Are you online?'; }
}

/* quiet update pill (v1.8.1): desktop = the app's signed updater; web = compare js/version.js. Silent when offline. */
let lastPill = null, dlBusy = false;
function showPill(d) {
  const b = $('#updPill'); if (!d || !d.show) return;
  lastPill = d; b.textContent = d.label; b.hidden = false; b.disabled = false;
  b.onclick = () => {
    if (!window.readerApp) { savePosNow(); location.reload(); return; }
    if (d.action === 'download') downloadUpdate(); else window.readerApp.restart();
  };
}
// Desktop step 2 (only after the user pressed Download): progress in the pill and in Settings, then "Restart to update".
async function downloadUpdate() {
  if (dlBusy) return; dlBusy = true; updateNote('');
  const pill = $('#updPill'), btn = $('#btnUpdate'), msg = $('#updMsg');
  const set = (t) => { pill.textContent = t; msg.textContent = t; };
  pill.disabled = true; btn.disabled = true; set(progressLabel(0));
  const off = window.readerApp.onProgress((p) => set(progressLabel(p)));
  let r; try { r = await window.readerApp.download(); } catch { r = { state: 'error', message: 'The update could not be downloaded. Try again later.' }; }
  off(); dlBusy = false; btn.disabled = false;
  if (r.state === 'ready') {
    delete btn.dataset.download; btn.dataset.restart = '1'; btn.textContent = 'Restart to update'; msg.textContent = r.message; showPill(desktopPill(r));
  } else { msg.textContent = r.message || 'The update could not be downloaded.'; updateNote(msg.textContent); if (lastPill) showPill(lastPill); }
}
if (window.readerApp) {
  if (features.updates) startWatcher({ first: 5000, every: 6 * 3600 * 1000, onPill: showPill, check: async () => { const r = await window.readerApp.checkForUpdates(); updateNote(refusal(r)); return desktopPill(r); } });
} else {
  startWatcher({ first: 5000, every: 30 * 60 * 1000, onPill: showPill, check: async () => {
    const r = await fetch('js/version.js?' + Date.now(), { cache: 'no-store' }); if (!r.ok) return { show: false };
    return webPill(VERSION, await r.text());
  } });
}
window.__showPill = showPill; // test hook: shows the pill with a fake update

/* ---------------- account & sync, settings ---------------- */
function fmtAgo(t) { if (!t) return 'never'; const s = Math.round((Date.now() - t) / 1000); return s < 45 ? 'just now' : s < 3600 ? Math.max(1, Math.round(s / 60)) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : new Date(t).toLocaleDateString(); }
let pending = 0, pendT = 0;
function topState() {
  if (!cloud.signedIn()) return 'out';
  if (cloud.state.offline || !navigator.onLine) return 'offline';
  if (cloud.state.error) return 'err';
  if (cloud.state.syncing || cloud.state.chip) return 'sync';
  if (pending > 0) return 'pending';
  return 'ok';
}
const TOPTXT = { out: 'Signed out. Sign in to sync.', ok: 'Synced', sync: 'Syncing…', pending: 'Changes waiting to sync', offline: 'Offline. Will sync when you are back online.', err: 'Sync problem' };
function renderCloud() {
  const s = cloud.status(), inn = cloud.signedIn(), st = topState();
  const bt = $('#btnCloud'); bt.dataset.state = st; const lbl = st === 'pending' ? `${pending} waiting to sync` : TOPTXT[st];
  bt.setAttribute('aria-label', 'Account and sync: ' + lbl); bt.title = 'Account and sync: ' + lbl;
  const cn = $('#cloudCnt'); cn.hidden = st !== 'pending'; cn.textContent = pending > 99 ? '99+' : pending;
  // popover
  $('#cpState').textContent = lbl; $('#cpLast').textContent = `Last sync: ${fmtAgo(s.lastSync)}`;
  $('#cpWait').textContent = pending ? `${pending} waiting` : 'Nothing waiting';
  $('#cpErr').textContent = cloud.state.error || ''; $('#cpErr').hidden = !cloud.state.error; $('#cpSync').disabled = !inn || cloud.state.syncing;
  // account panel
  $('#cloudOut').hidden = inn; $('#cloudIn').hidden = !inn;
  if (!$('#cDev').value) $('#cDev').value = cloud.deviceDefault;
  $('#cState').textContent = inn ? `Signed in as ${s.user} · ${s.device || 'this device'}` : '';
  $('#cPlan').textContent = inn && !cloud.isOwner() ? 'Free account. Notes, highlights, bookmarks, reading place and saved words sync. Books stay on each device.' : '';
  $('#setAcctState').textContent = inn ? `Signed in as ${s.user}.` : 'Not signed in. Create a free account to sync your notes between devices.'; $('#delBox').hidden = !(inn && !cloud.isOwner());
  const bits = [cloud.state.syncing ? 'Syncing…' : `Last sync: ${fmtAgo(s.lastSync)}`]; if (cloud.state.chip) bits.push(cloud.state.chip); if (pending) bits.push(`${pending} waiting`);
  $('#cSyncMsg').textContent = bits.join(' · ');
  $('#cErr').textContent = cloud.state.error || ''; $('#cErr').hidden = !cloud.state.error;
  const chip = $('#cloudChip'); if (chip) { chip.hidden = !cloud.state.chip; chip.textContent = '☁ ' + cloud.state.chip; }
  updateBadges(); if (!$('#library').hidden) libHint(shelfN);
  if (Date.now() - pendT > 800) { pendT = Date.now(); cloud.pendingCount().then(n => { if (n !== pending) { pending = n; renderCloud(); } }).catch(() => {}); }   // an unreadable library has its own screen
}
cloud.subscribe(renderCloud); setInterval(() => renderCloud(), 30000);
const closePop = () => { $('#cloudPop').hidden = true; $('#btnCloud').setAttribute('aria-expanded', 'false'); };
$('#btnCloud').addEventListener('click', () => {
  if (!cloud.signedIn()) return openAccount();
  const pp = $('#cloudPop'), open = pp.hidden; pp.hidden = !open; $('#btnCloud').setAttribute('aria-expanded', String(open)); if (open) renderCloud();
});
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.cloudwrap')) closePop(); });
$('#cloudPop').addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePop(); $('#btnCloud').focus(); e.stopPropagation(); } });
$('#cpSync').addEventListener('click', async () => { await cloud.sync(); renderShelf(); });
$('#cpOpen').addEventListener('click', () => { closePop(); openAccount(); });
function openAccount() { renderCloud(); openPanel('#acctPanel'); loadDevices(); }
$('#btnGear').addEventListener('click', () => openPanel('#setsPanel'));
/* sign in / create account / forgot password */
const AF = { in: '#cForm', up: '#cUpForm', fg: '#cForgotForm', check: '#cCheck' };
let pendingMail = '';
function acctView(v) {
  for (const [k, sel] of Object.entries(AF)) $(sel).hidden = k !== v;
  const tabs = v === 'in' || v === 'up'; $('.tabs[aria-label=Account]').hidden = !tabs; $('#cIntro').hidden = !tabs;
  $('#tabIn').setAttribute('aria-selected', String(v === 'in')); $('#tabUp').setAttribute('aria-selected', String(v === 'up')); $('#tabIn').tabIndex = v === 'in' ? 0 : -1; $('#tabUp').tabIndex = v === 'up' ? 0 : -1;
}
function checkEmail(kind, email) {
  pendingMail = email; $('#cCheckMsg').textContent = '';
  $('#cCheckH').textContent = 'Check your email';
  $('#cCheckP').textContent = kind === 'verify' ? `If ${email} can be used, we sent a link to confirm your account. Open it, then come back here and sign in. The link works for 1 hour.` : `If an account exists for ${email}, we sent a link to choose a new password. It works for 30 minutes.`;
  $('#btnResend').dataset.kind = kind; acctView('check'); $('#cCheckH').focus?.();
}
$('#tabIn').addEventListener('click', () => acctView('in')); $('#tabUp').addEventListener('click', () => acctView('up'));
$('.tabs[aria-label=Account]').addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const up = $('#tabIn').getAttribute('aria-selected') === 'true'; acctView(up ? 'up' : 'in'); (up ? $('#tabUp') : $('#tabIn')).focus(); } });
document.querySelectorAll('.pwshow').forEach(c => c.addEventListener('change', () => { $('#' + c.dataset.for).type = c.checked ? 'text' : 'password'; }));
const busyBtn = (b, on, txt) => { if (on) { b.dataset.t = b.textContent; b.textContent = txt; } else b.textContent = b.dataset.t || b.textContent; b.disabled = on; };
$('#cForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const u = $('#cUser').value.trim(), p = $('#cPass').value; if (!u || !p) { $('#cSignMsg').textContent = 'Type your email and password.'; return; }
  $('#cSignMsg').textContent = ''; busyBtn($('#btnCSign'), true, 'Signing in…');
  const r = await cloud.signIn(u, p, $('#cDev').value.trim() || cloud.deviceDefault);
  busyBtn($('#btnCSign'), false); $('#cPass').value = ''; $('#cSignMsg').textContent = r.ok ? '' : r.error;
  if (r.unverified) checkEmail('verify', u.toLowerCase());
  if (r.ok) { renderCloud(); toast('Signed in. Syncing…'); await cloud.sync(); renderShelf(); loadDevices(); }
});
$('#cUpForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const em = $('#uEmail').value.trim(), p = $('#uPass').value;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { $('#uMsg').textContent = 'Type a valid email address.'; $('#uEmail').focus(); return; }
  if (p.length < 10) { $('#uMsg').textContent = 'Use at least 10 characters for the password.'; $('#uPass').focus(); return; }
  $('#uMsg').textContent = ''; busyBtn($('#btnUp'), true, 'Creating…');
  const r = await cloud.signUp(em, p); busyBtn($('#btnUp'), false);
  if (!r.ok) { $('#uMsg').textContent = r.error; return; }
  $('#uPass').value = ''; $('#cUser').value = em; checkEmail('verify', em.toLowerCase());
});
$('#btnForgot').addEventListener('click', () => { $('#fEmail').value = $('#cUser').value.includes('@') ? $('#cUser').value.trim() : ''; $('#fMsg').textContent = ''; acctView('fg'); $('#fEmail').focus(); });
$('#btnFgBack').addEventListener('click', () => acctView('in'));
$('#cForgotForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const em = $('#fEmail').value.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { $('#fMsg').textContent = 'Type a valid email address.'; return; }
  busyBtn($('#btnFg'), true, 'Sending…'); const r = await cloud.mailAction('forgot', em); busyBtn($('#btnFg'), false);
  if (!r.ok) { $('#fMsg').textContent = r.error; return; }
  checkEmail('reset', em.toLowerCase());
});
$('#btnResend').addEventListener('click', async () => {
  const kind = $('#btnResend').dataset.kind; busyBtn($('#btnResend'), true, 'Sending…');
  const r = await cloud.mailAction(kind === 'verify' ? 'resend' : 'forgot', pendingMail); busyBtn($('#btnResend'), false);
  $('#cCheckMsg').textContent = r.ok ? 'Sent again. Check your spam folder too.' : r.error;
});
$('#btnCheckBack').addEventListener('click', () => acctView('in'));
$('#btnSetAcct').addEventListener('click', () => { closePanels(); openAccount(); });
$('#btnDel').addEventListener('click', async () => {
  const p = $('#delPw').value; if (!p) { $('#delMsg').textContent = 'Type your password to confirm.'; return; }
  if (!confirm('Delete your Pagelantern account?\n\nYour account and everything synced to it will be removed for good. Books and notes already on this device stay here.')) return;
  busyBtn($('#btnDel'), true, 'Deleting…'); const r = await cloud.deleteAccount(p); busyBtn($('#btnDel'), false); $('#delPw').value = '';
  $('#delMsg').textContent = r.ok ? '' : r.error; if (r.ok) { toast('Your account was deleted.'); renderCloud(); renderShelf(); }
});
$('#btnCSync').addEventListener('click', async () => { await cloud.sync(); renderShelf(); renderCloud(); toast(cloud.state.error || 'Synced'); });
$('#btnCOut').addEventListener('click', async () => { if (confirm('Sign out of the cloud shelf on this device?\n\nBooks already here stay here.')) { await cloud.signOut(); renderCloud(); renderShelf(); } });
async function loadDevices() {
  const box = $('#cDevices'); box.replaceChildren(); $('#cUsage').textContent = ''; if (!cloud.signedIn()) return;
  const d = await cloud.devices(); if (!d) return;
  for (const x of d.devices) {
    const b = el('button', { class: 'btn small', type: 'button' }, document.createTextNode(x.id === d.me ? 'Sign out here' : 'Remove'), el('span', { class: 'sr-only', text: ' ' + x.name }));
    b.addEventListener('click', async () => { if (!confirm(x.id === d.me ? 'Sign out of the cloud shelf on this device?' : `Remove "${x.name}"? It will need to sign in again.`)) return; if (x.id === d.me) { await cloud.signOut(); renderCloud(); renderShelf(); } else { await cloud.revoke(x.id); loadDevices(); } });
    box.append(el('div', { class: 'devrow' }, el('div', {}, el('b', { text: x.name + (x.id === d.me ? ' (this device)' : '') }), el('small', { class: 'muted', text: 'Last seen ' + fmtAgo(x.last_used * 1000) })), b));
  }
  const inf = await cloud.serverInfo();
  if (inf && inf.plan === 'free') $('#cUsage').textContent = `${inf.items} of ${inf.max_items} synced items · ${(inf.used / 1048576).toFixed(1)} of ${inf.max_bytes / 1048576} MB used`;
  else if (inf) $('#cUsage').textContent = `${inf.books} book${inf.books === 1 ? '' : 's'} · ${(inf.used / 1048576).toFixed(1)} MB stored in the cloud`;
}
// sync: on open, every 2 minutes, when the connection comes back, and when this tab becomes visible again
const syncSoon = () => { if (cloud.signedIn() && document.visibilityState !== 'hidden') cloud.sync().then(() => { if (!$('#library').hidden) renderShelf(); }); };
setInterval(syncSoon, 120000); addEventListener('online', () => { renderCloud(); syncSoon(); }); addEventListener('offline', renderCloud); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncSoon(); });
$('#btnExportAll').addEventListener('click', async () => {
  const [all, books] = [await db.allAnns(), await db.all('books')]; const titles = new Map(books.map(b => [b.id, b.title]));
  const ids = [...new Set(all.map(x => x.bookId))]; if (!ids.length) return toast('No notes or highlights to export yet');
  const parts = ids.map(id => buildMd(id, all, titles.get(id) || all.find(x => x.bookId === id)?.bt || 'Book'));
  const blob = new Blob([parts.join('\n\n---\n\n')], { type: 'text/markdown' }); const l = el('a', { href: URL.createObjectURL(blob), download: 'Pagelantern - all notes.md' });
  document.body.append(l); l.click(); setTimeout(() => { URL.revokeObjectURL(l.href); l.remove(); }, 500); toast('All notes exported');
});

/* ---------------- idle / input ---------------- */
let idleT, overBar = false;
function wake() { document.body.classList.remove('idle'); clearTimeout(idleT); if (!document.body.classList.contains('reading')) return; idleT = setTimeout(() => { if (!overBar && !panelOpen()) document.body.classList.add('idle'); }, 2800); }
['mousemove', 'mousedown', 'touchstart', 'keydown'].forEach(ev => window.addEventListener(ev, wake, { passive: true }));
document.querySelectorAll('.bar').forEach(b => { b.addEventListener('mouseenter', () => overBar = true); b.addEventListener('mouseleave', () => { overBar = false; wake(); }); });

addEventListener('keydown', (e) => {
  if (e.target.matches?.('input[type=number]')) { if (e.key === 'Enter') gotoPage(); if (e.key !== 'Escape') return; }
  if (e.key === 'Escape') { if (!$('#cloudPop').hidden) { closePop(); $('#btnCloud').focus(); return; } closePanels(); hidePop(); return; }
  if (!cur || panelOpen() || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (k === 'ArrowRight' || k === 'PageDown' || (k === ' ' && !e.shiftKey) || k === 'ArrowDown') { e.preventDefault(); turn(1); }
  else if (k === 'ArrowLeft' || k === 'PageUp' || (k === ' ' && e.shiftKey) || k === 'ArrowUp') { e.preventDefault(); turn(-1); }
  else if ((k === 'n' || k === 'N') && !e.shiftKey && narr && !e.target.closest?.('input,textarea,select,[contenteditable]')) { e.preventDefault(); narr.toggle(); }
  else if (k === 'Home') { e.preventDefault(); seekFraction(0); }
  else if (k === 'End') { e.preventDefault(); seekFraction(1); }
});
let wheelAcc = 0, wheelAt = 0;
stage.addEventListener('wheel', (e) => {
  if (!cur || panelOpen()) return; e.preventDefault();
  wheelAcc += e.deltaY || e.deltaX; const now = performance.now();
  if (Math.abs(wheelAcc) > 30 && now - wheelAt > 420) { turn(wheelAcc > 0 ? 1 : -1); wheelAt = now; wheelAcc = 0; }
  else if (now - wheelAt > 420 && Math.abs(wheelAcc) > 0) { clearTimeout(wheelAcc._t); }
}, { passive: false });
$('#edgeL').addEventListener('click', () => turn(-1)); $('#edgeR').addEventListener('click', () => turn(1));
let tx = null; book.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; }, { passive: true });
book.addEventListener('touchend', (e) => { if (tx == null) return; const dx = e.changedTouches[0].clientX - tx; tx = null; if (Math.abs(dx) > 50) turn(dx < 0 ? 1 : -1); });
flow.addEventListener('click', async (e) => {
  const a = e.target.closest?.('a[data-int]'); if (!a) return; e.preventDefault(); e.stopPropagation();
  const r = cur.files?.resolveInternal?.(a.dataset.int); if (r && r.c !== undefined) renderChapter(r.c, r.frag ? { frag: r.frag } : { s: 0 }, 1);
});
slider.addEventListener('input', () => { dragging = true; $('#progRight').textContent = Math.round(slider.value / 10) + '%'; });
slider.addEventListener('change', async () => { dragging = false; await seekFraction(slider.value / 1000); });

$('#btnLibrary').addEventListener('click', showLibrary);
$('#btnToc').addEventListener('click', () => openPanel('#tocPanel'));
$('#btnSettings').addEventListener('click', () => openPanel('#setPanel'));
$('#btnMode').addEventListener('click', switchMode);
$('#btnMark').addEventListener('click', toggleMark);
$('#btnNotes').addEventListener('click', () => openNotes());
$('#btnNewNote').addEventListener('click', () => newNote([]));
$('#btnExport').addEventListener('click', () => exportMd());
$('#nSearch').addEventListener('input', (e) => { nQuery = e.target.value; renderNotes(); });
$('#nSort').addEventListener('change', (e) => { nSort = e.target.value; renderNotes(); });
document.querySelectorAll('#notesPanel [data-tab]').forEach(t => t.addEventListener('click', () => { nTab = t.dataset.tab; editing = null; renderNotes(); }));
const discover = initDiscover({ importFile, toast, busy, onClose: () => { $('#discover').hidden = true; $('#library').hidden = false; renderShelf(); } });
$('#btnDiscover').addEventListener('click', () => { $('#library').hidden = true; $('#discover').hidden = false; $('#discover').scrollTop = 0; discover.show(); });
$('#btnGbBack').addEventListener('click', () => { discover.closeDetail(); $('#discover').hidden = true; $('#library').hidden = false; renderShelf(); });
$('#btnSample').addEventListener('click', async () => { try { const r = await fetch('sample/pagelantern-sample.epub'); if (!r.ok) throw new Error('missing'); await importFile(new File([await r.blob()], 'pagelantern-sample.epub', { type: 'application/epub+zip' })); } catch { toast('The sample book is not included in this copy.'); } });
$('#btnAllNotes').addEventListener('click', showAllNotes); $('#btnBackShelf').addEventListener('click', hideAllNotes); $('#allSearch').addEventListener('input', renderAll);
$('#curl').addEventListener('click', () => turn(1));
$('#btnTheme').addEventListener('click', () => { S.mode = isDark() ? 'light' : 'dark'; saveSettings(); applyTheme(); });
$('#btnUpdate').addEventListener('click', checkUpdate);
$('#gotoBtn').addEventListener('click', gotoPage);
$('#scrim').addEventListener('click', closePanels);
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closePanels));
addEventListener('resize', relayoutSoon); new ResizeObserver(relayoutSoon).observe(stage);   // the stage also shrinks when an update notice adds a row
{ // phones: the top bar gets a background once books pass under it
  const libs = [...document.querySelectorAll('.library')], mark = () => document.body.classList.toggle('scrolled', libs.some(l => !l.hidden && l.scrollTop > 8));
  libs.forEach(l => { l.addEventListener('scroll', mark, { passive: true }); new MutationObserver(() => requestAnimationFrame(mark)).observe(l, { attributes: true, attributeFilter: ['hidden'] }); });
}

/* drop / choose files */
const fileInput = $('#fileInput');
fileInput.addEventListener('change', async () => { const fs = [...fileInput.files]; fileInput.value = ''; for (const f of fs) await importFile(f); });
let dragDepth = 0;
addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', async (e) => { e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging'); for (const f of [...(e.dataTransfer?.files || [])]) await importFile(f); });

/* desktop app: "Open with Reader" files arrive from the app */
window.readerApp?.onOpenFile?.(async ({ name, data }) => { await importFile(new File([data], name)); });

/* ---------------- boot ---------------- */
applyStyle(); initTextures(); applyTheme(); applyType(); buildSettings();
document.body.classList.add('view-library'); $('#bottombar').hidden = true;
(async () => {
  renderBorrow(); await renderShelf(); renderCloud();
  if (document.documentElement.dataset.library) return;
  syncSoon();
  const last = localStorage.getItem('reader.last');
  if (last && await db.get('books', last).catch(() => null)) await openBook(last);
})();
window.__reader = { cloud, get anns() { return anns; }, openNotes, showAllNotes,  get spreads() { return spreads; }, get words() { return words; }, get cur() { return cur; }, pos, get L() { return L; }, S, turn, VERSION };
