// Tiny IndexedDB wrapper: books (file + metadata) and parsed (cached PDF text).
const NAME = 'reader', VER = 2;
let _db;
function open() {
  return _db ||= new Promise((res, rej) => {
    const r = indexedDB.open(NAME, VER);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('books')) { d.createObjectStore('books', { keyPath: 'id' }); d.createObjectStore('parsed', { keyPath: 'id' });
    }
    if (!r.result.objectStoreNames.contains('anns')) { r.result.createObjectStore('anns', { keyPath: 'id' }).createIndex('book', 'bookId'); } };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store); const out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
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
