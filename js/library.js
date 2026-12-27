// A lost or unreadable library is never shown as an empty one. Used by the web page and the desktop app; `host` picks the words for where it runs.
// Browser data cleared on purpose takes localStorage with it, and a private window starts with neither: both look like a normal first start.
// - A small record inside the database says "this is the library that was here before". A database that was wiped or
//   recreated does not have it. The number of books is kept outside, in localStorage. Books expected + no record = lost.
//   (A shelf the reader emptied still has the record, so it is never an alarm.)
// - Database errors are marked, so the app can say so instead of failing to start (which would undo a good update).
const COUNT = 'reader.count', HAD = 'reader.lib', LOST = 'reader.lost', MARK = '__library';

/** 'lost' or 'ok'. marker = the database has our record; books = books in it; expected = the count kept outside. */
export function judge({ marker, books, expected, had, dataLoss, lost }) {
  if (marker || books > 0) return 'ok';
  return lost || expected > 0 || (dataLoss && had) ? 'lost' : 'ok';
}

const mark = (e, lost = false) => {
  const x = e && typeof e === 'object' ? e : new Error('The library could not be read');
  try { x.library = true; if (lost) x.lost = true; } catch { /* a frozen error: rare, and only the marking is lost */ }
  return x;
};
/** A missing store is a fault in the code, not in the data: left unmarked, so a broken update is still undone. */
export const libraryError = (e) => (e?.name === 'NotFoundError' ? e : mark(e));
export const isLibraryError = (e) => !!e?.library;
export const setCount = (n, ls = localStorage) => ls.setItem(COUNT, String(n));

function check(d, dataLoss, ls) {
  return new Promise((ok, no) => {
    const t = d.transaction(['books', 'parsed'], 'readwrite', { durability: 'strict' });
    const own = t.objectStore('parsed'), seen = own.get(MARK), n = t.objectStore('books').count();
    let verdict;
    n.onsuccess = () => {
      verdict = judge({ marker: !!seen.result, books: n.result, expected: Number(ls.getItem(COUNT)) || 0, had: !!ls.getItem(HAD), dataLoss, lost: !!ls.getItem(LOST) });
      if (verdict === 'ok' && !seen.result) own.put({ id: MARK, since: Date.now() });
    };
    t.oncomplete = () => {
      if (verdict === 'lost') { ls.setItem(LOST, '1'); no(mark(new Error('The library came back empty'), true)); return; }
      ls.setItem(HAD, '1'); setCount(n.result, ls); ls.removeItem(LOST); ok();
    };
    t.onabort = t.onerror = () => no(libraryError(t.error));
  });
}

/** indexedDB.open with every way it can end: error, blocked, silence, closed later, or a lost library. */
export function openLibrary({ name, ver, upgrade, reset, idb = indexedDB, ls = localStorage, wait = 10000 }) {
  return new Promise((res, rej) => {
    let done = false, dataLoss = false, codeFault = null, blocked = 0, held = false;
    const end = () => { done = true; clearTimeout(timer); clearTimeout(blocked); };
    const fail = (e) => { if (done) return; end(); reset(); rej(e); };
    // on a slow machine this can run out before the 'blocked' wait below: still say it is the other tab
    const timer = setTimeout(() => fail(Object.assign(mark(new Error('The library did not open in time')), held ? { why: 'busy' } : {})), wait);
    let r; try { r = idb.open(name, ver); } catch (e) { fail(libraryError(e)); return; }
    r.onupgradeneeded = (e) => { dataLoss = e?.dataLoss === 'total'; try { upgrade(r); } catch (x) { codeFault = x; throw x; } };
    r.onblocked = () => { held = true; blocked = setTimeout(() => fail(Object.assign(mark(new Error('The library is in use')), { why: 'busy' })), 4000); };
    // VersionError: a newer Pagelantern in another tab has already upgraded the database; nothing is lost
    r.onerror = () => { const x = codeFault || libraryError(r.error); if (!codeFault && x?.name === 'VersionError') x.why = 'newer'; fail(x); };
    r.onsuccess = () => {
      const d = r.result; if (done) { d.close(); return; }
      d.onversionchange = () => { d.close(); reset(); };
      d.onclose = reset;
      clearTimeout(blocked);
      check(d, dataLoss, ls).then(() => { if (done) { d.close(); return; } end(); res(d); }, (e) => { d.close(); fail(e); });
    };
  });
}

/** The reader chose to go on without the old library. Nothing on the phone is deleted. */
export function startNewLibrary(ls = localStorage) {
  for (const k of [COUNT, HAD, LOST, 'reader.last']) ls.removeItem(k);
}

/** "Last opened" only orders the shelf: try once more, quietly. A book removed meanwhile stays removed. */
export function keepOpened(db, rec, later = setTimeout) {
  return db.put('books', rec).catch((e) => {
    console.warn('last opened was not saved', e);
    later(() => { db.get('books', rec.id).then((now) => now && db.put('books', { ...now, opened: rec.opened })).catch(() => {}); }, 3000);
  });
}

/* ---- what the reader sees ---- */
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); } e.append(...kids); return e; };
const button = (text, cls, onClick) => { const b = el('button', { class: 'btn ' + cls, type: 'button', text }); b.addEventListener('click', onClick); return b; };

/** A message that stays until it is dismissed. An empty text takes it away. */
export function notice(id, text) {
  let box = document.getElementById(id);
  if (!text) { box?.remove(); return; }
  if (!box) { box = el('div', { class: 'app-note', id, role: 'alert' }); (document.getElementById('appNotes') || document.body.appendChild(el('div', { id: 'appNotes' }))).append(box); }
  box.replaceChildren(el('p', { text }), button('OK', 'app-ok', () => box.remove()));
}
export const notSaved = (what) => notice('saveNote', what === 'delete'
  ? 'That could not be deleted. It will be back the next time you open Pagelantern.'
  : 'Your note or highlight was NOT saved. Copy any text you need, then try again.');
export const updateNote = (text) => notice('updNote', text);
/** The words of a refused update (not signed, or damaged); '' for anything else, so being offline stays silent. */
export const refusal = (r) => (r && (r.state === 'refused' || /refused/i.test(r.message || '')) ? r.message : '');

function updates() {
  const msg = el('p', { class: 'lib-small', role: 'status' }), b = button('Check for updates', '', async () => {
    const app = window.readerApp; b.disabled = true;
    try {
      if (b.dataset.step === 'restart') { app.restart(); return; }
      const r = b.dataset.step === 'download' ? await app.download() : await app.checkForUpdates();
      msg.textContent = r.message || '';
      b.dataset.step = r.state === 'available' ? 'download' : r.state === 'ready' ? 'restart' : '';
      b.textContent = { download: 'Download update', restart: 'Restart to update', '': 'Check for updates' }[b.dataset.step];
    } catch { msg.textContent = 'Could not check for updates.'; }
    b.disabled = false;
  });
  return [b, msg];
}

const KEEP = {
  phone: 'Don’t uninstall the app or clear its storage: that would delete for good whatever is still on this phone.',
  desktop: 'Don’t uninstall Pagelantern or delete its data folder: that would delete for good whatever is still on this computer.',
  web: 'Don’t clear this site’s data in your browser: that would delete for good whatever is still stored here.',
};

/** Which screen to show. 'lost' = the database works but the books are gone. 'store' = it never worked here (private window, blocked storage). */
export function screenFor(error, ls = localStorage) {
  if (error?.lost) return 'lost';
  if (error?.why) return error.why;
  return ls.getItem(HAD) || Number(ls.getItem(COUNT)) > 0 ? 'unreadable' : 'store';
}

/** Covers the app. Only when error.lost can the reader start again. host: 'phone' | 'desktop' | 'web'. */
export function showUnreadable(error, { host = window.readerApp ? 'desktop' : 'web' } = {}) {
  console.warn('library unreadable:', String(error?.message || error));
  document.documentElement.dataset.library = 'unreadable';
  document.getElementById('busy')?.setAttribute('hidden', '');
  if (document.getElementById('libLost')) return;
  const kind = screenFor(error);
  const [title, line] = {
    lost: ['Your library could not be read', KEEP[host]],
    unreadable: ['Your library could not be read', KEEP[host]],
    busy: ['Pagelantern is open in another tab', 'Close the other Pagelantern tabs and windows, then press Try again. Your books are not touched.'],
    newer: ['Pagelantern was updated in another tab', 'Press Try again to load the new version. Your books are not touched.'],
    store: ['Pagelantern can’t open its library here', 'A private window, or a browser setting that blocks storage, can cause this. If you had books here, don’t clear this site’s data.'],
  }[kind];
  const card = el('div', { class: 'lib-card' });
  const screen = el('div', { class: 'lib-screen', id: 'libLost', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'libTitle' }, card);
  const first = () => {
    card.replaceChildren(el('h2', { id: 'libTitle', text: title }),
      el('p', { class: 'lib-keep', text: line }),
      button('Try again', 'primary', () => location.reload()),
      ...(window.readerApp && kind !== 'busy' ? updates() : []),
      ...(error?.lost ? [button('Go on with a new library', 'lib-quiet', confirm)] : []));
  };
  const confirm = () => {
    card.replaceChildren(el('h2', { id: 'libTitle', text: 'Start a new library?' }),
      el('p', { text: 'You will get an empty shelf. The books missing now will not come back by themselves, and whatever is left of them may be overwritten.' }),
      el('p', { class: 'lib-small', text: 'Nothing is deleted now.' }),
      button('No, go back', 'primary', first),
      button('Yes, start a new library', 'lib-danger', () => { startNewLibrary(); location.reload(); }));
  };
  first(); document.body.append(screen);
  for (const e of document.body.children) if (e !== screen && e.id !== 'appNotes') e.inert = true;   // nothing under it can be used, by keyboard either
  card.querySelector('button')?.focus();
}
