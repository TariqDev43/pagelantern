// Dictionary popover: select a word (or double-click it, or press D) and see how to say it, what it means, an example.
// Source: Free Dictionary API (api.dictionaryapi.dev), whose data comes from Wiktionary (CC BY-SA). Every looked-up word is cached on this device.
// Transport: desktop app -> window.readerApp.dictionary(word) (main process, fixed host); web -> same-origin proxy dict/<word>.
// Looked-up words and saved words live in their own IndexedDB ("reader-dict"), local to this device (not synced).
export const cleanWord = (s) => {
  if (/[^\x00-\x7f]/.test(String(s ?? '').replace(/[^\p{L}\x00-\x7f]/gu, ''))) return null;   // accented / other-script letters: no entry in the English dictionary
  const w = String(s ?? '').trim().replace(/[\u2019\u2018]/g, "'").replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '').toLowerCase();
  return /^[a-z][a-z'-]{0,39}$/.test(w) ? w : null;
};
// Turn the API's list of entries into one small record: up to 3 meanings (with an example if there is one), 5 synonyms, one IPA.
export function normalize(word, data) {
  if (!Array.isArray(data) || !data.length) return null;
  const meanings = []; let phonetic = '';
  for (const e of data) {
    if (!phonetic) phonetic = e.phonetic || (e.phonetics || []).map((p) => p.text).find(Boolean) || '';
    for (const m of e.meanings || []) {
      const defs = (m.definitions || []).filter((d) => d.definition).slice(0, 3).map((d) => ({ d: String(d.definition), ex: d.example ? String(d.example) : '' }));
      if (!defs.length) continue;
      const syn = [...new Set([...(m.synonyms || []), ...(m.definitions || []).flatMap((d) => d.synonyms || [])])].filter((s) => typeof s === 'string').slice(0, 5);
      meanings.push({ pos: String(m.partOfSpeech || ''), defs, syn });
    }
  }
  if (!meanings.length) return null;
  // 3 meanings in total, spread over the parts of speech
  let left = 3; const out = [];
  for (const m of meanings) { if (left <= 0) break; const defs = m.defs.slice(0, left); left -= defs.length; out.push({ ...m, defs }); }
  return { word: data[0].word || word, phonetic, meanings: out };
}

/* ---- storage ---- */
let _db;
const open = () => _db ||= new Promise((res, rej) => {
  const r = indexedDB.open('reader-dict', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('cache', { keyPath: 'word' }); r.result.createObjectStore('words', { keyPath: 'word' }); };
  r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); _db = null; }; r.result.onclose = () => { _db = null; }; res(r.result); }; r.onerror = () => rej(r.error);
}).catch((e) => { _db = null; throw e; });   // a failed open is not remembered
async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => { const t = d.transaction(store, mode); const q = fn(t.objectStore(store)); t.oncomplete = () => res(q && 'result' in q ? q.result : undefined); t.onerror = t.onabort = () => rej(t.error); });
}

/* ---- lookup ---- */
let chain = Promise.resolve();                        // one request at a time
async function fetchEntry(word) {
  if (window.readerApp?.dictionary) {
    const r = await window.readerApp.dictionary(word);
    if (!r || !r.ok) { const e = new Error(r?.error || 'Could not reach the dictionary'); e.notFound = r?.status === 404; throw e; }
    return r.data;
  }
  const res = await fetch('dict/' + encodeURIComponent(word), { credentials: 'same-origin' });
  if (res.status === 404) { const e = new Error('not found'); e.notFound = true; throw e; }
  if (!res.ok) throw new Error('The dictionary did not answer (' + res.status + ')');
  return res.json();
}
export async function lookup(raw) {
  const word = cleanWord(raw); if (!word) return { status: 'bad' };
  const hit = await tx('cache', 'readonly', (s) => s.get(word)).catch(() => null);
  if (hit) return hit.missing ? { status: 'none', word } : { status: 'ok', entry: hit.entry, cached: true };
  return chain = chain.catch(() => {}).then(async () => {
    try {
      const entry = normalize(word, await fetchEntry(word));
      await tx('cache', 'readwrite', (s) => s.put(entry ? { word, entry, t: Date.now() } : { word, missing: true, t: Date.now() })).catch(() => {});
      return entry ? { status: 'ok', entry } : { status: 'none', word };
    } catch (e) {
      if (e.notFound) { await tx('cache', 'readwrite', (s) => s.put({ word, missing: true, t: Date.now() })).catch(() => {}); return { status: 'none', word }; }
      return { status: 'offline', word, error: e.message };
    }
  });
}

/* ---- the popover ---- */
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); } kids.forEach((k) => e.append(k)); return e; };
let box, opener, token = 0, view = null;
const FOCUSABLE = 'button,a[href],[tabindex]:not([tabindex="-1"])';
function build() {
  if (box) return;
  box = el('div', { class: 'dict', id: 'dictPop', role: 'dialog', 'aria-label': 'Dictionary', tabindex: '-1' }); box.hidden = true;
  document.body.append(box);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDict(); return; }
    if (e.key !== 'Tab') return;
    const f = [...box.querySelectorAll(FOCUSABLE)].filter((x) => !x.disabled && x.offsetParent !== null); if (!f.length) { e.preventDefault(); return; }
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  });
  document.addEventListener('mousedown', (e) => { if (!box.hidden && !e.target.closest('#dictPop')) closeDict(true); }, true);
}
export function closeDict(keepFocus) {
  if (!box || box.hidden) return; box.hidden = true; token++; speechSynthesis?.cancel?.();
  if (!keepFocus && opener?.isConnected) opener.focus?.(); opener = null;
}
function place(rect) {
  box.style.maxHeight = Math.min(420, innerHeight - 24) + 'px';
  const w = box.offsetWidth, h = box.offsetHeight; if (!rect) rect = { left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 3, bottom: innerHeight / 3, width: 0 };
  const left = Math.max(8, Math.min(innerWidth - w - 8, rect.left + (rect.width || 0) / 2 - w / 2));
  let top = rect.bottom + 10; if (top + h > innerHeight - 8) top = rect.top - h - 10; if (top < 8) top = Math.max(8, innerHeight - h - 8);
  box.style.left = left + 'px'; box.style.top = top + 'px';
}
function speak(word) {
  if (!('speechSynthesis' in window)) return false;
  speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(word); u.lang = 'en-US'; u.rate = 0.9; speechSynthesis.speak(u); return true;
}
const close = () => el('button', { class: 'dx', 'aria-label': 'Close', title: 'Close (Esc)', text: '\u00d7' });
async function isSaved(w) { const r = await tx('words', 'readonly', (s) => s.get(w)).catch(() => null); return !!r && !r.deleted; }
// removed words stay as tiny tombstones ({word, deleted, u}) until the account has them, so a removal syncs to the other devices too
export const savedWords = () => tx('words', 'readonly', (s) => s.getAll()).then((l) => l.filter((w) => !w.deleted).sort((a, b) => b.t - a.t)).catch(() => []);
export const wordsStore = {
  all: () => tx('words', 'readonly', (s) => s.getAll()).catch(() => []),
  put: (rec) => tx('words', 'readwrite', (s) => s.put(rec)),
  drop: (w) => tx('words', 'readwrite', (s) => s.delete(w)),
};
const unsave = (w) => tx('words', 'readwrite', (s) => s.put({ word: w, deleted: true, u: Date.now() }));

async function render(res, rect) {
  const live = el('div', { class: 'dict-body', 'aria-live': 'polite' }); box.replaceChildren(live);
  const head = (title, extra) => { const c = close(); c.addEventListener('click', () => closeDict()); const h = el('div', { class: 'dict-head' }, el('b', { class: 'dict-word', text: title }), ...(extra || []), c); return h; };
  if (res.status === 'loading') { live.append(head(res.word), el('p', { class: 'dict-msg muted', text: 'Looking up\u2026' })); }
  else if (res.status === 'none') { live.append(head(res.word), el('p', { class: 'dict-msg', text: 'No entry for \u201c' + res.word + '\u201d.' }), el('p', { class: 'muted small', text: 'It may be a name, a plural or a rare form. Try selecting the base word.' })); }
  else if (res.status === 'offline') { live.append(head(res.word), el('p', { class: 'dict-msg', text: 'Could not reach the dictionary.' }), el('p', { class: 'muted small', text: 'Words you looked up before still work offline. Check your connection and try again.' })); }
  else if (res.status === 'bad') { live.append(head('Dictionary'), el('p', { class: 'dict-msg', text: 'Select a single word to look it up.' })); }
  else if (res.status === 'ok') {
    const e = res.entry, saved = await isSaved(e.word.toLowerCase());
    const say = el('button', { class: 'dsay', 'aria-label': 'Hear \u201c' + e.word + '\u201d', title: 'Hear it' }); say.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>';
    say.addEventListener('click', () => { if (!speak(e.word)) { say.title = 'Your device has no speech voice'; say.disabled = true; } });
    live.append(head(e.word, [say]));
    if (e.phonetic) live.append(el('p', { class: 'dict-ipa', text: e.phonetic, 'aria-label': 'Pronunciation ' + e.phonetic }));
    for (const m of e.meanings) {
      const sec = el('section', { class: 'dict-m' }, el('i', { class: 'dict-pos', text: m.pos }));
      const ol = el('ol'); for (const d of m.defs) { const li = el('li', {}, el('span', { text: d.d })); if (d.ex) li.append(el('q', { class: 'dict-ex', text: d.ex })); ol.append(li); }
      sec.append(ol);
      if (m.syn.length) sec.append(el('p', { class: 'dict-syn' }, el('span', { class: 'muted', text: 'Similar: ' }), document.createTextNode(m.syn.join(', '))));
      live.append(sec);
    }
    const sv = el('button', { class: 'btn small dsave', text: saved ? '\u2713 Saved' : 'Save word', 'aria-pressed': String(saved) });
    sv.addEventListener('click', async () => {
      const k = e.word.toLowerCase(); const now = sv.getAttribute('aria-pressed') !== 'true';
      if (now) await tx('words', 'readwrite', (s) => s.put({ word: k, phonetic: e.phonetic, def: e.meanings[0].defs[0].d, pos: e.meanings[0].pos, t: Date.now(), u: Date.now() })); else await unsave(k);
      sv.setAttribute('aria-pressed', String(now)); sv.textContent = now ? '\u2713 Saved' : 'Save word'; refreshCount(foot);
    });
    const list = el('button', { class: 'btn small', text: 'My words' }); list.addEventListener('click', () => showWords(rect));
    const foot = el('div', { class: 'dict-foot' }, sv, list); live.append(foot, el('p', { class: 'dict-src muted', text: 'Source: Wiktionary (CC BY-SA)' })); refreshCount(foot);
  }
  box.hidden = false; place(rect);
}
async function refreshCount(foot) { const n = (await savedWords()).length; const b = foot.querySelector('button:last-child'); if (b) b.textContent = n ? 'My words (' + n + ')' : 'My words'; }
async function showWords(rect) {
  const l = await savedWords(); const live = el('div', { class: 'dict-body', 'aria-live': 'polite' }); box.replaceChildren(live);
  const c = close(); c.addEventListener('click', () => closeDict()); live.append(el('div', { class: 'dict-head' }, el('b', { class: 'dict-word', text: 'My words' }), c));
  if (!l.length) live.append(el('p', { class: 'muted dict-msg', text: 'No saved words yet. Look one up and tap Save word.' }));
  const ul = el('ul', { class: 'dict-list' });
  for (const w of l) {
    const open_ = el('button', { class: 'dword' }, el('b', { text: w.word }), el('span', { class: 'muted small', text: (w.pos ? w.pos + ' \u00b7 ' : '') + w.def })); open_.addEventListener('click', () => define(w.word, rect, opener));
    const rm = el('button', { class: 'dx', 'aria-label': 'Remove ' + w.word, title: 'Remove', text: '\u00d7' }); rm.addEventListener('click', async () => { await unsave(w.word); showWords(rect); });
    ul.append(el('li', {}, open_, rm));
  }
  live.append(ul, el('p', { class: 'dict-src muted', text: 'Saved on this device, and in your account when you are signed in. Source: Wiktionary (CC BY-SA)' })); place(rect); (box.querySelector('.dword') || c).focus();
}
export async function define(raw, rect, from) {
  build(); const word = cleanWord(raw); if (!opener || !opener.isConnected || from) opener = from || document.activeElement;
  const my = ++token;
  if (!word) { await render({ status: 'bad' }, rect); box.focus(); return; }
  await render({ status: 'loading', word }, rect); box.focus();
  const res = await lookup(word); if (my !== token) return;
  await render(res, rect); if (my !== token) return; (box.querySelector('.dsay') || box.querySelector('.dx')).focus();
}

/* ---- triggers: double-click a word, or select text and press D ---- */
export function initDict({ flow, hideMenu }) {
  build();
  const inFlow = (n) => flow.contains(n?.nodeType === 3 ? n.parentNode : n);
  const selRect = () => { const s = getSelection(); return s.rangeCount ? s.getRangeAt(0).getBoundingClientRect() : null; };
  flow.addEventListener('dblclick', () => setTimeout(() => {
    const s = getSelection(); if (!s || s.isCollapsed || !inFlow(s.anchorNode)) return;
    if (!cleanWord(s.toString())) return; hideMenu?.(); define(s.toString(), selRect());
  }, 20));
  addEventListener('keydown', (e) => {
    if (e.key !== 'd' && e.key !== 'D') return; if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('input,textarea,select,[contenteditable]')) return;
    const s = getSelection(); if (!s || s.isCollapsed || !inFlow(s.anchorNode)) return;
    e.preventDefault(); hideMenu?.(); define(s.toString(), selRect());
  });
}
