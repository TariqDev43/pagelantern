// Tiny IndexedDB wrapper: books (file + metadata) and parsed (cached PDF text).
import { openLibrary, libraryError, setCount } from './library.js';
const NAME = 'reader', VER = 2;
let _db;
const reset = () => { _db = null; };   // a failed or closed database is not remembered: the next call opens again
function upgrade(r) {
  const d = r.result; if (!d.objectStoreNames.contains('books')) { d.createObjectStore('books', { keyPath: 'id' }); d.createObjectStore('parsed', { keyPath: 'id' }); }
  if (!d.objectStoreNames.contains('anns')) d.createObjectStore('anns', { keyPath: 'id' }).createIndex('book', 'bookId');
}
function open() { return _db ||= openLibrary({ name: NAME, ver: VER, upgrade, reset }); }
async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    let t; try { t = d.transaction(store, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined); } catch (e) { if (e.name === 'InvalidStateError') reset(); rej(libraryError(e)); return; }
    const s = t.objectStore(store); const out = fn(s);
    const n = store === 'books' && mode === 'readwrite' ? s.count() : null;   // how many books there should be, kept outside the database
    t.oncomplete = () => { if (n) setCount(n.result); res(out && 'result' in out ? out.result : undefined); };
    t.onerror = t.onabort = () => rej(libraryError(t.error));
  });
}
export const put = (store, v) => tx(store, 'readwrite', s => s.put(v));
export const get = (store, id) => tx(store, 'readonly', s => s.get(id));
export const all = (store) => tx(store, 'readonly', s => s.getAll());
export const del = (store, id) => tx(store, 'readwrite', s => s.delete(id));
export const annsOfBook = (bookId) => tx('anns', 'readonly', s => s.index('book').getAll(bookId)).then(l => l.filter(a => !a.deleted));   // tombstones (deleted: true) are kept only until the cloud shelf has them
export const allAnns = () => all('anns').then(l => l.filter(a => !a.deleted));
export async function delAnnsOfBook(bookId, tombstones = false) { const l = await annsOfBook(bookId);
  if (tombstones) { const u = Date.now(); await tx('anns', 'readwrite', s => { l.forEach(a => s.put({ id: a.id, bookId: a.bookId, deleted: true, u })); }); return; } await tx('anns', 'readwrite', s => { l.forEach(a => s.delete(a.id)); }); }
