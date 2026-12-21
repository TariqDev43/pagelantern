// Narrator voice engine: Kokoro-82M (Apache-2.0) running in this worker, so the page never freezes.
// The engine itself (kokoro-js 1.2.1, an OPTIONAL download: not part of this project's files) is fetched through the app's own allowlisted /tts/engine/ route,
// checked against a pinned sha256 (here again, after the route checked it), kept in the Cache API and only then imported. Without it this worker answers 'noengine'
// and the page keeps working with the device's own voices. Voice files come through the same route (the app, not this page, talks to Hugging Face).
let KokoroTTS = null, env = null;
const ENGINE_SHA = '6067712fe4c43cdb36c762f860a5ab8d96ea1d9c8882466438eb9f3d0d20be8f', ENGINE_PATH = 'engine/kokoro.web.js', ENGINE_SIZE = 2135146;

const ROOT = new URL('../tts/', import.meta.url).href;                  // <app root>/tts/  (local server: /tts/, desktop: reader://app/tts/)
const HF = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';
const post = (m, t) => self.postMessage(m, t || []);
const WASM_SIZE = 21596019;

// 1) Hugging Face addresses are answered by our own route (no cookies, nothing else is reachable). 2) The small ONNX runtime file is kept in the Cache API.
const realFetch = self.fetch.bind(self);
self.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith(HF)) return realFetch(ROOT + 'hf/' + url.slice(HF.length), { signal: init?.signal, credentials: 'omit' });
  if (url.startsWith(ROOT + 'ort/')) {
    const key = 'https://vellum.invalid/' + url.slice(ROOT.length), cache = await caches.open('vellum-tts-v1');
    let hit = await cache.match(key);
    if (!hit) {
      const r = await realFetch(url, { credentials: 'omit' });
      if (!r.ok || !r.body) return r;
      let loaded = 0; const total = Number(r.headers.get('content-length')) || WASM_SIZE;
      const counted = r.body.pipeThrough(new TransformStream({ transform(c, ctl) { loaded += c.byteLength; post({ t: 'progress', file: 'engine', loaded, total }); ctl.enqueue(c); } }));
      await cache.put(key, new Response(counted, { headers: { 'content-type': 'application/wasm', 'content-length': String(total) } }));
      hit = await cache.match(key);
    }
    return new Response(hit.body, { headers: { 'content-type': 'application/wasm', 'content-length': hit.headers.get('content-length') || String(WASM_SIZE) } });
  }
  return realFetch(input, init);
};
const sha256 = async (buf) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join('');
/** Loads the engine: from the device cache (checked again), else, only when the page said Download, from the route. A wrong hash is never cached or run. */
async function loadEngine(allowDownload) {
  const key = 'https://vellum.invalid/' + ENGINE_PATH, cache = await caches.open('vellum-tts-v1');
  let buf = null; const hit = await cache.match(key);
  if (hit) { const b = await hit.arrayBuffer(); if ((await sha256(b)) === ENGINE_SHA) buf = b; else await cache.delete(key); }
  if (!buf) {
    if (!allowDownload) { const e = new Error('Natural voices are not installed'); e.code = 'noengine'; throw e; }
    const r = await realFetch(ROOT + ENGINE_PATH, { credentials: 'omit' });
    if (!r.ok || !r.body) throw new Error('The voice engine could not be downloaded (' + r.status + ')');
    const parts = [], rd = r.body.getReader(); let loaded = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); loaded += value.byteLength; post({ t: 'progress', file: 'engine-js', loaded, total: ENGINE_SIZE }); }
    buf = await new Blob(parts).arrayBuffer();
    if ((await sha256(buf)) !== ENGINE_SHA) throw new Error('The downloaded voice engine did not match its checksum, so it was not used');
    await cache.put(key, new Response(buf, { headers: { 'content-type': 'text/javascript' } }));
  }
  const url = URL.createObjectURL(new Blob([buf], { type: 'text/javascript' }));
  try { return await import(url); } finally { URL.revokeObjectURL(url); }
}

let tts = null, chain = Promise.resolve(), device = 'wasm', threads = 1;
const seen = {};
const progress = (p) => {
  if (!p || !p.file) return;
  if (p.status === 'progress') { seen[p.file] = p.total || seen[p.file] || 0; post({ t: 'progress', file: p.file, loaded: p.loaded, total: p.total || 0 }); }
  else if (p.status === 'done') post({ t: 'progress', file: p.file, loaded: seen[p.file] || 1, total: seen[p.file] || 0 });   // 'done' carries no size: keep the one seen while downloading
};

async function init({ useGpu, allowDownload }) {
  const t0 = performance.now();
  if (!KokoroTTS) {
    const mod = await loadEngine(!!allowDownload); KokoroTTS = mod.KokoroTTS; env = mod.env;
    env.wasmPaths = { mjs: new URL('./ort-jsep.js', import.meta.url).href, wasm: ROOT + 'ort/ort-wasm-simd-threaded.jsep.wasm' };
  }
  // Several CPU threads need cross-origin isolation (the page sends COOP/COEP); without it the engine runs on one thread.
  threads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (self.navigator?.hardwareConcurrency || 2) - 1)) : 1;
  try { env.backends.onnx.wasm.numThreads = threads; } catch {}
  device = useGpu && self.navigator && 'gpu' in self.navigator ? 'webgpu' : 'wasm';
  const dtype = device === 'webgpu' ? 'fp32' : 'q8';   // q8 = model_quantized.onnx (92 MB); the GPU needs the full 326 MB model
  try { tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype, device, progress_callback: progress }); }
  catch (e) {
    if (device !== 'webgpu') throw e;
    device = 'wasm'; tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'wasm', progress_callback: progress });
  }
  post({ t: 'ready', device, threads: device === 'wasm' ? threads : 1, ms: Math.round(performance.now() - t0) });
}

self.onmessage = (e) => {
  const m = e.data;
  chain = chain.then(async () => {
    try {
      if (m.t === 'init') { if (!tts) await init(m); else post({ t: 'ready', device, threads, ms: 0 }); }
      else if (m.t === 'synth') {
        if (!tts) throw new Error('Voice is not loaded');
        const t0 = performance.now();
        const a = await tts.generate(m.text, { voice: m.voice, speed: m.speed });
        const samples = a.audio, ms = Math.round(performance.now() - t0);
        post({ t: 'audio', id: m.id, samples, sr: a.sampling_rate, ms }, [samples.buffer]);
      } else if (m.t === 'cancel') { /* queued synth messages are dropped by the page (it ignores their answers) */ }
    } catch (err) { post(err?.code === 'noengine' ? { t: 'noengine' } : { t: 'error', id: m.id, message: String(err?.message || err).slice(0, 300) }); }
  });
};
post({ t: 'boot' });
