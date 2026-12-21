import { cleanAuthor } from './names.js';
import { SRC, SRC_ORDER, parseIa, parseWs, mergeResults, licenceLine, sourceLink, sniff } from './sources.js';
// Discover: browse Project Gutenberg (official OPDS catalog) and search it together with the Internet Archive and Wikisource (v1.6.0). Free, public-domain books only.
// Polite by design: only on user action, one request at a time, lists cached ~24 h, covers kept in memory.
// Transport: desktop app -> window.readerApp.gutenberg(path) (main process, allowlisted); web -> same-origin proxy gb/<path>.
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); } kids.forEach(k => e.append(k)); return e; };

const DAY = 86400000;
const SHELVES = [
  { key: 'top', label: 'Top 100', q: '?sort_order=downloads', cap: 100 },
  { key: 'phil', label: 'Philosophy', q: '?query=s.philosophy&sort_order=downloads' },
  { key: 'strat', label: 'Strategy & History', q: '?query=s.military&sort_order=downloads' },
  { key: 'adv', label: 'Adventure', q: '?query=s.adventure&sort_order=downloads' },
  { key: 'sf', label: 'Science fiction', q: '?query=s.science+fiction&sort_order=downloads' },
  { key: 'self', label: 'Self-improvement', q: '?query=s.conduct+of+life&sort_order=downloads' },
];

const chains = {};                                    // one request at a time per source (they run side by side)
const queue = (key, fn) => { const c = chains[key] || Promise.resolve(); const r = c.then(fn, fn); chains[key] = r.catch(() => {}); return r; };
const NAME = { gb: 'Project Gutenberg', ia: 'the Internet Archive', ws: 'Wikisource' };
async function gbBlob(path) {
  return queue('gb', async () => {
    if (window.readerApp?.gutenberg) {
      const r = await window.readerApp.gutenberg(path);
      if (!r || !r.ok) throw new Error(r?.error || 'Could not reach Project Gutenberg');
      return new Blob([r.data], { type: r.type || '' });
    }
    const res = await fetch('gb' + path, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(res.status === 404 ? 'Not found on Project Gutenberg' : 'Project Gutenberg did not answer (' + res.status + ')');
    return res.blob();
  });
}
// Internet Archive + Wikisource: same idea, through the allowlisted lib bridge (desktop IPC) or proxy (web).
async function libBlob(key, path) {
  return queue(key, async () => {
    if (window.readerApp) {
      if (!window.readerApp.lib) throw new Error('This source needs the latest Reader app');
      const r = await window.readerApp.lib(key, path);
      if (!r || !r.ok) throw new Error(r?.error || 'Could not reach ' + NAME[key]);
      return new Blob([r.data], { type: r.type || '' });
    }
    const res = await fetch('lib/' + key + path, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(res.status === 403 ? 'That book is not free to download' : res.status === 404 ? 'Not found on ' + NAME[key] : NAME[key] + ' did not answer (' + res.status + ')');
    return res.blob();
  });
}
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error((what || 'The source') + ' took too long')), ms))]);
const wsPath = (title) => '/epub?page=' + encodeURIComponent(String(title).replace(/ /g, '_')).replace(/[!*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const SRC_TIMEOUT = 15000;
async function cachedJson(ck, make) {
  try { const c = JSON.parse(localStorage.getItem(ck) || 'null'); if (c && Date.now() - c.t < DAY) return c.d; } catch {}
  const d = await make();
  try { localStorage.setItem(ck, JSON.stringify({ t: Date.now(), d })); } catch {}
  return d;
}
const libQ = (q) => encodeURIComponent(q.normalize('NFKC').replace(/[^\p{L}\p{N} .'\-]/gu, ' ').replace(/\s+/g, ' ').trim()).replace(/'/g, '%27');
const iaSearch = (q, page) => cachedJson(`reader.ia.${page}.${q}`, async () => parseIa(JSON.parse(await (await libBlob('ia', `/search?q=${libQ(q)}&page=${page}`)).text())));
const wsSearch = (q) => cachedJson('reader.ws.' + q, async () => parseWs(JSON.parse(await (await libBlob('ws', `/search?q=${libQ(q)}`)).text())));
const parseXml = (t) => new DOMParser().parseFromString(t, 'application/xml');
const txt = (n, tag) => (n.getElementsByTagName(tag)[0]?.textContent || '').trim();

/* ---- catalogue pages (cached 24 h in localStorage, thumbnails stripped) ---- */
async function listPage(path) {
  const ck = 'reader.gb.' + path;
  try { const c = JSON.parse(localStorage.getItem(ck) || 'null'); if (c && Date.now() - c.t < DAY) return c.d; } catch {}
  const doc = parseXml(await (await gbBlob(path)).text());
  const items = [];
  for (const e of doc.getElementsByTagName('entry')) {
    const href = [...e.getElementsByTagName('link')].map(l => l.getAttribute('href') || '').find(h => /^\/ebooks\/\d+\.opds$/.test(h));
    if (!href) continue;                              // skips "Authors" / "Subjects" helper entries
    items.push({ src: 'gb', id: href.match(/\d+/)[0], title: txt(e, 'title'), author: cleanAuthor(txt(e, 'content')) });
  }
  const next = [...doc.getElementsByTagName('link')].find(l => l.getAttribute('rel') === 'next')?.getAttribute('href') || null;
  const d = { items, next: next && /^\/ebooks\/search\.opds\//.test(next) ? next : null };
  try { localStorage.setItem(ck, JSON.stringify({ t: Date.now(), d })); } catch {}
  return d;
}
const covers = new Map();                             // "src:id" -> object URL (or '' when none)
const ck = (it) => it.src + ':' + it.id;
async function coverUrl(it) {
  const k = ck(it);
  if (covers.has(k)) return covers.get(k);
  let u = '';
  try {
    if (it.src === 'gb') u = URL.createObjectURL(await gbBlob(`/cache/epub/${it.id}/pg${it.id}.cover.medium.jpg`));
    else if (it.src === 'ia') u = URL.createObjectURL(await withTimeout(libBlob('ia', `/img/${it.id}`), SRC_TIMEOUT, 'Cover'));
  } catch {}
  covers.set(k, u); return u;
}
async function detail(id) {
  const ck = 'reader.gb.d.' + id;
  try { const c = JSON.parse(localStorage.getItem(ck) || 'null'); if (c && Date.now() - c.t < DAY) return c.d; } catch {}
  const doc = parseXml(await (await gbBlob(`/ebooks/${id}.opds`)).text());
  const e = doc.getElementsByTagName('entry')[0]; const c = e.getElementsByTagName('content')[0]?.textContent || '';
  const pick = (re) => (re.exec(c)?.[1] || '').replace(/\s+/g, ' ').trim();
  const d = { id, title: txt(e, 'title'), author: cleanAuthor(txt(e.getElementsByTagName('author')[0] || e, 'name')),
    summary: pick(/Summary:\s*([\s\S]*?)\s*(?:Reading Level:|Author:)/).replace(/\s*\(This is an automatically generated summary\.\)/, ''),
    downloads: parseInt(pick(/Downloads:\s*(\d+)/), 10) || 0, lang: pick(/Language:\s*([^\n]+?)\s*(?:Subject:|LoCC:|$)/) || txt(e, 'dcterms:language'),
    subjects: [...c.matchAll(/Subject:\s*([^\n<]+?)(?=\s*Subject:|\s*LoCC:|\s*Category:|$)/g)].map(m => m[1].trim()).slice(0, 4) };
  try { localStorage.setItem(ck, JSON.stringify({ t: Date.now(), d })); } catch {}
  return d;
}


/* ---- UI ---- */
export function initDiscover({ importFile, toast, busy, onClose }) {
  const root = $('#discover'), grid = $('#gbGrid'), status = $('#gbStatus'), more = $('#gbMore'), tabs = $('#gbTabs'), box = $('#gbQuery'), dlg = $('#gbDetail'), srcBar = $('#gbSrc');
  let cur = { key: 'top', gen: 0, lists: {}, next: {}, filter: 'all', search: false, rank: false, cap: null, notes: [] };
  const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => es.forEach(en => { if (en.isIntersecting) { io.unobserve(en.target); fillCover(en.target); } }), { rootMargin: '200px' }) : null;
  const itemOf = new WeakMap();
  async function fillCover(boxEl) {
    const it = itemOf.get(boxEl); if (!it) return;
    const u = await coverUrl(it);
    if (u && boxEl.isConnected) { boxEl.classList.remove('gen'); boxEl.replaceChildren(el('img', { src: u, alt: '', loading: 'lazy' })); }
  }
  function badge(it) { return el('span', { class: 'gbsrc gbsrc-' + it.src, text: SRC[it.src].name }); }
  function card(it, rank) {
    const sub = it.author || (it.year ? String(it.year) : '');
    const cov = el('div', { class: 'cover gen' }, el('b', { text: it.title }), el('i', { text: sub }));
    itemOf.set(cov, it);
    const c = el('div', { class: 'card', tabindex: '0', role: 'button', 'aria-label': `${it.title}${it.author ? ' by ' + it.author : ''}, from ${SRC[it.src].name}` }, cov,
      el('div', { class: 't', text: it.title }), el('div', { class: 'a', text: sub }), badge(it), ...(rank ? [el('div', { class: 'pc', text: '#' + rank + ' most downloaded' })] : []));
    c.addEventListener('click', () => open(it)); c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(it); } });
    if (it.src !== 'ws') { if (io) io.observe(cov); else fillCover(cov); }
    return c;
  }
  function render() {
    const merged = mergeResults(cur.lists);
    const count = { all: merged.length }; for (const k of SRC_ORDER) count[k] = merged.filter(m => m.src === k || m.alsoOn?.includes(k)).length;
    const shown = cur.filter === 'all' ? merged : merged.filter(m => m.src === cur.filter || m.alsoOn?.includes(cur.filter));
    grid.replaceChildren(...(cur.cap ? shown.slice(0, cur.cap) : shown).map((it, i) => card(it, cur.rank ? i + 1 : 0)));
    srcBar.hidden = !cur.search;
    srcBar.querySelectorAll('button').forEach(b => { const k = b.dataset.s; b.setAttribute('aria-pressed', String(k === cur.filter)); b.querySelector('.n').textContent = String(count[k] ?? 0); });
    return shown.length;
  }
  function settle() {
    const left = Object.values(cur.pend).filter(Boolean).length;
    const n = render();
    more.hidden = !(cur.next.gb || cur.next.ia);
    const notes = cur.notes.join(' ');
    status.textContent = left ? 'Searching…' : n ? notes : ('No books found. Try another word. ' + notes).trim();
  }
  async function fromSource(k, gen, fn) {
    cur.pend[k] = true;
    try { const r = await withTimeout(fn(), SRC_TIMEOUT + 15000, NAME[k]); if (gen !== cur.gen) return; cur.lists[k] = (cur.lists[k] || []).concat(r.items); cur.next[k] = r.next ?? null; }
    catch (e) { if (gen !== cur.gen) return; cur.notes.push(NAME[k][0].toUpperCase() + NAME[k].slice(1) + ' did not answer.'); }
    finally { if (gen === cur.gen) { cur.pend[k] = false; settle(); } }
  }
  const gbSource = (path) => async () => { const d = await listPage(path); return { items: d.items.map(i => ({ ...i, src: 'gb' })), next: d.next }; };
  const iaSource = (q, page) => async () => { const items = await iaSearch(q, page); return { items, next: items.length >= 20 ? page + 1 : null }; };
  const wsSource = (q) => async () => ({ items: await wsSearch(q), next: null });
  function go(key, q, label) {
    const sh = SHELVES.find(s => s.key === key);
    cur = { key, gen: cur.gen + 1, lists: {}, next: {}, pend: {}, notes: [], filter: 'all', search: key === 'search', cap: sh?.cap || null, rank: key === 'top', q };
    tabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.k === key)));
    grid.replaceChildren(); more.hidden = true; status.textContent = 'Searching…'; srcBar.hidden = !cur.search; $('#gbHead').textContent = label || sh?.label || '';
    const gen = cur.gen;
    if (sh) fromSource('gb', gen, gbSource('/ebooks/search.opds/' + sh.q));
    else {
      fromSource('gb', gen, gbSource('/ebooks/search.opds/?query=' + encodeURIComponent(q).replace(/%20/g, '+') + '&sort_order=downloads'));
      fromSource('ia', gen, iaSource(q, 1)); fromSource('ws', gen, wsSource(q));
    }
  }
  function search() { const q = box.value.trim().replace(/\s+/g, ' ').slice(0, 100); if (q.length < 2) return; go('search', q, 'Results for \u201c' + q + '\u201d'); }
  more.addEventListener('click', () => {
    const gen = cur.gen; more.hidden = true; status.textContent = 'Loading…'; cur.notes = [];
    if (cur.next.gb) { const p = cur.next.gb; cur.next.gb = null; fromSource('gb', gen, gbSource(p)); }
    if (cur.next.ia) { const p = cur.next.ia; cur.next.ia = null; fromSource('ia', gen, iaSource(cur.q, p)); }
  });
  $('#gbSearch').addEventListener('submit', (e) => { e.preventDefault(); search(); });
  for (const s of SHELVES) { const b = el('button', { class: 'gbchip', 'data-k': s.key, 'aria-pressed': String(s.key === 'top'), text: s.label }); b.addEventListener('click', () => { box.value = ''; go(s.key); }); tabs.append(b); }
  for (const [k, label] of [['all', 'All sources'], ...SRC_ORDER.map(k => [k, SRC[k].name])]) {
    const b = el('button', { class: 'gbchip', type: 'button', 'data-s': k, 'aria-pressed': String(k === 'all') }, document.createTextNode(label + ' '), el('span', { class: 'n', text: '0' }));
    b.addEventListener('click', () => { cur.filter = k; render(); }); srcBar.append(b);
  }

  /* details */
  let dOpen = null;
  function closeDetail() { dlg.hidden = true; dOpen = null; }
  $('#gbDetailClose').addEventListener('click', closeDetail);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) closeDetail(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dlg.hidden) closeDetail(); });
  async function open(it) {
    if (!it.src) it = { ...it, src: 'gb' };
    const key = ck(it); dOpen = key; const body = $('#gbDetailBody'); dlg.hidden = false;
    const cov = el('div', { class: 'cover gen' }, el('b', { text: it.title }), el('i', { text: it.author || '' }));
    if (covers.get(key)) { cov.classList.remove('gen'); cov.replaceChildren(el('img', { src: covers.get(key), alt: '' })); }
    const link = el('a', { href: sourceLink(it), target: '_blank', rel: 'noopener noreferrer', text: SRC[it.src].name });
    const lic = el('p', { class: 'muted small gb-lic' }, el('span', { class: 'gbsrc gbsrc-' + it.src, text: SRC[it.src].name }), document.createTextNode(' ' + licenceLine(it) + ' '), el('span', { text: 'Source: ' }), link);
    const meta = el('div', { class: 'gb-meta' }, el('h2', { text: it.title }), el('div', { class: 'gb-by', text: it.author || '' }), ...(it.src === 'gb' ? [el('p', { class: 'muted', text: 'Loading details…' })] : [el('p', { class: 'muted small', text: [it.lang && 'Language: ' + it.lang, it.year && 'Published ' + it.year].filter(Boolean).join('  |  ') })]), lic);
    const add = el('button', { class: 'btn primary', text: 'Add to shelf' });
    body.replaceChildren(el('div', { class: 'gb-cover' }, cov), el('div', { class: 'gb-side' }, meta, add));
    add.addEventListener('click', async () => { add.disabled = true; await addBook(it, add); add.disabled = false; });
    if (it.src !== 'gb') return;
    try {
      const d = await detail(it.id); if (dOpen !== key) return;
      const info = [d.lang && ('Language: ' + d.lang), d.downloads && (d.downloads.toLocaleString() + ' downloads'), d.subjects.length && d.subjects.join(' \u00b7 ')].filter(Boolean);
      meta.replaceChildren(meta.children[0], meta.children[1], el('p', { class: 'muted small', text: info.join('  |  ') }), el('p', { class: 'gb-sum', text: d.summary || 'No summary available.' }), lic);
    } catch (e) { meta.querySelector('p').textContent = 'Could not load details. You can still add the book.'; }
  }
  const checked = async (blob) => { const k = sniff(new Uint8Array(await blob.slice(0, 8).arrayBuffer())); if (!k) throw new Error('that was not a book file'); return k; };
  async function fetchBook(it) {
    if (it.src === 'gb') {
      let blob = null, err = null;
      for (const k of ['epub3.images', 'epub.images', 'epub.noimages']) {
        busy(k === 'epub3.images' ? `Downloading \u201c${it.title}\u201d…` : 'Trying another edition…');
        try { blob = await gbBlob(`/ebooks/${it.id}.${k}`); if (blob.size > 1000) break; } catch (e) { err = e; blob = null; }
      }
      if (!blob) throw err || new Error('No EPUB available');
      return { blob, kind: await checked(blob) };
    }
    busy(`Downloading \u201c${it.title}\u201d…`);
    if (it.src === 'ws') { busy('Wikisource is building the EPUB. This can take a minute…'); const blob = await libBlob('ws', wsPath(it.id)); return { blob, kind: await checked(blob) }; }
    let err = null;
    for (const ext of ['epub', 'pdf']) {
      try { const blob = await libBlob('ia', `/download/${it.id}/${it.id}.${ext}`); return { blob, kind: await checked(blob) }; } catch (e) { err = e; if (/not free/.test(e.message)) break; }
    }
    throw err || new Error('No file available');
  }
  async function addBook(it, btn) {
    try {
      const { blob, kind } = await fetchBook(it);
      busy(); closeDetail();
      await importFile(new File([blob], (it.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'book') + '.' + kind, { type: kind === 'pdf' ? 'application/pdf' : 'application/epub+zip' }));
    } catch (e) { busy(); toast('Could not download that book: ' + (e.message || e)); }
  }
  return { openItem: (it) => open(it), show() { if (!grid.children.length && !status.textContent) go('top'); }, closeDetail };
}
