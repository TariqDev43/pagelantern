// Cloud shelf (v1.4.0): books, reading place, highlights, notes and bookmarks sync through a server API that you set up and name in pagelantern.config.json (off by default).
// The web app reaches it through the local server's cloud/ route (serve.mjs, only when pagelantern.config.json turns it on), the desktop app through its own bridge (window.readerApp.cloud).
// Never a direct call from a page to the public site. The device token lives in the desktop's safeStorage, or in IndexedDB on the web.
import * as db from './db.js';

const LS = 'reader.cloud', LSENT = 'reader.cloud.sent';
const safeJson = (t, d) => { try { return t ? JSON.parse(t) : d; } catch { return d; } };
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (blob) => hex(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
const reasonable = (m) => String(m || '').slice(0, 160);

export function initCloud({ onChange, toast, deviceDefault, words, enabled = true }) {
  let st = { user: '', plan: '', device: '', rev: 0, lastSync: 0, books: {}, gone: {}, ...safeJson(localStorage.getItem(LS), {}) };
  let sent = safeJson(localStorage.getItem(LSENT), {});   // id -> last version number we already sent
  let token = null, tokenLoaded = false;
  let info = null;
  const saveSt = () => localStorage.setItem(LS, JSON.stringify(st));
  const saveSent = () => localStorage.setItem(LSENT, JSON.stringify(sent));
  const listeners = new Set();
  const state = { syncing: false, error: '', chip: '', offline: false, limited: false };
  const upPct = new Map(), downPct = new Map(), failed = new Map();   // per-book badges
  const emit = () => { listeners.forEach((f) => { try { f(); } catch {} }); };

  /* ---- token storage ---- */
  async function loadToken() {
    if (tokenLoaded) return token;
    try { token = window.readerApp?.cloudToken ? await window.readerApp.cloudToken('get') : (await db.get('parsed', '__cloud'))?.token || null; } catch { token = null; }
    tokenLoaded = true; return token;
  }
  async function storeToken(t) {
    token = t; tokenLoaded = true;
    if (window.readerApp?.cloudToken) await window.readerApp.cloudToken(t ? 'set' : 'clear', t || undefined);
    else if (t) await db.put('parsed', { id: '__cloud', token: t }); else await db.del('parsed', '__cloud');
  }

  /* ---- transport: local server's cloud/ route (web) or the desktop bridge ---- */
  async function api(method, query, { json, body, auth = true } = {}) {
    if (!enabled) return { status: 0, json: { ok: false, error: 'Cloud sync is turned off in this copy of Pagelantern.' } };   // nothing is ever sent
    const headers = {}; let payload = body;
    if (json !== undefined) { payload = JSON.stringify(json); headers['content-type'] = 'application/json'; }
    else if (body) headers['content-type'] = 'application/octet-stream';
    if (auth) { const t = await loadToken(); if (!t) return { status: 401, json: { ok: false, error: 'Not signed in.' } }; headers.authorization = 'Bearer ' + t; }
    let status, data, type = '', total = 0;
    try {
      if (window.readerApp?.cloud) {
        const r = await window.readerApp.cloud({ method, query, headers, body: payload instanceof Blob ? new Uint8Array(await payload.arrayBuffer()) : payload });
        status = r.status; data = r.data; type = r.type || ''; total = r.total || 0;
      } else {
        const r = await fetch('cloud/?' + query, { method, headers, body: payload, cache: 'no-store', credentials: 'same-origin' });
        status = r.status; type = r.headers.get('content-type') || ''; total = +(r.headers.get('x-total-size') || 0); data = new Uint8Array(await r.arrayBuffer());
      }
    } catch { state.offline = true; return { status: 0, json: { ok: false, error: 'Could not reach the cloud shelf. Are you online?' } }; }
    state.offline = false;
    if (/json/.test(type)) { try { return { status, json: JSON.parse(new TextDecoder().decode(data)) }; } catch { return { status, json: { ok: false, error: 'Bad answer' } }; } }
    return { status, bytes: data, total };
  }
  const ok = (r) => r.status === 200 && r.json?.ok;
  async function authFail(r) { if (r.status === 401 && token) { await storeToken(null); st.user = ''; st.plan = ''; saveSt(); state.error = 'Signed out (this device was removed, or the password was changed). Sign in again.'; emit(); } }

  /* ---- sign in / out ---- */
  async function startSession(r, user, plan) {
    await storeToken(r.json.token);
    st = { ...st, user, plan, device: r.json.device, rev: 0, lastSync: 0, books: {}, gone: {} }; sent = {}; saveSent(); saveSt(); state.error = ''; state.limited = false; emit();
  }
  // "Sign in" takes an email (a free Pagelantern account) or, for the owner, the old username
  async function signIn(who, password, device) {
    who = String(who || '').trim();
    if (who.includes('@')) {
      const r = await api('POST', 'a=login', { json: { email: who.toLowerCase(), password, device }, auth: false });
      if (!ok(r)) return { ok: false, error: reasonable(r.json?.error) || 'Could not sign in.', unverified: !!r.json?.unverified };
      await startSession(r, r.json.email || who.toLowerCase(), 'free'); return { ok: true };
    }
    const r = await api('POST', 'a=signin', { json: { username: who, password, device }, auth: false });
    if (!ok(r)) return { ok: false, error: reasonable(r.json?.error) || 'Could not sign in.' };
    await startSession(r, who, 'owner'); return { ok: true };
  }
  async function signUp(email, password) {
    const r = await api('POST', 'a=signup', { json: { email: String(email || '').trim().toLowerCase(), password }, auth: false });
    return ok(r) ? { ok: true } : { ok: false, error: reasonable(r.json?.error) || 'Could not create the account.' };
  }
  async function mailAction(action, email) {   // resend (confirmation link) or forgot (reset link): the server always gives the same answer
    const r = await api('POST', 'a=' + action, { json: { email: String(email || '').trim().toLowerCase() }, auth: false });
    return ok(r) ? { ok: true } : { ok: false, error: reasonable(r.json?.error) || 'Could not send the email.' };
  }
  async function deleteAccount(password) {
    const r = await api('POST', 'a=delete_account', { json: { password } });
    if (!ok(r)) return { ok: false, error: reasonable(r.json?.error) || 'Could not delete the account.' };
    await storeToken(null); st = { user: '', plan: '', device: '', rev: 0, lastSync: 0, books: {}, gone: {} }; sent = {}; saveSt(); saveSent(); emit(); onChange({ shelf: true });
    return { ok: true };
  }
  async function signOut() {
    await api('POST', 'a=signout').catch(() => {});
    await storeToken(null); st = { user: '', plan: '', device: '', rev: 0, lastSync: 0, books: {}, gone: {} }; sent = {}; saveSt(); saveSent(); emit(); onChange({ shelf: true });
  }
  const isOwner = () => !!st.user && st.plan !== 'free';   // sessions from before accounts have no plan: they are the owner's
  const signedIn = () => !!st.user;

  /* ---- upload / download ---- */
  const uploading = new Set();
  let upChain = Promise.resolve();
  function queueUpload(id) {
    if (!isOwner() || !signedIn() || uploading.has(id)) return;
    uploading.add(id); failed.delete(id);
    upChain = upChain.then(() => uploadBook(id)).catch(() => {}).finally(() => { uploading.delete(id); upPct.delete(id); if (!uploading.size) { state.chip = ''; emit(); } });
  }
  async function uploadBook(id) {
    const rec = await db.get('books', id); if (!rec || !rec.blob) return;
    const label = rec.title || 'book';
    try {
      if (!crypto.subtle) throw new Error('This browser cannot check files (needs https).');
      state.chip = `Preparing ${label}…`; upPct.set(id, 0); emit();
      const sha = await sha256(rec.blob);
      const s = await api('POST', 'a=up_start', { json: { id, sha, kind: rec.kind, size: rec.blob.size, title: rec.title || '', author: rec.author || '', cover: rec.cover && rec.cover.length < 90000 ? rec.cover : '' } });
      if (s.status === 413) { rec.cloudSkip = true; await db.put('books', rec); failed.set(id, 'Over 100 MB, so it stays on this device only'); toast(`"${label}" is over 100 MB, so it stays on this device only.`); return; }
      if (!ok(s)) { await authFail(s); throw new Error(s.json?.error || 'Upload failed'); }
      if (!s.json.done) {
        const chunk = s.json.chunk || 4 * 1024 * 1024; let off = s.json.have || 0; const uid = s.json.uid, size = rec.blob.size;
        while (off < size) {
          const part = rec.blob.slice(off, Math.min(size, off + chunk));
          const r = await api('POST', `a=up_chunk&uid=${uid}&off=${off}`, { body: part });
          if (r.status === 409 && r.json?.have != null) { off = r.json.have; continue; }
          if (!ok(r)) { await authFail(r); throw new Error(r.json?.error || 'Upload failed'); }
          off = r.json.have; upPct.set(id, Math.round(off / size * 100)); state.chip = `Uploading ${label} ${upPct.get(id)}%`; emit();
        }
        const f = await api('POST', `a=up_finish&uid=${uid}`);
        if (!ok(f)) { await authFail(f); throw new Error(f.json?.error || 'Upload failed'); }
      }
      rec.cloud = true; await db.put('books', rec); delete st.gone[id];
      st.books[id] = { id, sha, kind: rec.kind, title: rec.title, author: rec.author, size: rec.blob.size, cover: rec.cover || null, added: Date.now() }; saveSt();
      state.error = ''; onChange({ shelf: true });
    } catch (e) { failed.set(id, reasonable(e.message)); state.error = `Could not upload "${label}": ${reasonable(e.message)}`; console.error(e); emit(); }
  }
  async function downloadBook(id, progress) {
    const meta = st.books[id]; if (!meta) throw new Error('This book is no longer in the cloud.');
    const parts = []; let off = 0, total = meta.size; downPct.set(id, 0); emit();
    try {
    while (off < total) {
      const r = await api('GET', `a=get&id=${encodeURIComponent(id)}&off=${off}&len=${4 * 1024 * 1024}`);
      if (r.status !== 200 || !r.bytes) { await authFail(r); throw new Error(r.json?.error || 'Download failed'); }
      parts.push(r.bytes); off += r.bytes.length; total = r.total || total; progress?.(off, total); downPct.set(id, Math.round(off / total * 100)); emit();
      if (!r.bytes.length) throw new Error('Download stopped early');
    }
    const blob = new Blob(parts, { type: meta.kind === 'pdf' ? 'application/pdf' : 'application/epub+zip' });
    if (crypto.subtle && meta.sha && (await sha256(blob)) !== meta.sha) throw new Error('The downloaded file was damaged. Try again.');
    const rec = { id, kind: meta.kind, title: meta.title || 'Book', author: meta.author || '', cover: meta.cover || null, size: blob.size, added: meta.added || Date.now(), blob, cloud: true };
    await db.put('books', rec); return rec;
    } finally { downPct.delete(id); emit(); }
  }
  async function deleteEverywhere(id) {
    const r = await api('POST', `a=delete&id=${encodeURIComponent(id)}`);
    if (!ok(r)) { await authFail(r); throw new Error(r.json?.error || 'Could not delete from the cloud'); }
    delete st.books[id]; st.gone[id] = 1; saveSt();
  }

  /* ---- sync: send what changed here, pull what changed elsewhere ---- */
  let running = null;
  const posKey = (id) => 'reader.pos.' + id;
  function sync({ force = false } = {}) {
    if (!signedIn()) return Promise.resolve(false);
    if (running) return running;
    running = (async () => {
      state.syncing = true; emit();
      try {
        // 1) what changed on this device
        const items = [], itemU = {}, pos = [], posU = {};
        for (const x of await db.all('anns')) {
          const u = x.u || x.t || 0; if (!x.id || !x.bookId || !u || (sent[x.id] || 0) >= u) continue;
          const { deleted, ...data } = x;
          items.push(deleted ? { book: x.bookId, id: x.id, u, deleted: true } : { book: x.bookId, id: x.id, u, data }); itemU[x.id] = u;
        }
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i); if (!k?.startsWith('reader.pos.')) continue;
          const id = k.slice(11), p = safeJson(localStorage.getItem(k), null); if (!p?.t || (sent['pos:' + id] || 0) >= p.t) continue;
          pos.push({ book: id, u: p.t, data: p }); posU[id] = p.t;
        }
        if (words) for (const w of await words.all()) {
          const u = w.u || w.t || 0, k = 'w:' + w.word; if (!w.word || !u || (sent[k] || 0) >= u) continue;
          const { deleted, ...data } = w;
          items.push(deleted ? { book: '__words', id: k, u, deleted: true } : { book: '__words', id: k, u, data: { ...data, u } }); itemU[k] = u;
        }
        // 2) exchange (repeat while the server has more for us)
        let since = st.rev, more = true, firstRound = true; const changedBooks = new Set(); let shelf = false, changedWords = false; state.limited = false;
        while (more) {
          const r = await api('POST', 'a=sync', { json: { since, items: firstRound ? items : [], pos: firstRound ? pos : [] } });
          if (!ok(r)) { await authFail(r); throw new Error(r.json?.error || 'Sync failed'); }
          if (firstRound) { for (const [id, u] of Object.entries(itemU)) sent[id] = u; for (const [id, u] of Object.entries(posU)) sent['pos:' + id] = u; firstRound = false; }
          const d = r.json;
          for (const b of d.books || []) { if (b.deleted) { delete st.books[b.id]; st.gone[b.id] = 1; } else { st.books[b.id] = b; delete st.gone[b.id]; } shelf = true; }
          if (d.limited) state.limited = true;
          for (const it of d.items || []) {
            if (it.book === '__words') {
              if (!words || !String(it.id).startsWith('w:')) continue;
              const word = String(it.id).slice(2), lw = (await words.all()).find((x) => x.word === word), lwu = lw ? (lw.u || lw.t || 0) : -1;
              if (it.u > lwu) await words.put(it.deleted ? { word, deleted: true, u: it.u } : { ...it.data, word, u: it.u });
              sent[it.id] = Math.max(sent[it.id] || 0, it.u); changedWords = true; continue;
            }
            const local = await db.get('anns', it.id), lu = local ? (local.u || local.t || 0) : -1;
            if (it.u <= lu) continue;
            if (it.deleted) { if (local) await db.del('anns', it.id); } else await db.put('anns', { ...it.data, u: it.u });
            sent[it.id] = it.u; changedBooks.add(it.book);
          }
          for (const p of d.pos || []) {
            const lp = safeJson(localStorage.getItem(posKey(p.book)), null);
            if (!lp || (lp.t || 0) < p.u) { localStorage.setItem(posKey(p.book), JSON.stringify({ ...p.data, t: p.u })); shelf = true; }
            sent['pos:' + p.book] = Math.max(sent['pos:' + p.book] || 0, p.u);
          }
          since = d.rev; more = !!d.more;
        }
        st.rev = since; st.lastSync = Date.now(); state.error = ''; saveSt(); saveSent();
        // tombstones that the server now has can go
        for (const x of await db.all('anns')) if (x.deleted && (sent[x.id] || 0) >= (x.u || 0)) await db.del('anns', x.id);
        if (words) for (const w of await words.all()) if (w.deleted && (sent['w:' + w.word] || 0) >= (w.u || 0)) await words.drop(w.word);
        // 3) books (owner account only): upload what the cloud lacks, drop what was deleted everywhere
        if (isOwner()) for (const rec of await db.all('books')) {
          if (st.books[rec.id]) { if (!rec.cloud) { rec.cloud = true; await db.put('books', rec); } continue; }
          if (st.gone[rec.id] && rec.cloud) { await db.del('books', rec.id); await db.del('parsed', rec.id); shelf = true; continue; }
          if (!rec.cloudSkip && !failed.has(rec.id) && !uploading.has(rec.id)) { delete st.gone[rec.id]; queueUpload(rec.id); }
        }
        saveSt();
        if (state.limited) state.error = 'Sync limit reached (2,000 notes or 5 MB). Delete some notes or highlights to keep syncing.';
        onChange({ shelf, books: [...changedBooks] });
      } catch (e) { state.error = reasonable(e.message || e); } finally { state.syncing = false; running = null; emit(); }
      return !state.error;
    })();
    return running;
  }

  // badge for one book: null when signed out
  function bookState(id, local) {
    if (!signedIn()) return null;
    if (!isOwner()) return local ? { k: 'local' } : null;
    if (!local) return downPct.has(id) ? { k: 'down', pct: downPct.get(id) } : { k: 'cloud' };
    if (upPct.has(id)) return { k: 'up', pct: upPct.get(id) };
    if (failed.has(id)) return { k: 'failed', why: failed.get(id) };
    if (st.books[id]) return { k: 'synced' };
    return { k: 'wait' };
  }
  function retry(id) { failed.delete(id); db.get('books', id).then((r) => { if (r && r.cloudSkip) { delete r.cloudSkip; return db.put('books', r); } }).then(() => queueUpload(id)); emit(); }
  async function pendingCount() {
    if (!signedIn()) return 0; let n = 0;
    if (isOwner()) for (const r of await db.all('books')) if (!st.books[r.id] && !r.cloudSkip) n++;
    for (const x of await db.all('anns')) { const u = x.u || x.t || 0; if (x.id && u && (sent[x.id] || 0) < u) n++; }
    if (words) for (const w of await words.all()) { const u = w.u || w.t || 0; if (w.word && u && (sent['w:' + w.word] || 0) < u) n++; }
    return n;
  }
  async function serverInfo() { const r = await api('GET', 'a=info'); return ok(r) ? r.json : null; }
  async function devices() { const r = await api('GET', 'a=devices'); return ok(r) ? r.json : null; }
  async function revoke(id) { const r = await api('POST', `a=revoke&id=${id}`); return ok(r); }

  loadToken();
  return {
    state, status: () => ({ ...st }), signedIn, isOwner, signIn, signUp, mailAction, deleteAccount, signOut, sync, queueUpload, bookState, retry, pendingCount, failedCount: () => failed.size, downloadBook, deleteEverywhere, serverInfo, devices, revoke,
    cloudBooks: () => (signedIn() && isOwner() ? Object.values(st.books) : []), inCloud: (id) => !!st.books[id],
    subscribe: (f) => { listeners.add(f); return () => listeners.delete(f); }, deviceDefault,
  };
}
