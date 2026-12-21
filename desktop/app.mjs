// The Reader app: window, local page server (reader://app/), security rules, updater bridge, "Open with".
import { app, BrowserWindow, ipcMain, net, protocol, safeStorage, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.epub': 'application/epub+zip' };
// Build-time slot, always null in this repository. Copies of the app installed before this project became open source were started by an older starter that passes no
// config and has the update address built in; `node publish.mjs` (with PAGELANTERN_LEGACY_CONFIG=<file>) fills this slot in the update bundle it makes, so those copies keep their updates.
// A copy built from this repository never has it: with no config file everything stays off.
const LEGACY_CONFIG = null;
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// Only the narrator's worker script may run a script from a blob: address (it imports the optional voice engine after checking its sha256). Every other file keeps the strict policy.
const WORKER_CSP = CSP.replace("script-src 'self'", "script-src 'self' blob:");
const MAX_OPEN = 300 * 1024 * 1024;

// External links (v1.8.1): only these open in the system browser, nothing else. https on the sites the app links to, plus mailto: to hello@builtbytariq.com.
const EXT_HOSTS = new Set(['builtbytariq.com', 'www.builtbytariq.com', 'www.gutenberg.org', 'gutenberg.org', 'archive.org', 'en.wikisource.org']);
export function externalOk(u) {
  try {
    if (typeof u !== 'string' || u.length > 600) return false;
    const x = new URL(u);
    if (x.protocol === 'mailto:') return /^hello@builtbytariq\.com$/i.test(decodeURIComponent(x.pathname)) && !x.username;
    return x.protocol === 'https:' && !x.username && !x.password && !x.port && EXT_HOSTS.has(x.hostname);
  } catch { return false; }
}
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

// Cloud shelf bridge (v1.4.0, OFF unless pagelantern.config.json turns it on): the page asks, this process calls ONLY the one address from the config (cloud.url). Method + query allowlist, only Authorization (Bearer hex) and a json/octet-stream content type go out, no cookies, no redirects, 60 MB body cap, 120 s timeout.
const CL_Q = /^a=[a-z_]{2,20}(&[a-z_]{1,8}=[A-Za-z0-9_.\-]{0,100})*$/;
export async function cloudCall(r, fetchFn = fetch, url = '') {
  try {
    if (!url) return { status: 503, type: 'application/json', data: new TextEncoder().encode('{"ok":false,"error":"Cloud sync is turned off in this copy of Pagelantern."}') };
    if (!r || typeof r !== 'object' || !['GET', 'POST', 'PUT', 'DELETE'].includes(r.method) || typeof r.query !== 'string' || !CL_Q.test(r.query)) return { status: 400, type: 'application/json', data: new TextEncoder().encode('{"ok":false,"error":"Not allowed"}') };
    const h = r.headers || {}, headers = {};
    if (typeof h.authorization === 'string' && /^Bearer [a-f0-9]{64}$/.test(h.authorization)) headers.authorization = h.authorization;
    if (typeof h['content-type'] === 'string' && /^application\/(json|octet-stream)\b/.test(h['content-type'])) headers['content-type'] = h['content-type'];
    let body;
    if (r.body != null && r.method !== 'GET') {
      body = typeof r.body === 'string' ? r.body : r.body instanceof Uint8Array ? r.body : null;
      if (body === null || (typeof body === 'string' ? Buffer.byteLength(body) : body.length) > 60 * 1024 * 1024) return { status: 413, type: 'application/json', data: new TextEncoder().encode('{"ok":false,"error":"Too big"}') };
    }
    const res = await fetchFn(url + '?' + r.query, { method: r.method, headers, body, redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(120000) });
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.length > 50 * 1024 * 1024) return { status: 502, type: 'application/json', data: new TextEncoder().encode('{"ok":false,"error":"Too big"}') };
    return { status: res.status, type: (res.headers.get('content-type') || '').split(';')[0], total: Number(res.headers.get('x-total-size') || 0), data };
  } catch { return { status: 0, type: 'application/json', data: new TextEncoder().encode('{"ok":false,"error":"Could not reach the cloud shelf. Are you online?"}') }; }
}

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

// ---- FULL-CORE BEGIN (v1.8.2: the app installs a full ("outside") update itself. Needs: fs path crypto zlib pipeline Readable. Pure, no electron; tests and publish-full.mjs load this block) ----
export const FULL_MAX = 300 * 1024 * 1024;
export const FULL_PREFIX = 'reader-desktop-full\n'; // a different signed text from bundles, so a bundle signature can never pass as a full-update one
const FV = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
export const fullNewer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
export const fullSignedText = (i) => Buffer.from(`${FULL_PREFIX}${i.version}\n${i.starter}\n${i.sha256}\n${i.size}\n${i.url}\n`);
// The download address is built from the releases page in pagelantern.config.json (updates.releases, a github.com/<owner>/<repo>/releases address). The default below is a placeholder that is never used by a running app.
export const fullPolicy = (releases) => ({
  protocols: ['https:'], first: ['github.com'], redirect: ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'],
  expectedUrl: (v) => `${releases}/download/full-${v}/vellum-full-${v}.zip`,
  page: releases, timeout: 20 * 60 * 1000,
});
export const FULL_POLICY = fullPolicy('https://github.com/example/pagelantern-updates/releases');
export function checkFull(info, publicKey, policy = FULL_POLICY) {
  const ok = info && typeof info === 'object' && FV.test(info.version) && Number.isInteger(info.starter) && info.starter >= 1 && /^[0-9a-f]{64}$/.test(info.sha256)
    && Number.isInteger(info.size) && info.size > 0 && info.size <= FULL_MAX && info.url === policy.expectedUrl(info.version) && typeof info.signature === 'string'
    && crypto.verify(null, fullSignedText(info), publicKey, Buffer.from(info.signature, 'base64'));
  if (!ok) throw new Error("The full update isn't signed correctly, so it was refused.");
  return info;
}
// Streams the zip to `file`, checks every redirect hop, the size cap and the sha256. Nothing is extracted or run here.
export async function downloadFull({ fetch, info, file, policy = FULL_POLICY, onProgress = () => {} }) {
  let url = info.url, res;
  for (let hop = 0; ; hop++) {
    if (hop > 5) throw new Error('Too many redirects.');
    const u = new URL(url);
    if (!policy.protocols.includes(u.protocol) || u.username || u.password || !(hop === 0 ? policy.first : policy.redirect).includes(u.hostname)) throw new Error('The download address is not allowed.');
    res = await fetch(url, { redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(policy.timeout) });
    if ([301, 302, 303, 307, 308].includes(res.status)) { const l = res.headers.get('location'); if (!l) throw new Error('Bad redirect.'); url = new URL(l, url).href; continue; }
    break;
  }
  if (res.status !== 200 || !res.body) throw new Error(`The download server returned ${res.status}.`);
  const len = Number(res.headers.get('content-length')); if (len && len !== info.size) throw new Error("The download size doesn't match the signed update.");
  const h = crypto.createHash('sha256'); let n = 0, last = -1; const part = `${file}.part`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    await pipeline(Readable.fromWeb(res.body), async function* (src) {
      for await (const c of src) { n += c.length; if (n > info.size || n > FULL_MAX) throw new Error('The download is bigger than signed.'); h.update(c); const p = Math.floor(n * 100 / info.size); if (p !== last) { last = p; onProgress(p); } yield c; }
    }, fs.createWriteStream(part, { flags: 'w' }));
    if (n !== info.size || h.digest('hex') !== info.sha256) throw new Error("The download doesn't match the signed update, so it was refused.");
    fs.renameSync(part, file);
  } catch (e) { fs.rmSync(part, { force: true }); throw e; }
}

// ---- minimal zip reader: no zip64, no encryption, no symlinks, no absolute or ".." paths, sizes and CRC checked ----
export const ZIP_LIM = { entries: 5000, total: 1.5e9, file: 1e9 };
export function listZip(file, lim = ZIP_LIM) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, tail = Buffer.alloc(Math.min(size, 65557)); fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    let e = -1; for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('Not a zip file.');
    const n = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    if (n === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) throw new Error('zip64 is not supported.');
    if (n < 1 || n > lim.entries || cdOff + cdSize > size) throw new Error('Bad zip.');
    const cd = Buffer.alloc(cdSize); fs.readSync(fd, cd, 0, cdSize, cdOff);
    const out = [], seen = new Set(); let p = 0, total = 0;
    for (let i = 0; i < n; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new Error('Bad zip.');
      const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16), csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
      const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32), ext = cd.readUInt32LE(p + 38), lho = cd.readUInt32LE(p + 42);
      if (p + 46 + nl + xl + cl > cd.length) throw new Error('Bad zip.');
      const name = cd.toString('utf8', p + 46, p + 46 + nl); p += 46 + nl + xl + cl;
      const dir = name.endsWith('/'), segs = name.replace(/\/$/, '').split('/');
      if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || segs.some((s) => s === '' || s === '.' || s === '..' || /[:<>"|?*\x00-\x1f]/.test(s) || /[. ]$/.test(s))) throw new Error(`Unsafe path in the zip: ${name.slice(0, 60)}`);
      const mode = (ext >>> 16) & 0xf000; if (mode && mode !== 0x8000 && mode !== 0x4000) throw new Error('The zip has a link or special file.');
      if (flags & 1) throw new Error('Encrypted zip.');
      if (!dir && method !== 0 && method !== 8) throw new Error('Unsupported zip method.');
      if (csize === 0xffffffff || usize === 0xffffffff) throw new Error('zip64 is not supported.');
      if (usize > lim.file || (total += usize) > lim.total) throw new Error('The zip is too big when unpacked.');
      const key = name.toLowerCase(); if (seen.has(key)) throw new Error('Duplicate name in the zip.'); seen.add(key);
      out.push({ name, dir, method, crc, csize, usize, lho, mode: (ext >>> 16) & 0o777 });
    }
    return { entries: out, size };
  } finally { fs.closeSync(fd); }
}
export async function extractZip(file, dest, lim = ZIP_LIM) {
  const { entries, size } = listZip(file, lim), root = path.resolve(dest);
  fs.mkdirSync(root, { recursive: true });
  const fd = fs.openSync(file, 'r'); const hdr = Buffer.alloc(30);
  try {
    for (const en of entries) {
      const out = path.resolve(root, ...en.name.split('/'));
      if (out !== root && !out.startsWith(root + path.sep)) throw new Error('Unsafe path in the zip.');
      if (en.dir) { fs.mkdirSync(out, { recursive: true }); continue; }
      fs.readSync(fd, hdr, 0, 30, en.lho); if (hdr.readUInt32LE(0) !== 0x04034b50) throw new Error('Bad zip.');
      const start = en.lho + 30 + hdr.readUInt16LE(26) + hdr.readUInt16LE(28);
      if (start + en.csize > size) throw new Error('Bad zip.');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      if (en.csize === 0) { if (en.usize !== 0) throw new Error('A file in the zip is damaged.'); fs.writeFileSync(out, '', { flag: 'wx' }); continue; }
      const stages = [fs.createReadStream(file, { start, end: start + en.csize - 1 })];
      if (en.method === 8) stages.push(zlib.createInflateRaw());
      const check = async function* (src) {
        let n = 0, c = 0;
        for await (const ch of src) { n += ch.length; if (n > en.usize) throw new Error('The zip lies about a size.'); c = zlib.crc32(ch, c); yield ch; }
        if (n !== en.usize || c !== en.crc) throw new Error('A file in the zip is damaged.');
      };
      await pipeline(...stages, check, fs.createWriteStream(out, { flags: 'wx' }));
      if (process.platform !== 'win32' && en.mode) fs.chmodSync(out, en.mode & 0o755 | 0o200);   // keep the executable bit on Linux (Windows has none)
    }
  } finally { fs.closeSync(fd); }
  return entries.length;
}

// ---- the swap helper: waits for the app to exit, swaps folders, starts the new one, goes back if anything fails ----
export const pathSafe = (p, platform) => typeof p === 'string' && p.length < 400 && !/[\0\r\n"]/.test(p) && (platform !== 'win32' || !/[%^!&|<>]/.test(p));
export function swapScript(platform, o) {
  for (const v of [o.appDir, o.newDir, o.oldDir, o.exe, o.stamp]) if (!pathSafe(v, platform)) throw new Error('Unsafe path for the update helper.');
  if (!Number.isInteger(o.pid) || o.pid < 1) throw new Error('Bad pid.');
  if (platform === 'win32') return [
    '@echo off', 'setlocal enableextensions', `set "PID=${o.pid}"`, `set "APP=${o.appDir}"`, `set "NEW=${o.newDir}"`, `set "OLD=${o.oldDir}"`, `set "EXE=${o.exe}"`, `set "STAMP=${o.stamp}"`,
    'set /a N=0', ':wait', 'tasklist /FI "PID eq %PID%" /NH 2>nul | find "%PID%" >nul', 'if errorlevel 1 goto swap', 'set /a N+=1', 'if %N% GEQ 60 goto end', 'ping -n 2 127.0.0.1 >nul', 'goto wait',
    ':swap', 'if exist "%OLD%" rmdir /s /q "%OLD%"', 'set /a T=0', ':try', 'move "%APP%" "%OLD%" >nul 2>&1 && goto moved', 'set /a T+=1', 'if %T% GEQ 20 goto fail', 'ping -n 2 127.0.0.1 >nul', 'goto try',
    ':moved', 'move "%NEW%" "%APP%" >nul 2>&1 && goto done', 'move "%OLD%" "%APP%" >nul 2>&1', 'goto fail',
    ':done', 'del "%STAMP%" >nul 2>&1', 'start "" "%APP%\\%EXE%"', 'goto end',
    ':fail', 'if exist "%NEW%" rmdir /s /q "%NEW%"', 'del "%STAMP%" >nul 2>&1', 'start "" "%APP%\\%EXE%"', ':end', '',
  ].join('\r\n');
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    '#!/bin/sh', `PID=${o.pid}`, `APP=${q(o.appDir)}`, `NEW=${q(o.newDir)}`, `OLD=${q(o.oldDir)}`, `EXE=${q(o.exe)}`, `STAMP=${q(o.stamp)}`,
    'start() { "$APP/$EXE" >/dev/null 2>&1 & }',
    'n=0; while kill -0 "$PID" 2>/dev/null; do n=$((n+1)); [ "$n" -ge 60 ] && exit 0; sleep 1; done',
    'rm -rf "$OLD"', 't=0',
    'until mv "$APP" "$OLD" 2>/dev/null; do t=$((t+1)); if [ "$t" -ge 20 ]; then rm -rf "$NEW"; rm -f "$STAMP"; start; exit 0; fi; sleep 1; done',
    'if mv "$NEW" "$APP"; then rm -f "$STAMP"; start; else mv "$OLD" "$APP"; rm -rf "$NEW"; rm -f "$STAMP"; start; fi', '',
  ].join('\n');
}

// ---- the full-update manager used by app.mjs ----
export function createFull({ fetch, publicKey, baseUrl, root, appDir, exe, running, policy = FULL_POLICY, platform = process.platform, spawn }) {
  const stage = `${appDir}.new`, oldDir = `${appDir}.old`, stamp = path.join(root, 'staged.json');
  let cached = null;
  const readStamp = () => { try { const s = JSON.parse(fs.readFileSync(stamp, 'utf8')); return FV.test(s.version) && /^[0-9a-f]{64}$/.test(s.sha256) ? s : null; } catch { return null; } };
  const api = {
    stage, oldDir, stamp,
    // Reads and verifies full.json for the version latest.json announced. Only a check: nothing is downloaded.
    async info(version) {
      if (cached && cached.version === version) return cached;
      let res; try { res = await fetch(baseUrl + 'full.json', { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000) }); } catch { throw new Error("Couldn't reach the update site. Check your internet."); }
      if (!res.ok) throw new Error(`The full update isn't published yet (${res.status}).`);
      const text = await res.text(); if (text.length > 20_000) throw new Error('Bad full.json.');
      const info = checkFull(JSON.parse(text), publicKey, policy);
      if (info.version !== version || !fullNewer(info.version, running)) throw new Error("The full update doesn't match the announced version.");
      return (cached = info);
    },
    // Can the folder be swapped? Needs a writable parent and plain paths.
    canSwap() {
      try {
        if (![appDir, stage, oldDir, exe, root].every((p) => pathSafe(p, platform))) return false;
        fs.rmSync(stage, { recursive: true, force: true }); fs.mkdirSync(stage); fs.rmSync(stage, { recursive: true, force: true }); return true;
      } catch { return false; }
    },
    // A finished, verified download from an earlier run of this app (kept until the swap).
    staged(version) { const s = readStamp(); return !!s && (!version || s.version === version) && fullNewer(s.version, running) && fs.existsSync(path.join(stage, exe)) ? s : null; },
    async download(info, onProgress) {
      const zip = path.join(root, `vellum-full-${info.version}.zip`);
      fs.rmSync(stamp, { force: true });
      try {
        await downloadFull({ fetch, info, file: zip, policy, onProgress });
        fs.rmSync(stage, { recursive: true, force: true });
        await extractZip(zip, stage);
        if (!fs.statSync(path.join(stage, exe)).isFile()) throw new Error('The update has no app file.');
        fs.writeFileSync(stamp, JSON.stringify({ version: info.version, sha256: info.sha256 }));
      } catch (e) { fs.rmSync(stage, { recursive: true, force: true }); throw e; }
      finally { fs.rmSync(zip, { force: true }); fs.rmSync(`${zip}.part`, { force: true }); }
    },
    // Starts the helper and returns true; the caller then exits. False = nothing started, restart normally.
    apply(pid = process.pid) {
      if (!api.staged()) return false;
      try {
        const file = path.join(root, platform === 'win32' ? 'swap.cmd' : 'swap.sh');
        fs.writeFileSync(file, swapScript(platform, { pid, appDir, newDir: stage, oldDir, exe, stamp }), { mode: 0o700 });
        const child = platform === 'win32' ? spawn('cmd.exe', ['/d', '/c', file], { detached: true, stdio: 'ignore', windowsHide: true, cwd: root }) : spawn('/bin/sh', [file], { detached: true, stdio: 'ignore', cwd: root });
        child.unref(); return true;
      } catch { return false; }
    },
    // After a successful start of the new version: forget the staged note and delete the old folder.
    cleanup() { const s = readStamp(); if (s && !fullNewer(s.version, running)) fs.rmSync(stamp, { force: true }); fs.rmSync(oldDir, { recursive: true, force: true }); },
  };
  return api;
}
// ---- FULL-CORE END ----

export async function start({ dir, baseDir, version, updater, restart, config }) {
  const CFG = config || LEGACY_CONFIG || { cloud: { enabled: false, url: '' }, updates: { enabled: false } };   // from pagelantern.config.json, read by main.mjs (everything off if missing)
  const roots = [path.join(dir, 'www'), path.join(baseDir, 'www')]; // updated files first, then the full download (vendor/ lives only there)
  const pending = [];
  let win = null, ready = false;

  protocol.handle('reader', async (req) => {
    const u = new URL(req.url);
    let p = decodeURIComponent(u.pathname); if (p === '/' || p === '') p = '/index.html';
    if (u.host !== 'app' || p.includes('\0') || p.includes('\\') || p.split('/').includes('..')) return new Response('Not found', { status: 404 });
    if (p.startsWith('/tts/')) {   // narrator voice files: allowlisted downloads only (see TTS-CORE); the page can't reach any other address
      if (req.method !== 'GET') return new Response('GET only', { status: 405 });
      const r = await ttsFetch(p.slice(5));
      if (r.status !== 200) return new Response(r.status === 404 ? 'Not found' : 'Could not download', { status: r.status === 404 ? 404 : 502, headers: { 'cache-control': 'no-store' } });
      const h = { 'content-type': r.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' }; if (r.length) h['content-length'] = String(r.length);
      return new Response(r.body, { headers: h });
    }
    for (const root of roots) {
      const f = path.join(root, p);
      if (!f.startsWith(root + path.sep)) continue;
      try {
        if (!fs.statSync(f).isFile()) continue;
        return new Response(fs.readFileSync(f), { headers: { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'content-security-policy': p === '/js/tts-worker.js' ? WORKER_CSP : CSP, 'cache-control': 'no-store', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' } });   // isolation lets the narrator's voice engine use several CPU threads
      } catch {}
    }
    return new Response('Not found', { status: 404 });
  });

  // No remote content, no permissions.
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: d.webContentsId != null && !/^(reader:|data:|blob:|devtools:)/.test(d.url) })); // page requests only; the updater's own fetch is in the main process
  ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);

  const files = (argv) => argv.slice(1).filter((a) => /\.(epub|pdf)$/i.test(a) && !a.startsWith('-') && fs.existsSync(a));
  function send(f) {
    try {
      if (fs.statSync(f).size > MAX_OPEN) return;
      const item = { name: path.basename(f), data: new Uint8Array(fs.readFileSync(f)) };
      if (ready && win && !win.isDestroyed()) win.webContents.send('reader:open', item); else pending.push(item);
    } catch {}
  }

  // Two steps, always (v1.8.2): "reader:update" only CHECKS (nothing is downloaded), "reader:download" downloads after the user pressed Download, "reader:restart" applies after the user pressed Restart.
  const dev = !app.isPackaged;
  const UPD = CFG.updates;   // { enabled, feed, publicKey, releases }: the update feed is off unless pagelantern.config.json turns it on
  const policy = UPD.enabled && UPD.releases ? fullPolicy(UPD.releases) : null;
  const appDir = path.dirname(process.execPath);
  const full = UPD.enabled ? createFull({ fetch: (...a) => net.fetch(...a), publicKey: crypto.createPublicKey({ key: Buffer.from(UPD.publicKey, 'base64'), format: 'der', type: 'spki' }), baseUrl: UPD.feed,
    root: path.join(app.getPath('userData'), 'full-update'), appDir, exe: path.basename(process.execPath), running: version, spawn, policy: policy || FULL_POLICY }) : null;
  let upd = null, pageOpened = false, busy = null;
  const mb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Math.round(n / 1048576)} MB`);
  async function checkUpdate() {
    upd = null;
    if (!UPD.enabled || !updater) return { state: 'off', message: 'Updates are turned off in this copy of Pagelantern.' };
    const found = await updater.check(version);
    if (found.state === 'latest') return { state: 'latest', message: `Up to date (v${version}).` };
    if (found.state === 'bad') return { state: 'bad', message: `Version ${found.version} didn't start properly here, so it was skipped.` };
    if (found.state === 'ready') return { state: 'ready', version: found.version, message: `Update v${found.version} is ready. Restart to use it.` };
    if (found.state === 'full') {
      if (dev || !policy || !full.canSwap()) {   // can't swap the app folder (e.g. Program Files): send the user to the download page, once per launch
        if (!pageOpened && !dev && policy) { pageOpened = true; shell.openExternal(policy.page); }
        return { state: 'full', message: `Version ${found.version} needs a new full download of Pagelantern${policy ? ': ' + policy.page : '.'}` };
      }
      if (full.staged(found.version)) return { state: 'ready', version: found.version, message: `Update v${found.version} is ready. Restart to use it.` };
      const info = await full.info(found.version);
      upd = { full: true, info, version: info.version };
      return { state: 'available', full: true, version: info.version, size: info.size, message: `Update v${info.version} (${mb(info.size)}) is ready to download.` };
    }
    const sz = found.info && Number.isInteger(found.info.size) && found.info.size > 0 && found.info.size <= 5 * 1024 * 1024 ? found.info.size : 0;   // size is for display only (not signed); the download is still checked by its signed sha256
    upd = { version: found.version };
    return { state: 'available', version: found.version, size: sz, message: `Update v${found.version}${sz ? ` (${mb(sz)})` : ''} is ready to download.` };
  }
  ipcMain.handle('reader:config', () => ({ cloud: { enabled: CFG.cloud.enabled }, updates: { enabled: UPD.enabled } }));   // what the page may show; the addresses stay in this process
  ipcMain.handle('reader:update', async () => { try { return await checkUpdate(); } catch (e) { return { state: 'error', message: String(e?.message || e) }; } });
  ipcMain.handle('reader:download', (e) => {
    if (!win || e.sender !== win.webContents) return { state: 'error', message: 'Not allowed' };
    if (busy) return busy;
    const send = (p) => { try { if (!win.isDestroyed()) win.webContents.send('reader:progress', p); } catch {} };
    return (busy = (async () => {
      try {
        if (!upd) { const c = await checkUpdate(); if (c.state === 'ready') return c; if (!upd) return c; }
        const job = upd; send(0);
        if (job.full) await full.download(job.info, send);
        else await updater.install(version);
        send(100);
        return { state: 'ready', version: job.version, message: `Update v${job.version} is ready. Restart to use it.` };
      } catch (err) { return { state: 'error', message: `The update could not be downloaded (${String(err?.message || err).slice(0, 120)}). Try again later.` }; }
      finally { busy = null; }
    })());
  });
  ipcMain.handle('reader:gutenberg', (e, p) => (win && e.sender === win.webContents ? gutenberg(p) : { ok: false, error: 'Not allowed' }));
  ipcMain.handle('reader:lib', async (e, key, p) => {
    if (!win || e.sender !== win.webContents || !['ia', 'ws'].includes(key)) return { ok: false, error: 'Not allowed' };
    const r = await libFetch(key, String(p));
    return r.status === 200 ? { ok: true, type: r.type, data: r.body } : { ok: false, status: r.status, error: r.status === 404 ? 'Not found' : r.status === 403 ? 'That book is not free to download' : 'The library did not answer. Are you online?' };
  });
  ipcMain.handle('reader:dictionary', (e, w) => (win && e.sender === win.webContents ? dictionary(w) : { ok: false, status: 403, error: 'Not allowed' }));
  ipcMain.handle('reader:cloud', (e, r) => (win && e.sender === win.webContents && CFG.cloud.enabled ? cloudCall(r, fetch, CFG.cloud.url) : { status: 403, type: 'application/json', data: new TextEncoder().encode('{"ok":false}') }));
  const tokFile = path.join(app.getPath('userData'), 'cloud-token.bin');   // device token: encrypted with the system's secret store (Windows: DPAPI)
  ipcMain.handle('reader:cloudtoken', (e, op, val) => {
    if (!win || e.sender !== win.webContents) return null;
    try {
      if (op === 'get') { if (!fs.existsSync(tokFile)) return null; const b = fs.readFileSync(tokFile); const t = b.subarray(0, 6).toString() === 'plain:' ? b.subarray(6).toString() : safeStorage.decryptString(b); return /^[a-f0-9]{64}$/.test(t) ? t : null; }
      if (op === 'set' && typeof val === 'string' && /^[a-f0-9]{64}$/.test(val)) { fs.writeFileSync(tokFile, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(val) : Buffer.concat([Buffer.from('plain:'), Buffer.from(val)]), { mode: 0o600 }); return true; }
      if (op === 'clear') { fs.rmSync(tokFile, { force: true }); return true; }
    } catch {}
    return null;
  });
  ipcMain.handle('reader:restart', () => { if (!dev && full && full.apply()) { app.exit(0); return; } restart(); });
  ipcMain.on('reader:ready', (e) => { if (win && e.sender === win.webContents) { ready = true; for (const i of pending.splice(0)) win.webContents.send('reader:open', i); } });

  const here = (f) => path.join(dir, f);
  win = new BrowserWindow({
    title: 'Pagelantern', width: 1280, height: 800, minWidth: 1000, minHeight: 700, show: false, autoHideMenuBar: true, backgroundColor: '#f4f1ec',
    icon: path.join(baseDir, 'build/icon.png'),
    webPreferences: { preload: here('preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false },
  });
  win.removeMenu(); win.setMenuBarVisibility(false);
  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => { if (externalOk(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (!url.startsWith('reader://app/')) { e.preventDefault(); if (externalOk(url)) shell.openExternal(url); } });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.once('did-finish-load', () => setTimeout(() => { if (updater) updater.healthy(); if (!dev && full) try { full.cleanup(); } catch {} }, 1500));
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.on('page-title-updated', (e) => e.preventDefault());

  app.on('second-instance', (_e, argv) => { if (win.isMinimized()) win.restore(); win.focus(); files(argv).forEach(send); });
  app.on('window-all-closed', () => app.quit());
  for (const f of files(process.argv)) send(f);
  await win.loadURL('reader://app/index.html');
  return win;
}
