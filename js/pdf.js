// PDF support: pdf.js (vendored). Book mode = clean text reflow; Original mode = real pages.
export const PARSER_VERSION = 6;
let lib;
async function pdfjs() {
  if (lib) return lib;
  lib = await import('../vendor/pdf.min.mjs');
  lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  return lib;
}
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

async function pageLines(page) {
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const items = tc.items.filter(it => 'str' in it && it.str !== '' && it.transform).map(it => ({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.abs(it.transform[3]) || it.height || 10 }));
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const L = lines.find(l => Math.abs(l.y - it.y) < Math.max(2, Math.min(l.h, it.h) * 0.45));
    if (L) { L.items.push(it); L.h = Math.max(L.h, it.h); } else lines.push({ y: it.y, h: it.h, items: [it] });
  }
  lines.sort((a, b) => b.y - a.y);
  for (const L of lines) {
    L.items.sort((a, b) => a.x - b.x);
    let t = '', end = null;
    for (const it of L.items) {
      if (end !== null && it.x - end > it.h * 0.18 && !t.endsWith(' ') && !it.s.startsWith(' ')) t += ' ';
      t += it.s; end = it.x + it.w;
    }
    L.text = t.replace(/\s+/g, ' ').trim(); L.x0 = L.items[0].x; L.x1 = end;
  }
  return { lines: lines.filter(l => l.text), width: vp.width, height: vp.height };
}
const norm = t => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const isPageNo = t => /^[-–—\s]*((page|p\.?)\s*)?(\d{1,5}|[ivxlc]{1,7})([-–—\s]*(of|\/)\s*\d+)?[-–—\s]*$/i.test(t);

export async function openPdf(blob, { onProgress, cached } = {}) {
  const P = await pdfjs();
  const data = new Uint8Array(await blob.arrayBuffer());
  const loading = P.getDocument({ data, isEvalSupported: false });
  const pdf = await loading.promise;
  const n = pdf.numPages;
  let info = {}; try { info = (await pdf.getMetadata()).info || {}; } catch {}

  async function parse() {
    const pages = [];
    for (let i = 1; i <= n; i++) {
      const pg = await pdf.getPage(i); pages.push(await pageLines(pg)); pg.cleanup();
      if (i % 5 === 0 || i === n) onProgress?.(i, n);
    }
    // running headers / footers: repeated (digit-normalised) text in the top or bottom 2 lines
    const cnt = new Map();
    const edgeKeys = (pgi) => { const L = pages[pgi].lines; return [...L.slice(0, 2), ...L.slice(-2)].map(l => norm(l.text)); };
    pages.forEach((_, i) => { for (const k of new Set(edgeKeys(i))) cnt.set(k, (cnt.get(k) || 0) + 1); });
    const need = Math.max(3, Math.ceil(n * 0.25));
    const repeated = new Set([...cnt].filter(([k, c]) => c >= need && k.length < 120).map(([k]) => k));
    const sizes = [], widths = [];
    pages.forEach(p => p.lines.forEach(l => { sizes.push(l.h); widths.push(l.x1 - l.x0); }));
    const body = median(sizes) || 11, medW = median(widths) || 300;
    const chars = pages.map(p => p.lines.reduce((a, l) => a + l.text.length, 0));
    const sampled = chars.slice(0, Math.min(n, 12));
    const avgChars = sampled.reduce((a, b) => a + b, 0) / Math.max(1, sampled.length);

    const parts = []; // {page, kind:'h'|'p', text, big}
    let para = null;
    const flush = () => { if (para) { parts.push(para); para = null; } };
    pages.forEach((pg, pi) => {
      let L = pg.lines.map((l, i) => ({ ...l, i }));
      L = L.filter((l, idx) => {
        const edge = idx < 2 || idx >= L.length - 2;
        if (edge && (repeated.has(norm(l.text)) || isPageNo(l.text))) return false;
        return true;
      });
      if (!L.length) return;
      const left = Math.min(...L.map(l => l.x0)), right = Math.max(...L.map(l => l.x1));
      const gaps = []; for (let i = 1; i < L.length; i++) gaps.push(L[i - 1].y - L[i].y);
      const lh = median(gaps.filter(g => g > 0)) || body * 1.3;
      L.forEach((l, i) => {
        const big = l.h >= body * 1.3 && l.text.length < 90;
        const gap = i ? L[i - 1].y - l.y : 0;
        if (big) {
          if (para && para.kind === 'h' && para.big === Math.round(l.h) && gap < lh * 1.6) { para.text += ' ' + l.text; return; }
          flush(); para = { page: pi + 1, kind: 'h', text: l.text, big: Math.round(l.h), size: l.h }; return;
        }
        if (para && para.kind === 'h') flush();
        const prev = para;
        const startNew = !prev || (i > 0 && gap > lh * 1.55)
          || (l.x0 > left + body * 1.1 && /[.!?:"”’)]$/.test(prev.text.trim()) && i > 0)
          || (i > 0 && (L[i - 1].x1 - L[i - 1].x0) < medW * 0.6)
          || (i > 0 && /^[A-Z][A-Za-z .'’\-]{0,28}:(\s|$)/.test(l.text));
        if (startNew) { flush(); para = { page: pi + 1, kind: 'p', text: l.text }; return; }
        if (/[A-Za-z]-$/.test(prev.text) && /^[a-z]/.test(l.text)) prev.text = prev.text.slice(0, -1) + l.text;
        else prev.text += ' ' + l.text;
      });
    });
    flush();

    // chapters: outline if usable, else big headings, else page chunks
    let marks = []; // {page, title}
    try {
      const out = await pdf.getOutline();
      if (out?.length) for (const o of out) {
        let d = o.dest; if (typeof d === 'string') d = await pdf.getDestination(d);
        if (Array.isArray(d)) { const idx = await pdf.getPageIndex(d[0]); marks.push({ page: idx + 1, title: (o.title || '').trim() }); }
      }
    } catch {}
    marks = marks.filter(m => m.title).sort((a, b) => a.page - b.page);
    if (marks.length < 2) {
      marks = [];
      const hs = parts.filter(p => p.kind === 'h' && p.size >= body * 1.45);
      const maxSize = Math.max(0, ...hs.map(h => h.size));
      const top = hs.filter(h => h.size >= maxSize * 0.8);
      if (top.length >= 3 && top.length <= 400) marks = top.map(h => ({ page: h.page, title: h.text, part: h }));
    }
    const chapters = []; let toc = [];
    const esc2 = esc;
    const render = (arr) => arr.map(p => p.kind === 'h' ? `<h${p.size >= body * 1.8 ? 2 : 3}>${esc2(p.text)}</h${p.size >= body * 1.8 ? 2 : 3}>` : (/^[A-Z][A-Za-z .'’\-]{0,28}:(\s|$)/.test(p.text) && p.text.length < 160 ? `<p class="lbl">${esc2(p.text)}</p>` : `<p>${esc2(p.text)}</p>`)).join('\n');
    if (marks.length >= 2) {
      // cut by the heading part (precise) or by page (outline); tiny segments merge into the next one
      let cuts = marks.map((m, mi) => ({ i: m.part ? parts.indexOf(m.part) : parts.findIndex(p => p.page >= m.page), title: m.title })).filter(x => x.i >= 0);
      if (!cuts.length || cuts[0].i > 0) cuts.unshift({ i: 0, title: 'Beginning' });
      const chars = (a, e) => parts.slice(a, e).filter(p => p.kind === 'p').reduce((t, p) => t + p.text.length, 0);
      for (let k = 0; k < cuts.length - 1;) {
        if (chars(cuts[k].i, cuts[k + 1].i) < 500) { if (cuts[k].title !== 'Beginning' && cuts[k + 1].title && cuts[k].title.length + cuts[k + 1].title.length < 140) cuts[k].title += ' · ' + cuts[k + 1].title; cuts.splice(k + 1, 1); } else k++;
      }
      cuts.forEach((cu, k) => {
        const e = k + 1 < cuts.length ? cuts[k + 1].i : parts.length; const arr = parts.slice(cu.i, e); if (!arr.length) return;
        chapters.push({ title: cu.title || `Section ${k + 1}`, html: render(arr), weight: arr.reduce((t, p) => t + p.text.length, 0), pages: [arr[0].page, arr[arr.length - 1].page] });
      });
    } else {
      const per = 8;
      for (let a = 0; a < parts.length;) {
        const startPage = parts[a].page; let b = a; while (b < parts.length && parts[b].page < startPage + per) b++;
        const arr = parts.slice(a, b);
        chapters.push({ title: `Pages ${startPage}–${arr[arr.length - 1].page}`, html: render(arr), weight: arr.reduce((x, p) => x + p.text.length, 0), pages: [startPage, arr[arr.length - 1].page] }); a = b;
      }
    }
    if (!chapters.length) chapters.push({ title: 'Text', html: '<p>No readable text was found in this PDF. Try Original mode.</p>', weight: 40, pages: [1, n] });
    toc = chapters.map((c, i) => ({ label: c.title, c: i, frag: '', depth: 0 }));
    return { v: PARSER_VERSION, chapters, toc, avgChars, n };
  }

  let parsed = cached && cached.v === PARSER_VERSION && cached.n === n ? cached : null;
  if (!parsed) parsed = await parse();
  const chapters = parsed.chapters.map(c => ({ ...c, load: async () => ({ html: c.html, title: c.title }) }));

  async function cover(maxW = 240) {
    const pg = await pdf.getPage(1); const v0 = pg.getViewport({ scale: 1 }); const sc = maxW / v0.width;
    const cv = document.createElement('canvas'); const vp = pg.getViewport({ scale: sc }); cv.width = vp.width; cv.height = vp.height;
    await pg.render({ canvasContext: cv.getContext('2d'), canvas: cv, viewport: vp }).promise; pg.cleanup();
    return cv.toDataURL('image/jpeg', .8);
  }
  let task = null;
  async function renderPage(num, canvas, boxW, boxH) {
    if (task) { try { task.cancel(); } catch {} }
    const pg = await pdf.getPage(num); const v0 = pg.getViewport({ scale: 1 });
    const sc = Math.min(boxW / v0.width, boxH / v0.height); const dpr = Math.min(2, window.devicePixelRatio || 1);
    const vp = pg.getViewport({ scale: sc * dpr });
    canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
    canvas.style.width = Math.floor(vp.width / dpr) + 'px'; canvas.style.height = Math.floor(vp.height / dpr) + 'px';
    const t = pg.render({ canvasContext: canvas.getContext('2d'), canvas, viewport: vp }); task = t;
    try { await t.promise; } catch (e) { if (e?.name !== 'RenderingCancelledException') throw e; } finally { pg.cleanup(); }
  }
  let title = (info.Title || '').trim(); if (/^(about:blank|untitled|microsoft word)/i.test(title) || title.length < 2) title = '';
  return {
    kind: 'pdf', meta: { title, author: (info.Author || '').trim(), lang: 'en' }, numPages: n,
    chapters, toc: parsed.toc, parsed, scanned: parsed.avgChars < 90, cover, renderPage, dispose() { try { loading.destroy(); } catch {} },
  };
}
