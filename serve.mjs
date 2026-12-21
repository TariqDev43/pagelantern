#!/usr/bin/env node
// Pagelantern local server: `node serve.mjs` then open http://127.0.0.1:8080/ . No dependencies, binds to 127.0.0.1 only.
// It serves the web app and the same small, strictly allow-listed proxy routes the desktop app has:
//   /gb/...      Project Gutenberg (catalog, books, covers)       /lib/ia/... /lib/ws/...  Internet Archive + Wikisource (free books only)
//   /dict/<word> dictionary (api.dictionaryapi.dev, data from Wiktionary)   /tts/...  narrator voice files (Hugging Face + jsDelivr, exact files)
//   /cloud/      only if pagelantern.config.json turns the cloud on (off by default)
// The page learns that proxies exist from the response header x-vellum-proxy: 1. A plain static host has none, and the app hides those features.
// Options: --port 8080 (or PORT=...), --no-proxy (serve only the static files, as a plain static host would).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const UA = 'Pagelantern (open-source e-reader)';

// The blocks below are word-for-word the same as in desktop/app.mjs (a test keeps them equal), so both apps enforce the same allowlists.

// ---- GB-CORE BEGIN ----
// Project Gutenberg bridge (v1.3.0): the page asks for a path, this process fetches it. Strict allowlist, https gutenberg.org only, no cookies, 50 MB cap, 30 s timeout, one at a time.
const GB_OK = [
  /^\/ebooks\/search\.opds\/(\?[A-Za-z0-9_=&%+.\-]{0,200})?$/,
  /^\/ebooks\/\d{1,7}\.opds$/,
  /^\/ebooks\/\d{1,7}\.(epub3\.images|epub\.images|epub\.noimages)$/,
  /^\/cache\/epub\/\d{1,7}\/[A-Za-z0-9._\-]{1,80}\.(jpg|png)$/,
];
const GB_TYPES = /^(application\/atom\+xml|application\/xml|text\/xml|application\/epub\+zip|image\/(jpeg|png))/i;
let gbChain = Promise.resolve();
export async function gutenberg(gp, fetchFn = fetch) {
  if (typeof gp !== 'string' || gp.length > 300 || !GB_OK.some((re) => re.test(gp))) return { ok: false, error: 'Not allowed' };
  const run = gbChain.then(async () => {
    try {
      let url = 'https://www.gutenberg.org' + gp;
      for (let i = 0; i < 5; i++) {
        const r = await fetchFn(url, { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'Pagelantern (open-source e-reader)' } });
        if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
          const nu = new URL(r.headers.get('location'), url);
          if (nu.protocol !== 'https:' || !/(^|\.)gutenberg\.org$/i.test(nu.hostname)) return { ok: false, error: 'Unexpected redirect' };
          url = nu.href; continue;
        }
        if (r.status !== 200) return { ok: false, error: r.status === 404 ? 'Not found on Project Gutenberg' : 'Project Gutenberg answered ' + r.status };
        const type = (r.headers.get('content-type') || '').split(';')[0];
        if (!GB_TYPES.test(type)) return { ok: false, error: 'Unexpected file type' };
        const buf = new Uint8Array(await r.arrayBuffer());
        if (buf.length > 50 * 1024 * 1024) return { ok: false, error: 'File too large' };
        return { ok: true, type, data: buf };
      }
      return { ok: false, error: 'Too many redirects' };
    } catch { return { ok: false, error: 'Could not reach Project Gutenberg. Are you online?' }; }
  });
  gbChain = run.catch(() => {});
  return run;
}
// ---- GB-CORE END ----

// ---- DICT-CORE BEGIN ----
// Dictionary bridge (v1.6.0): the page asks for one word, this process asks ONLY https://api.dictionaryapi.dev/api/v2/entries/en/<word> (data: Wiktionary, CC BY-SA). Strict word pattern, no cookies, no redirects, 200 KB cap, 10 s timeout, one at a time.
const DICT_WORD = /^[a-z][a-z'-]{0,39}$/;
let dictChain = Promise.resolve();
export async function dictionary(word, fetchFn = fetch) {
  if (typeof word !== 'string' || !DICT_WORD.test(word)) return { ok: false, status: 400, error: 'Not allowed' };
  const run = dictChain.then(async () => {
    try {
      const r = await fetchFn('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word), { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(10000), headers: { 'user-agent': 'Pagelantern (open-source e-reader)', accept: 'application/json' } });
      if (r.status === 404) return { ok: false, status: 404, error: 'No entry' };
      if (r.status !== 200) return { ok: false, status: 502, error: 'The dictionary answered ' + r.status };
      if (!/^application\/json/i.test(r.headers.get('content-type') || '')) return { ok: false, status: 502, error: 'Unexpected answer' };
      const buf = new Uint8Array(await r.arrayBuffer());
      if (buf.length > 200 * 1024) return { ok: false, status: 502, error: 'Answer too large' };
      return { ok: true, data: JSON.parse(new TextDecoder().decode(buf)) };
    } catch { return { ok: false, status: 504, error: 'Could not reach the dictionary. Are you online?' }; }
  });
  dictChain = run.catch(() => {});
  return run;
}
// ---- DICT-CORE END ----

// ---- LIBS-CORE BEGIN (v1.6.0: Internet Archive + Wikisource; identical copy in serve.mjs and desktop/app.mjs, a test keeps them equal) ----
// The page asks for a short path like /search?q=plato or /download/<id>/<id>.epub; this code builds the real address itself. Fixed hosts only, https only,
// no cookies or headers forwarded, redirects only to the same allowlisted hosts, JSON 2 MB / pictures 2 MB / books 50 MB, timeouts, one request at a time per host.
// Internet Archive books must pass iaEligible() (checked from the item's own metadata): never lending/borrowable/print-disabled/restricted items.
const LIB_UA = 'Pagelantern (open-source e-reader)';
const LIB_HOSTS = {
  ia: { hosts: [/^([a-z0-9-]+\.)*archive\.org$/i] },
  ws: { hosts: [/^en\.wikisource\.org$/i, /^ws-export\.wmcloud\.org$/i] },
};
const IA_ID = '([A-Za-z0-9][A-Za-z0-9._\\-]{0,99})';
const LIB_ROUTES = {
  ia: [
    { re: /^\/search\?q=[A-Za-z0-9_.\-%+]{1,240}(&page=[1-9][0-9]?)?$/, kind: 'json' },
    { re: new RegExp('^/download/' + IA_ID + '/\\1\\.(epub|pdf)$'), kind: 'book', check: true },
    { re: new RegExp('^/img/' + IA_ID + '$'), kind: 'img' },
  ],
  ws: [
    { re: /^\/search\?q=[A-Za-z0-9_.\-%+]{1,240}$/, kind: 'json' },
    { re: /^\/epub\?page=[A-Za-z0-9_.,'()%\-]{1,200}$/, kind: 'book' },
  ],
};
const IA_BAD_COLL = /lending|inlibrary|printdisabled|browserlending|borrow/i;
export function iaEligible(meta) {   // meta = the "result" object of archive.org/metadata/<id>/metadata
  if (!meta || typeof meta !== 'object' || meta.mediatype !== 'texts') return false;
  if (String(meta['access-restricted-item'] ?? '').toLowerCase() === 'true' || meta.is_dark === true || meta.is_dark === 'true') return false;
  const coll = [].concat(meta.collection || []).map(String);
  if (coll.some((c) => IA_BAD_COLL.test(c))) return false;
  const lic = String(meta.licenseurl || '');
  if (/creativecommons\.org\/(publicdomain\/|licenses\/by(-sa)?\/)/i.test(lic)) return true;
  const y = parseInt(String([].concat(meta.date || meta.year || '')[0]).slice(0, 4), 10);
  return y >= 1000 && y <= 1929;   // published before 1930: public domain in the US
}
function cleanTerm(raw) {
  let t; try { t = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch { return null; }
  t = t.normalize('NFKC').replace(/[^\p{L}\p{N} .'\-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  return t.length >= 2 ? t : null;
}
export function libPlan(key, p) {   // -> { url, kind, check?: metadataUrl } or null
  if (typeof p !== 'string' || p.length > 320 || !LIB_ROUTES[key]) return null;
  if (/%(2f|5c|00|2e%2e)/i.test(p) || p.includes('..') || /[\u0000-\u001f\\]/.test(p)) return null;
  const rt = LIB_ROUTES[key].find((r) => r.re.test(p)); if (!rt) return null;
  const m = rt.re.exec(p);
  if (key === 'ia') {
    if (p.startsWith('/search')) {
      const q = cleanTerm(/q=([^&]*)/.exec(p)[1]); if (!q) return null; const page = Number(/&page=(\d+)/.exec(p)?.[1] || 1);
      const w = q.replace(/["():\\\[\]{}^~*?!&|+\/]/g, ' ').replace(/\b(AND|OR|NOT|TO)\b/g, (m) => m.toLowerCase()).replace(/\s+/g, ' ').trim(); if (!w) return null;
      const qq = `(title:(${w}) OR creator:(${w})) AND mediatype:texts AND format:EPUB AND NOT access-restricted-item:true AND NOT collection:(inlibrary OR printdisabled OR lendinglibrary OR browserlending) AND (date:[* TO 1929-12-31] OR licenseurl:(*publicdomain* OR *creativecommons.org\\/licenses\\/by*))`;
      const u = new URL('https://archive.org/advancedsearch.php');
      u.searchParams.set('q', qq); for (const f of ['identifier', 'title', 'creator', 'year', 'language', 'licenseurl', 'downloads']) u.searchParams.append('fl[]', f);
      u.searchParams.set('rows', '24'); u.searchParams.set('page', String(page)); u.searchParams.set('sort[]', 'downloads desc'); u.searchParams.set('output', 'json');
      return { url: u.href, kind: 'json' };
    }
    if (p.startsWith('/download/')) return { url: `https://archive.org/download/${m[1]}/${m[1]}.${m[2]}`, kind: 'book', check: `https://archive.org/metadata/${m[1]}/metadata` };
    return { url: `https://archive.org/services/img/${m[1]}`, kind: 'img' };
  }
  if (p.startsWith('/search')) {
    const q = cleanTerm(/q=([^&]*)/.exec(p)[1]); if (!q) return null;
    const u = new URL('https://en.wikisource.org/w/api.php');
    for (const [k, v] of Object.entries({ action: 'query', generator: 'search', gsrsearch: q, gsrnamespace: '0', gsrlimit: '24', prop: 'pageprops|categories', cllimit: 'max', format: 'json', formatversion: '2' })) u.searchParams.set(k, v);
    return { url: u.href, kind: 'json' };
  }
  let title; try { title = decodeURIComponent(/page=(.*)$/.exec(p)[1]); } catch { return null; }
  if (!title || /[\/\\<>#?|{}\[\]\u0000-\u001f]/.test(title) || title.length > 200) return null;
  return { url: 'https://ws-export.wmcloud.org/?format=epub&lang=en&page=' + encodeURIComponent(title.replace(/ /g, '_')), kind: 'book' };
}
const LIB_LIMIT = { json: 2 * 1024 * 1024, img: 2 * 1024 * 1024, book: 50 * 1024 * 1024 };
const LIB_TYPE = { json: /^application\/json/i, img: /^image\/(jpeg|png|gif|webp)/i, book: /^(application\/(epub\+zip|pdf|octet-stream|zip|x-zip-compressed)|binary\/octet-stream)/i };
const libChains = {};
async function libGet(key, url, kind, fetchFn) {   // one GET, redirects re-checked against the host allowlist; returns { status, type, body: Uint8Array }
  for (let i = 0; i < 5; i++) {
    const r = await fetchFn(url, { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(kind === 'book' ? 90000 : 25000), headers: { 'user-agent': LIB_UA, accept: kind === 'json' ? 'application/json' : '*/*' } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      let nu; try { nu = new URL(r.headers.get('location'), url); } catch { return { status: 502 }; }
      if (nu.protocol !== 'https:' || nu.username || nu.password || nu.port || !LIB_HOSTS[key].hosts.some((re) => re.test(nu.hostname))) return { status: 502 };
      url = nu.href; continue;
    }
    if (r.status !== 200) return { status: r.status === 404 ? 404 : 502 };
    const type = (r.headers.get('content-type') || '').split(';')[0].trim();
    if (!LIB_TYPE[kind].test(type)) return { status: 502 };
    if (Number(r.headers.get('content-length') || 0) > LIB_LIMIT[kind]) return { status: 502 };
    const body = new Uint8Array(await r.arrayBuffer());
    if (body.length > LIB_LIMIT[kind]) return { status: 502 };
    if (kind === 'book') { const pdf = body[0] === 0x25 && body[1] === 0x50 && body[2] === 0x44 && body[3] === 0x46, zip = body[0] === 0x50 && body[1] === 0x4b; if (!pdf && !zip) return { status: 502 }; }
    return { status: 200, type: kind === 'book' ? (body[0] === 0x25 ? 'application/pdf' : 'application/epub+zip') : type, body };
  }
  return { status: 502 };
}
export async function libFetch(key, p, fetchFn = fetch) {   // -> { status, type, body } (status 200 = ok)
  const plan = libPlan(key, p); if (!plan) return { status: 404 };
  const hostKey = key + (new URL(plan.url).hostname);
  const run = (libChains[hostKey] || Promise.resolve()).then(async () => {
    try {
      if (plan.check) {   // Internet Archive: look at the item itself and refuse anything not clearly free
        const mr = await libGet(key, plan.check, 'json', fetchFn);
        let meta = null; if (mr.status === 200) { try { meta = JSON.parse(new TextDecoder().decode(mr.body)).result; } catch {} }
        if (!iaEligible(meta)) return { status: 403 };
      }
      return await libGet(key, plan.url, plan.kind, fetchFn);
    } catch { return { status: 504 }; }
  });
  libChains[hostKey] = run.catch(() => {});
  return run;
}
// ---- LIBS-CORE END ----

// ---- TTS-CORE BEGIN (v1.7.0: narrator voice downloads; identical copy in serve.mjs and desktop/app.mjs, a test keeps them equal) ----
// The narrator (Kokoro-82M, Apache-2.0) is an OPTIONAL download: its engine file and its voice are fetched once, when you press Download. Only these exact files, from these exact hosts, no cookies,
// redirects only to Hugging Face's own CDN hosts, size caps checked while streaming, nothing is stored by the proxy.
const TTS_HF = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';
const TTS_ORT = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/ort-wasm-simd-threaded.jsep.wasm';
// The engine is CODE that will run, so besides the exact address it is pinned by sha256: the whole file is read and checked here, and a file with any other hash is refused (never returned, so never cached or run).
// It is kokoro-js 1.2.1 as published on npm (Apache-2.0, with GPL-3.0-or-later eSpeak NG inside). It is not part of this project's files.
const TTS_ENGINE = { url: 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js', sha256: '6067712fe4c43cdb36c762f860a5ab8d96ea1d9c8882466438eb9f3d0d20be8f', max: 3 * 1024 * 1024 };
const TTS_HF_HOST = /^(huggingface\.co|([a-z0-9-]+\.)*hf\.co)$/i;
const TTS_MB = 1024 * 1024;
const TTS_HF_FILES = { 'onnx/model_quantized.onnx': 120 * TTS_MB, 'onnx/model.onnx': 360 * TTS_MB, 'config.json': TTS_MB, 'tokenizer.json': 2 * TTS_MB, 'tokenizer_config.json': TTS_MB };
export function ttsPlan(rel) {   // -> { url, hosts, max, type } or null
  if (typeof rel !== 'string' || rel.length > 80 || /[^A-Za-z0-9_./-]/.test(rel) || rel.includes('..') || rel.includes('//')) return null;
  if (rel === 'engine/kokoro.web.js') return { url: TTS_ENGINE.url, hosts: /^cdn\.jsdelivr\.net$/i, max: TTS_ENGINE.max, type: 'text/javascript; charset=utf-8', pin: true };
  if (rel === 'ort/ort-wasm-simd-threaded.jsep.wasm') return { url: TTS_ORT, hosts: /^cdn\.jsdelivr\.net$/i, max: 40 * TTS_MB, type: 'application/wasm' };
  if (!rel.startsWith('hf/')) return null;
  const f = rel.slice(3);
  if (Object.hasOwn(TTS_HF_FILES, f)) return { url: TTS_HF + f, hosts: TTS_HF_HOST, max: TTS_HF_FILES[f], type: f.endsWith('.json') ? 'application/json' : 'application/octet-stream' };
  if (/^voices\/(af|am|bf|bm)_[a-z]{3,10}\.bin$/.test(f)) return { url: TTS_HF + f, hosts: TTS_HF_HOST, max: 2 * TTS_MB, type: 'application/octet-stream' };
  return null;
}
export async function ttsFetch(rel, fetchFn = fetch, pin = TTS_ENGINE.sha256) {   // -> { status, type, length, body: ReadableStream } (status 200 = ok); the body stops with an error if it grows past the cap
  const plan = ttsPlan(rel); if (!plan) return { status: 404 };
  try {
    let url = plan.url;
    for (let i = 0; i < 5; i++) {
      const r = await fetchFn(url, { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(20 * 60 * 1000), headers: { 'user-agent': 'Pagelantern (open-source e-reader)', accept: '*/*' } });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        let nu; try { nu = new URL(r.headers.get('location'), url); } catch { return { status: 502 }; }
        if (nu.protocol !== 'https:' || nu.username || nu.password || nu.port || !plan.hosts.test(nu.hostname)) return { status: 502 };
        try { await r.body?.cancel(); } catch {}
        url = nu.href; continue;
      }
      if (r.status !== 200 || !r.body) return { status: r.status === 404 ? 404 : 502 };
      const enc = r.headers.get('content-encoding'), length = enc && enc !== 'identity' ? 0 : Number(r.headers.get('content-length') || 0);   // fetch already decoded gzip/br: a declared length is then the COMPRESSED size and would cut the body short
      if (length > plan.max) { try { await r.body.cancel(); } catch {} return { status: 502 }; }
      let seen = 0;
      if (plan.pin) {   // code: read it all, check the pin, and only then hand it out
        let bytes; try { bytes = new Uint8Array(await new Response(r.body.pipeThrough(new TransformStream({ transform(c, ctl) { seen += c.byteLength; if (seen > plan.max) ctl.error(new Error('too big')); else ctl.enqueue(c); } }))).arrayBuffer()); } catch { return { status: 502 }; }
        const hex = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
        if (hex !== pin) return { status: 502 };
        return { status: 200, type: plan.type, length: bytes.byteLength, body: new Response(bytes).body };
      }
      const cap = new TransformStream({ transform(chunk, ctl) { seen += chunk.byteLength; if (seen > plan.max) ctl.error(new Error('too big')); else ctl.enqueue(chunk); } });
      return { status: 200, type: plan.type, length, body: r.body.pipeThrough(cap) };
    }
    return { status: 502 };
  } catch { return { status: 504 }; }
}
// ---- TTS-CORE END ----

// ---------------------------------------------------------------- config (pagelantern.config.json, optional pagelantern.config.local.json on top)
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch { return {}; } };
export function cloudUrl(cfg) {   // the one cloud address, or '' (off). https only, no port, no credentials, no query.
  const c = cfg && cfg.cloud; if (!c || c.enabled !== true) return '';
  try { const u = new URL(c.url); return u.protocol === 'https:' && !u.username && !u.password && !u.port && !u.search && !u.hash ? u.href : ''; } catch { return ''; }
}
const loadConfig = () => { const a = readJson('pagelantern.config.json'), b = readJson('pagelantern.config.local.json'); return { cloud: { ...a.cloud, ...b.cloud } }; };

// ---------------------------------------------------------------- static files
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.epub': 'application/epub+zip', '.svg': 'image/svg+xml', '.png': 'image/png' };
// Same page rules as the desktop app: nothing but this server's own files (the proxies are the only way out).
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const STATIC_OK = /^(index\.html|css\/[A-Za-z0-9._-]+|js\/[A-Za-z0-9._-]+|vendor\/[A-Za-z0-9._\/-]+|sample\/[A-Za-z0-9._-]+\.epub)$/;
const SEC = { 'x-content-type-options': 'nosniff', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin', 'referrer-policy': 'no-referrer' };

// ---------------------------------------------------------------- proxy helpers (HTTP side of the cores above)
const text = (res, code, msg, extra = {}) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SEC, ...extra }); res.end(msg); };
const cache = new Map();   // small 24 h cache for catalog/search/cover answers (books and voices are not kept)
const cached = (k) => { const h = cache.get(k); return h && Date.now() - h.t < 86400000 ? h.r : null; };
const keep = (k, r, size) => { if (size <= 2 * 1024 * 1024) { if (cache.size > 300) cache.delete(cache.keys().next().value); cache.set(k, { t: Date.now(), r }); } };
const ok = (res, type, body, extra = {}) => { res.writeHead(200, { 'content-type': type || 'application/octet-stream', 'cache-control': 'private, max-age=3600', ...SEC, ...extra }); res.end(body); };

async function proxy(req, res, p, search, features) {   // -> true when handled
  const m = /^\/(gb|lib|dict|tts|cloud)(\/.*)?$/.exec(p); if (!m) return false;
  const kind = m[1];
  if (kind === 'cloud') return cloud(req, res, search, features.cloud);
  if (req.method !== 'GET') { text(res, 405, 'GET only'); return true; }
  if (kind === 'gb') {
    const gp = p.slice(3) + search, hit = cached('gb' + gp);
    const r = hit || await gutenberg(gp);
    if (!r.ok) { text(res, r.error === 'Not allowed' || /Not found/.test(r.error) ? 404 : 502, r.error); return true; }
    if (!hit) keep('gb' + gp, r, r.data.length);
    ok(res, r.type, Buffer.from(r.data)); return true;
  }
  if (kind === 'dict') {
    let w; try { w = decodeURIComponent(p.slice(6)); } catch { w = ''; }
    const hit = cached('dict' + w), r = hit || await dictionary(w);
    if (r.ok) { if (!hit) keep('dict' + w, r, 0); ok(res, 'application/json', JSON.stringify(r.data)); } else text(res, r.status === 404 || r.status === 400 ? r.status : 502, r.error);
    return true;
  }
  if (kind === 'lib') {
    const lm = /^\/lib\/(ia|ws)(\/.*)$/.exec(p), lk = lm ? lm[1] : '', lp = lm ? lm[2] + search : '';
    const hit = cached('lib' + lk + lp), r = hit || await libFetch(lk, lp);
    if (r.status === 200) { if (!hit) keep('lib' + lk + lp, r, r.body.length); ok(res, r.type, Buffer.from(r.body)); }
    else text(res, r.status === 404 || r.status === 403 ? r.status : 502, r.status === 403 ? 'not free to download' : 'not available');
    return true;
  }
  // tts: voice files are streamed straight through, never stored here
  const r = await ttsFetch(p.slice(5));
  if (r.status !== 200) { text(res, r.status === 404 ? 404 : 502, r.status === 404 ? 'not found' : 'could not download'); return true; }
  const h = { 'content-type': r.type, 'cache-control': 'public, max-age=31536000, immutable', ...SEC }; if (r.length) h['content-length'] = String(r.length);
  res.writeHead(200, h);
  const { Readable } = await import('node:stream');
  const rs = Readable.fromWeb(r.body); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy());
  rs.pipe(res); return true;
}

// Cloud shelf: forwards ONLY to the one https address in pagelantern.config.json. Method + query allowlist, only Authorization (Bearer hex) and a json/octet-stream content type go out, no cookies, 60 MB cap.
const CQ = /^\?a=[a-z_]{2,20}(&[a-z_]{1,8}=[A-Za-z0-9_.\-]{0,100})*$/;
function cloud(req, res, search, url) {
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...SEC }); res.end(body); return true; };
  if (!url) return json(503, '{"ok":false,"error":"Cloud sync is turned off in this copy of Pagelantern."}');
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method) || !CQ.test(search)) return json(400, '{"ok":false,"error":"Not allowed"}');
  const site = req.headers['sec-fetch-site']; if (site && site !== 'same-origin') return json(403, '{"ok":false,"error":"Not allowed"}');   // another website's page may not use this proxy
  const hd = {}, au = req.headers.authorization, ct = req.headers['content-type'] || '';
  if (au && /^Bearer [a-f0-9]{64}$/.test(au)) hd.authorization = au;
  if (/^application\/(json|octet-stream)\b/.test(ct)) hd['content-type'] = ct;
  if (req.headers['content-length']) { if (+req.headers['content-length'] > 60 * 1024 * 1024) return json(413, '{"ok":false,"error":"Too big"}'); hd['content-length'] = req.headers['content-length']; }
  hd['user-agent'] = UA;
  const u = new URL(url);
  return new Promise((done) => {
    let sent = 0, ended = false; const fin = () => { if (!ended) { ended = true; done(true); } };
    const up = https.request({ host: u.hostname, path: u.pathname + search, method: req.method, headers: hd, timeout: 120000 }, (ur) => {
      const oh = { 'cache-control': 'no-store', 'content-type': ur.headers['content-type'] || 'application/json', ...SEC };
      if (ur.headers['content-length']) oh['content-length'] = ur.headers['content-length'];
      if (ur.headers['x-total-size']) oh['x-total-size'] = ur.headers['x-total-size'];
      res.writeHead(ur.statusCode || 502, oh); ur.pipe(res); ur.on('end', fin); ur.on('error', () => { res.destroy(); fin(); });
    });
    up.on('timeout', () => up.destroy(new Error('timeout')));
    up.on('error', () => { if (!res.headersSent) json(502, '{"ok":false,"error":"Could not reach the cloud shelf."}'); else res.destroy(); fin(); });
    req.on('data', (c) => { sent += c.length; if (sent > 60 * 1024 * 1024) { up.destroy(); req.destroy(); } });
    req.pipe(up);
  });
}

// ---------------------------------------------------------------- the server
export function createServer({ proxies = true, port = 0 } = {}) {
  const cfg = loadConfig(), features = { cloud: proxies ? cloudUrl(cfg) : '' };
  const allowedHosts = (p) => new Set([`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`]);
  const srv = http.createServer(async (req, res) => {
    try {
      const hosts = allowedHosts(srv.address()?.port ?? port);
      if (!hosts.has(String(req.headers.host || '').toLowerCase())) return text(res, 421, 'Use http://127.0.0.1:<port>/ (this blocks DNS-rebinding tricks).');
      const u = new URL(req.url, 'http://127.0.0.1'); let p; try { p = decodeURIComponent(u.pathname); } catch { return text(res, 400, 'bad path'); }
      if (p.includes('\0') || p.includes('\\') || p.split('/').includes('..')) return text(res, 404, 'not found');
      if (proxies && (await proxy(req, res, p, u.search, features))) return;
      if (req.method !== 'GET' && req.method !== 'HEAD') return text(res, 405, 'GET only');
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const headers = { 'cache-control': 'no-cache', ...SEC };
      if (proxies) headers['x-vellum-proxy'] = '1';
      if (rel === 'pagelantern.config.json') {   // what the page may know: switches only, never the addresses
        res.writeHead(200, { 'content-type': MIME['.json'], ...headers });
        return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ cloud: { enabled: !!features.cloud }, updates: { enabled: false } }));
      }
      const f = path.join(ROOT, rel);
      if (!STATIC_OK.test(rel) || !f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return text(res, 404, 'not found', proxies ? { 'x-vellum-proxy': '1' } : {});
      const type = MIME[path.extname(f)] || 'application/octet-stream';
      if (type.startsWith('text/html')) headers['content-security-policy'] = CSP;
      const body = fs.readFileSync(f);
      res.writeHead(200, { 'content-type': type, 'content-length': body.length, ...headers });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch { if (!res.headersSent) text(res, 500, 'error'); else res.destroy(); }
  });
  return srv;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), pi = args.indexOf('--port');
  const port = Number(pi >= 0 ? args[pi + 1] : process.env.PORT || 8080), proxies = !args.includes('--no-proxy');
  if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('Bad port.'); process.exit(2); }
  const srv = createServer({ proxies, port });
  srv.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} is busy. Try: node serve.mjs --port ${port + 1}` : String(e.message)); process.exit(1); });
  srv.listen(port, '127.0.0.1', () => console.log(`Pagelantern: http://127.0.0.1:${port}/   (${proxies ? 'with proxies: Discover, dictionary, natural voices' : 'static only, no proxies'})   Ctrl+C to stop`));
}
