// Voice cache + resume points (v1.7.1), in IndexedDB "vellum-voice". Clips are 16-bit audio made at speed 1.0, keyed by (book, voice, sentence).
// The size is capped (least recently used go first). Nothing here leaves the device.
import { LruIndex } from './narrator-queue.js';

export const CAP_MB = 200;
let _db, lru = null, dirty = false, flushT = 0;
function open() {
  return _db ||= new Promise((res, rej) => {
    const r = indexedDB.open('vellum-voice', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('clips', { keyPath: 'k' }); d.createObjectStore('idx', { keyPath: 'k' }); d.createObjectStore('resume', { keyPath: 'bookId' }); };
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); _db = null; }; r.result.onclose = () => { _db = null; }; res(r.result); }; r.onerror = () => rej(r.error);
  }).catch((e) => { _db = null; throw e; });   // a failed open is not remembered
}
const done = (t) => new Promise((ok, no) => { t.oncomplete = () => ok(); t.onerror = () => no(t.error); t.onabort = () => no(t.error); });
const req = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function index() {
  if (lru) return lru; const d = await open(); lru = new LruIndex(CAP_MB * 1048576);
  const rows = await req(d.transaction('idx').objectStore('idx').getAll()); lru.load(rows.map((x) => [x.k, x.bytes, x.t])); return lru;
}
function flushSoon() {
  dirty = true; if (flushT) return;
  flushT = setTimeout(async () => { flushT = 0; if (!dirty || !lru) return; dirty = false; try { const d = await open(), t = d.transaction('idx', 'readwrite'), s = t.objectStore('idx'); for (const [k, bytes, tt] of lru.dump()) s.put({ k, bytes, t: tt }); await done(t); } catch {} }, 8000);
}
const toI16 = (f) => { const o = new Int16Array(f.length); for (let i = 0; i < f.length; i++) { const v = Math.max(-1, Math.min(1, f[i])); o[i] = v < 0 ? v * 32768 : v * 32767; } return o; };
const toF32 = (s) => { const o = new Float32Array(s.length); for (let i = 0; i < s.length; i++) o[i] = s[i] / 32768; return o; };

export async function getClip(key) {
  try {
    const ix = await index(); if (!ix.has(key)) return null;
    const d = await open(), r = await req(d.transaction('clips').objectStore('clips').get(key));
    if (!r) { ix.delete(key); return null; }
    ix.touch(key); flushSoon(); return { samples: toF32(new Int16Array(r.pcm)), sr: r.sr };
  } catch { return null; }
}
export async function putClip(key, samples, sr) {
  try {
    const ix = await index(), d = await open(), pcm = toI16(samples), gone = ix.add(key, pcm.byteLength);
    const t = d.transaction(['clips', 'idx'], 'readwrite'), cs = t.objectStore('clips'), is = t.objectStore('idx');
    cs.put({ k: key, pcm: pcm.buffer, sr }); is.put({ k: key, bytes: pcm.byteLength, t: ix.tick }); for (const g of gone) { cs.delete(g); is.delete(g); }
    await done(t); flushSoon();
  } catch { /* storage full or blocked: playback still works, just without the cache */ }
}
export async function cacheInfo() { try { const ix = await index(); return { bytes: ix.total, clips: ix.size }; } catch { return { bytes: 0, clips: 0 }; } }
export async function clearCache() {
  try { const ix = await index(), d = await open(), t = d.transaction(['clips', 'idx'], 'readwrite'); t.objectStore('clips').clear(); t.objectStore('idx').clear(); ix.clear(); await done(t); } catch {}
}
export async function getResume(bookId) { try { const d = await open(); return (await req(d.transaction('resume').objectStore('resume').get(bookId))) || null; } catch { return null; } }
export async function putResume(rec) { try { const d = await open(), t = d.transaction('resume', 'readwrite'); t.objectStore('resume').put(rec); await done(t); } catch {} }
export async function hasClip(key) { try { return (await index()).has(key); } catch { return false; } }
