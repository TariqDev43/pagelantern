// Narrator (read aloud). Natural voice = Kokoro-82M in a worker (js/tts-worker.js); fallback = the device's own voices (speechSynthesis).
// Read-ahead (v1.7.1): the voice engine works ahead of the playhead (about a minute of audio), clips are cached on the device and played back to back.
// The page highlights the sentence, turns pages and remembers the last sentence read for each book.
import { splitSentences, blankRanges, speakable, assemble, pauseKinds } from './narrator-split.js';
import { classifyNode, wordTokens, alignWords, wordTimings, wordAt, trimSilence, shortenPauses } from './narrator-text.js';
import { cacheKey, buildClips, RtfMeter, rtfLabel, planNext, startDecision, nextStart, timeStretch, findResume, resumeLabel, resumeRecord, pickStart, pauseSec, firstLimit, TARGET_SEC } from './narrator-queue.js';
import { getClip, putClip, hasClip, cacheInfo, clearCache, getResume, putResume } from './voice-cache.js';

const KEY = 'reader.narr';
export const KOKORO_VOICES = [['af_heart', 'Heart', 'US, female'], ['af_bella', 'Bella', 'US, female'], ['af_sarah', 'Sarah', 'US, female'], ['am_michael', 'Michael', 'US, male'], ['am_adam', 'Adam', 'US, male'], ['bf_emma', 'Emma', 'UK, female'], ['bf_isabella', 'Isabella', 'UK, female'], ['bm_george', 'George', 'UK, male'], ['bm_fable', 'Fable', 'UK, male']];
const HF = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';
const SIZE_MB = { wasm: 117, gpu: 347 };   // voice files + the 2 MB engine
const ENGINE_KEY = 'https://vellum.invalid/engine/kokoro.web.js', ENGINE_MB = 2;   // where tts-worker.js keeps the engine (same cache as the ONNX file; the names stay so installed copies keep what they downloaded)
const BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,div,section,td,th,tr,pre,figcaption,dt,dd';
const PALETTE = { l: { amber: '#e0a000', green: '#3fae5f', blue: '#3b82d6', pink: '#d9568f', grey: '#808890' }, d: { amber: '#c58a10', green: '#3f9a5f', blue: '#4a7fcf', pink: '#c0527f', grey: '#7a8088' } };   // contrast with the page text checked on every theme (AA, >= 4.5:1)
const COLOR_NAMES = ['amber', 'green', 'blue', 'pink', 'grey', 'off'];
const $ = (s) => document.querySelector(s);
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

/* ---- engine 1: Kokoro in a worker ---- */
class KokoroEngine {
  constructor(onProgress) { this.onProgress = onProgress; this.w = null; this.ready = null; this.wait = new Map(); this.id = 0; this.files = {}; this.device = 'wasm'; this.ctx = null; this.meta = {}; }
  async installed() { try { const c = await caches.open('vellum-tts-v1'); return !!(await c.match(ENGINE_KEY)); } catch { return false; } }   // the optional voice engine file (checked again by the worker before it runs)
  async cached(gpu) { try { const c = await caches.open('transformers-cache'); return !!(await c.match(HF + (gpu ? 'onnx/model.onnx' : 'onnx/model_quantized.onnx'))); } catch { return false; } }
  start(gpu, allowDownload) {
    if (this.ready) return this.ready;
    this.ready = new Promise((ok, no) => {
      const w = this.w = new Worker(new URL('./tts-worker.js', import.meta.url), { type: 'module' });
      w.onerror = (e) => { no(new Error('The voice engine could not start' + (e.message ? ': ' + e.message : ''))); this.dispose(); };
      w.onmessage = (e) => {
        const m = e.data;
        if (m.t === 'progress') { this.files[m.file] = [m.loaded, m.total]; this.onProgress(this.files); }
        else if (m.t === 'noengine') { const e = new Error('Natural voices are not installed'); e.code = 'noengine'; no(e); this.dispose(); }
        else if (m.t === 'ready') { this.device = m.device; this.meta.loadMs = m.ms; this.meta.threads = m.threads || 1; ok(); }
        else if (m.t === 'audio') { const p = this.wait.get(m.id); if (p) { this.wait.delete(m.id); this.meta.lastMs = m.ms; this.meta.lastAudio = m.samples.length / m.sr; p.ok({ samples: m.samples, sr: m.sr }); } }
        else if (m.t === 'error') { if (m.id != null) { const p = this.wait.get(m.id); if (p) { this.wait.delete(m.id); p.no(new Error(m.message)); } } else { no(new Error(m.message)); this.dispose(); } }
      };
      w.postMessage({ t: 'init', useGpu: !!gpu, allowDownload: !!allowDownload });
    });
    this.ready.catch(() => {});
    return this.ready;
  }
  synth(text, voice, speed) { return new Promise((ok, no) => { const id = ++this.id; this.wait.set(id, { ok, no }); this.w.postMessage({ t: 'synth', id, text, voice, speed }); }); }
  dispose() { try { this.w?.terminate(); } catch {} this.w = null; this.ready = null; for (const p of this.wait.values()) p.no(new Error('stopped')); this.wait.clear(); this.files = {}; }
}

/**
 * The page text as a flat list of events for `assemble` (narrator-split.js): text nodes (with whether they are read) and <br>.
 * A "block" is a paragraph, heading, list item or table cell, or any element the page shows as a block (not floated: a drop cap is part of its word).
 */
export function collectEvents(flow, readNotes) {
  const events = [], kinds = new Map(), isB = new Map(), ids = new Map();
  const kindOf = (e) => { if (kinds.has(e)) return kinds.get(e); const t = e.tagName.toLowerCase(), k = classifyNode({ tag: t, cls: e.getAttribute('class') || '', epubType: e.getAttribute('epub:type') || '', role: e.getAttribute('role') || '', href: e.getAttribute('href') || '', text: t === 'a' || t === 'sup' ? e.textContent : '' }); kinds.set(e, k); return k; };
  const unspoken = (el) => { for (let e = el; e && e !== flow; e = e.parentElement) { const k = kindOf(e); if (k === 'marker' || k === 'pagenum' || (k === 'footnote' && !readNotes) || /^(script|style|nav)$/i.test(e.tagName)) return true; } return false; };
  const blocky = (e) => {
    let v = isB.get(e); if (v !== undefined) return v;
    const cs = getComputedStyle(e), floated = cs.float !== 'none' || cs.position === 'absolute' || cs.position === 'fixed';
    v = e.matches(BLOCK) ? !(floated && /^(div|section)$/i.test(e.tagName)) : !floated && /^(block|flex|grid|list-item|table|flow-root)/.test(cs.display);
    isB.set(e, v); return v;
  };
  const blockOf = (el) => { for (let e = el; e && e !== flow; e = e.parentElement) if (blocky(e)) return e; return null; };
  const idOf = (b) => { if (!b) return 0; let i = ids.get(b); if (!i) ids.set(b, i = ids.size + 1); return i; };
  const kindOfBlock = (b) => { if (!b) return 'p'; const t = b.tagName.toLowerCase(); return /^h[1-6]$/.test(t) || b.getAttribute('role') === 'heading' || /\b(title|subtitle|bridgehead)\b/.test(b.getAttribute('epub:type') || '') ? 'h' : t === 'li' ? 'li' : 'p'; };
  const w = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, { acceptNode: (n) => (n.nodeType === 3 || n.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
  let n;
  while ((n = w.nextNode())) {
    const pe = n.nodeType === 3 ? n.parentElement : n.parentElement, b = pe ? blockOf(pe) : null;
    if (n.nodeType === 1) { events.push({ t: 'br', block: idOf(b) }); continue; }
    events.push({ t: 'text', data: n.data, spoken: !(pe && unspoken(pe)), block: idOf(b), kind: kindOfBlock(b), node: n });
  }
  return events;
}

/* ---- audio output: clips are scheduled back to back on the Web Audio clock (start times, not "ended" events), so there is no gap between them ---- */
class Player {
  constructor() { this.ctx = null; this.reset(); this.timer = 0; this.paused = false; }
  reset() {
    for (const it of this.items || []) { try { it.src.onended = null; it.src.stop(); } catch {} }
    this.items = []; this.pending = []; this.armed = false; this.endTime = 0; this.nextAt = 0; this.finished = false; this.gapSec = 0; this.gaps = 0; this.onFrame = null; this.onStart = null; this.onDrain = null; this.announced = 0;
  }
  ensure() { if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)(); if (this.ctx.state === 'suspended' && !this.paused) this.ctx.resume(); return this.ctx; }
  /** seconds of audio made but not yet played */
  bufferedSec() { const t = this.ctx ? this.ctx.currentTime : 0; return this.armed ? Math.max(0, this.nextAt - t) + this.pending.reduce((a, x) => a + x.dur + x.gap, 0) : this.pending.reduce((a, x) => a + x.dur + x.gap, 0); }
  enqueue(clip, samples, sr, rate, words, gap = 0) {
    const ctx = this.ensure(), x = timeStretch(samples, sr, rate), buf = ctx.createBuffer(1, x.length, sr); buf.copyToChannel(x, 0);
    const it = { clip, dur: buf.duration, gap, buf, start: 0, src: null, said: false, words, w: -2 };
    if (this.armed) this.schedule(it); else this.pending.push(it);
  }
  schedule(it) {
    const ctx = this.ctx, src = ctx.createBufferSource(); src.buffer = it.buf; src.connect(ctx.destination);
    const at = nextStart(ctx.currentTime, this.nextAt); if (this.items.length && at - this.nextAt > 0.03) { this.gapSec += at - this.nextAt; this.gaps++; }   // only a dry buffer counts as a gap: the chosen pauses are in nextAt
    it.start = at; it.src = src; this.endTime = at + it.dur; this.nextAt = this.endTime + it.gap; this.items.push(it); src.start(at);
  }
  go() { if (this.armed) return; this.armed = true; const p = this.pending; this.pending = []; for (const it of p) this.schedule(it); this.run(); }
  run() { if (!this.timer) this.timer = setInterval(() => this.tick(), 20); }
  end() { this.finished = true; }   // no more clips are coming
  tick() {
    const ctx = this.ctx; if (!ctx || !this.armed) return; const now = ctx.currentTime - (ctx.outputLatency || 0);   // what is coming out of the speakers now, not what is being handed to them
    while (this.announced < this.items.length && this.items[this.announced].start <= now) { const it = this.items[this.announced++]; it.said = true; this.onStart?.(it.clip, it); }
    if (this.onFrame && this.announced) { const cur = this.items[this.announced - 1]; if (now < cur.start + cur.dur) this.onFrame(cur, Math.max(0, (now - cur.start) / cur.dur)); }
    if (this.finished && this.announced >= this.items.length && this.items.length && now >= this.endTime) { const f = this.onDrain; this.onDrain = null; f?.('end'); }
  }
  cancel() { clearInterval(this.timer); this.timer = 0; const f = this.onDrain; this.reset(); f?.('stopped'); }
  async pause() { this.paused = true; await this.ctx?.suspend(); }
  async resume() { this.paused = false; await this.ctx?.resume(); }
  playOnce(samples, sr, rate) { return new Promise((ok) => { this.reset(); this.onDrain = ok; this.enqueue({ i: 0, p: 0, last: true }, samples, sr, rate); this.go(); this.end(); }); }
}

/* ---- engine 2: system voices ---- */
const sysVoices = () => (window.speechSynthesis ? speechSynthesis.getVoices().filter((v) => /^en([-_]|$)/i.test(v.lang)) : []);

export function initNarrator(host) {
  const S = Object.assign({ voice: 'k:af_heart', speed: 1, sleep: '0', gpu: false, used: false, fn: true, words: true, hs: 'amber', hw: 'blue' }, load());
  const save = () => localStorage.setItem(KEY, JSON.stringify(S));
  const btn = $('#btnNarr'), bar = $('#narrBar'), nbText = $('#nbText'), nbProg = $('#nbProg'), nbPlay = $('#nbPlay'), nbSys = $('#nbSys'), nbGet = $('#nbGet'), nbNow = $('#nbNow'), diag = $('#narrDiag');
  const kokoro = new KokoroEngine((files) => showProgress(files)), player = new Player(), meter = new RtfMeter();
  const st = { active: false, paused: false, loading: false, gen: 0, sents: [], idx: 0, text: '', nodes: [], expect: null, selfNav: false, sleepAt: 0, err: null, resumeRec: null, resumeBook: null, resumeShown: false, resumeIdx: -1, gate: null };
  const isKokoro = () => host.natural !== false && S.voice.startsWith('k:');
  const rtfNow = () => (meter.rtf != null ? meter.rtf : S.rtf != null ? S.rtf : null);   // measured this session, else the last measurement on this device
  const noVoice = () => { if (host.natural === false && !sysVoices().length) { host.toast('No voice available in this static copy. Natural voices need the local server (node serve.mjs); system voices depend on your device.'); return true; } return false; };
  const supportsHL = !!(window.CSS && CSS.highlights && window.Highlight);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.log('[narr]', ...a);

  /* ---- UI ---- */
  const setIcons = () => {
    const playing = st.active && !st.paused;
    for (const b of [btn, nbPlay]) { b.setAttribute('aria-pressed', String(playing)); b.classList.toggle('on', playing); }
    btn.setAttribute('aria-label', playing ? 'Pause reading' : st.active ? 'Resume reading' : 'Read aloud');
    nbPlay.setAttribute('aria-label', playing ? 'Pause' : st.resumeShown ? 'Resume reading' : 'Play');
    bar.hidden = !(st.active || st.loading || st.err || st.resumeShown);
    if (!st.gate) nbNow.hidden = true;
  };
  const say = (t) => { nbText.textContent = t; };
  const showDiag = () => {
    const r = meter.rtf; const t = r == null ? 'Voice engine: not measured yet (it is measured the first time a sentence is made).' : rtfLabel(r, kokoro.device) + (kokoro.meta.threads > 1 ? `, ${kokoro.meta.threads} threads` : kokoro.device === 'wasm' ? ', 1 thread' : '');
    if (diag) diag.textContent = t;
    if (r != null && r < 1 && navigator.gpu && !S.gpu && diag) diag.textContent += '. Your device has a graphics chip: try "Use the graphics card" below.';
  };
  const showCacheInfo = async () => { const el = $('#narrCacheInfo'); if (!el) return; const c = await cacheInfo(); el.textContent = c.clips ? `${(c.bytes / 1048576).toFixed(0)} MB saved (${c.clips} sentences)` : 'Empty'; };
  function showProgress(files) {
    if (!st.dl) return;   // everything is already on this device: just "Loading the voice…"
    const exp = S.gpu ? SIZE_MB.gpu : SIZE_MB.wasm; let got = 0; for (const k in files) got += files[k][0] || 0;
    const mb = got / 1048576, pct = Math.min(99, Math.round((mb / exp) * 100));
    nbProg.hidden = false; nbProg.value = pct; say(`Downloading voice, ${exp} MB, one time. ${pct}%`);
  }
  function fillVoices() {
    const sel = $('#narrVoice'); sel.textContent = '';
    if (host.natural !== false) {   // natural voices need the server's /tts route (or the desktop app); a plain static copy only offers system voices
      const g1 = document.createElement('optgroup'); g1.label = 'Natural voices (on this device)';
      for (const [id, name, d] of KOKORO_VOICES) { const o = document.createElement('option'); o.value = 'k:' + id; o.textContent = `${name} (${d})`; g1.append(o); }
      sel.append(g1);
    }
    const sv = sysVoices();
    if (sv.length) { const g2 = document.createElement('optgroup'); g2.label = 'System voices'; for (const v of sv) { const o = document.createElement('option'); o.value = 's:' + v.voiceURI; o.textContent = v.name; g2.append(o); } sel.append(g2); }
    if (![...sel.options].some((o) => o.value === S.voice)) S.voice = host.natural !== false ? 'k:af_heart' : ([...sel.options][0]?.value || 'k:af_heart');
    sel.value = S.voice;
  }
  fillVoices(); if (window.speechSynthesis) speechSynthesis.addEventListener?.('voiceschanged', fillVoices);
  const speedO = $('#narrSpeed'); speedO.value = S.speed; $('#narrSpeedO').textContent = S.speed.toFixed(2) + '×';
  $('#narrSleep').value = S.sleep;
  /* highlight colours + toggles (remembered) */
  function applyColors() {
    const r = document.documentElement.style;
    for (const [k, v] of [['ns', S.hs], ['nw', S.hw]]) { r.setProperty(`--${k}-l`, PALETTE.l[v] || 'transparent'); r.setProperty(`--${k}-d`, PALETTE.d[v] || 'transparent'); }
    if (S.hs === 'off') r.setProperty('--nu', 'transparent'); else r.removeProperty('--nu');
  }
  function swatches(box, key) {
    box.textContent = '';
    for (const n of COLOR_NAMES) {
      const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-label', n === 'off' ? 'Off' : n[0].toUpperCase() + n.slice(1)); b.title = b.getAttribute('aria-label');
      b.setAttribute('aria-checked', String(S[key] === n)); if (n === 'off') { b.className = 'off'; b.textContent = 'Off'; } else b.style.setProperty('--sw', PALETTE.l[n]);
      b.addEventListener('click', () => { S[key] = n; save(); applyColors(); swatches(box, key); }); box.append(b);
    }
  }
  swatches($('#narrHlS'), 'hs'); swatches($('#narrHlW'), 'hw'); applyColors();
  $('#narrWords').checked = !!S.words; $('#narrFn').checked = !!S.fn;
  $('#narrWords').addEventListener('change', (e) => { S.words = e.target.checked; save(); if (!S.words) markWord(null); if (st.active) restartHere(st.sents[st.idx]?.s); });
  $('#narrFn').addEventListener('change', (e) => { S.fn = e.target.checked; save(); if (st.active) restartHere(st.sents[st.idx]?.s); else schedulePremake(); });
  if (navigator.gpu) { $('#narrGpuRow').hidden = false; $('#narrGpu').checked = !!S.gpu; }

  /* ---- text model of the open chapter ---- */
  function buildModel() {
    const evs = collectEvents(host.flow, S.fn), a = assemble(evs);
    st.nodes = a.nodes.map((x) => ({ n: evs[x.ei].node, s: x.s, e: x.e })); st.text = a.text;
    const spoken = st.spoken = blankRanges(a.text, a.skips);   // once: same length as the page text, footnote numbers blanked
    st.sents = splitSentences(spoken, a.breaks).map((x) => ({ ...x, say: speakable(spoken.slice(x.s, x.e)) })).filter((x) => /[A-Za-z\u00C0-\u024F]/.test(x.say));
    pauseKinds(st.sents, a.marks, spoken);
  }
  const nodeAt = (off) => { let lo = 0, hi = st.nodes.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (st.nodes[m].s <= off) lo = m; else hi = m - 1; } return st.nodes[lo]; };
  const freshNodes = () => { if (st.nodes.length && (!st.nodes[0].n.isConnected || !st.nodes[st.nodes.length - 1].n.isConnected)) { const keep = st.sents; buildModel(); st.sents = keep; } };
  function rangeOf(s, e) {
    freshNodes(); const a = nodeAt(s), b = nodeAt(Math.max(s, e - 1)); if (!a || !b) return null;
    const r = document.createRange(); r.setStart(a.n, Math.min(a.n.data.length, s - a.s)); r.setEnd(b.n, Math.min(b.n.data.length, e - b.s)); return r;
  }
  const spreadAt = (off) => { freshNodes(); const nd = nodeAt(off); return nd ? host.charSpread(nd.n, Math.min(nd.n.data.length - 1, Math.max(0, off - nd.s))) : 0; };
  const selectionOffset = () => {   // selected text, if any, as an offset into the chapter text (the selection is cleared)
    const sel = getSelection();
    if (sel && !sel.isCollapsed && host.flow.contains(sel.anchorNode)) { const r = sel.getRangeAt(0); const nd = st.nodes.find((x) => x.n === r.startContainer); if (nd) { const o = nd.s + r.startOffset; sel.removeAllRanges(); return o; } }
    return -1;
  };
  function pageTopOffset() {   // the first word on the current page
    const want = host.pos().s, len = st.text.length; let lo = 0, hi = len;
    while (lo < hi) { const mid = (lo + hi) >> 1; let p = mid; while (p < len && /\s/.test(st.text[p])) p++; if (p >= len || spreadAt(p) >= want) hi = mid; else lo = mid + 1; }
    return lo;
  }
  const idxAt = (off) => { const i = st.sents.findIndex((x) => x.e > off); return i < 0 ? st.sents.length : i; };
  /** which sentence Play starts at: chosen spot > saved resume sentence (if it is on this page) > top of the page */
  function chooseIndex(explicitOff) {
    const sOff = explicitOff == null ? selectionOffset() : explicitOff;
    const resumeIdx = findResume(st.sents, st.resumeRec, host.pos().c);
    const onPage = resumeIdx >= 0 && spreadAt(st.sents[resumeIdx].s) === host.pos().s;
    const r = pickStart({ explicit: sOff >= 0 ? idxAt(sOff) : -1, resumeIdx, resumeOnPage: onPage, pageTopIdx: idxAt(pageTopOffset()) });
    log('start at sentence', r.idx, r.why); return r.idx;
  }
  function mark(i) {
    if (!supportsHL) return; const x = st.sents[i]; const r = x && rangeOf(x.s, x.e); if (!r) return;
    CSS.highlights.set('narr', new Highlight(r));
  }
  const unmark = () => { if (supportsHL) { CSS.highlights.delete('narr'); CSS.highlights.delete('narrw'); } };
  const reduced = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const wordsOn = () => supportsHL && S.words && !reduced.matches;
  function markWord(r) { if (!supportsHL) return; if (!r) { CSS.highlights.delete('narrw'); return; } const h = new Highlight(r); h.priority = 1; CSS.highlights.set('narrw', h); }
  /** spoken-word timing for one clip: when each word is said (estimated from the real length of the audio), and which page words they are */
  function clipWords(c, a) {
    if (!wordsOn()) return null; const x = st.sents[c.i]; if (!x || !st.spoken) return null;
    if (!x.map) x.map = alignWords(wordTokens(st.spoken.slice(x.s, x.e)), wordTokens(x.say));
    const raw = a.samples.length / a.sr;   // a.samples is already trimmed of silence
    return { timings: wordTimings(c.text, raw, 0, 0), raw, map: x.map, base: c.base || 0, s: x.s };
  }
  /** turn the page when the voice has reached text that sits on the next page (a sentence can run across a page turn) */
  function follow(off) { const sp = spreadAt(off); if (sp !== host.pos().s) { st.selfNav = true; try { host.showSpread(sp, sp > host.pos().s ? 1 : -1); } finally { st.selfNav = false; } st.expect = host.pos(); } }
  function frame(it, f) {   // called ~50 times a second: move the word highlight to the word being spoken (speed-proof: f is a fraction of the clip)
    const c = it.clip; if (c.i !== st.idx) return; const x = st.sents[c.i]; if (!x) return;
    if (x.cross === undefined) x.cross = spreadAt(x.s) !== spreadAt(Math.max(x.s, x.e - 1));
    const w = it.words;
    if (!w) { const q = Math.floor(f * 12); if (x.cross && q !== it.q) { it.q = q; follow(x.s + Math.floor(((c.cb + f * c.text.length) / Math.max(1, c.tot)) * (x.e - x.s - 1))); } return; }
    const j = wordAt(w.timings, w.raw, f); if (j === it.w) return; it.w = j;
    const tok = j >= 0 ? w.map[w.base + j] : null; markWord(tok ? rangeOf(w.s + tok.s, w.s + tok.e) : null);
    if (tok && x.cross) follow(w.s + tok.s);
  }

  /* ---- resume point (last sentence read, saved per book on this device) ---- */
  let resT = 0, resPending = null;
  const flushResume = () => { clearTimeout(resT); resT = 0; if (resPending) { const r = resPending; resPending = null; st.resumeRec = r; putResume(r); } };
  function noteResume(i) {
    const id = host.bookId?.(); const x = st.sents[i]; if (!id || !x) return;
    resPending = resumeRecord(id, host.pos().c, x); st.resumeBook = id; st.resumeRec = resPending; if (!resT) resT = setTimeout(flushResume, 3000);
  }
  async function refreshResume() {   // after a book opens or a page turns while idle: offer "Resume from: …" when the saved sentence is on this page
    if (st.active || st.loading || st.err) return;
    const id = host.bookId?.(); if (!id || !host.canRead()) { st.resumeShown = false; setIcons(); return; }
    if (st.resumeBook !== id) { st.resumeRec = await getResume(id); st.resumeBook = id; }
    if (st.active || host.bookId?.() !== id) return;
    let show = false;
    if (st.resumeRec) { buildModel(); const i = findResume(st.sents, st.resumeRec, host.pos().c); if (i >= 0 && spreadAt(st.sents[i].s) === host.pos().s) { show = true; st.resumeIdx = i; say(resumeLabel(st.resumeRec)); } }
    st.resumeShown = show && !st.resumeDismissed; setIcons();
  }

  /* ---- speaking: system voices (one sentence at a time) ---- */
  function sysPlay(text) {
    return new Promise((ok) => {
      const u = new SpeechSynthesisUtterance(text), v = sysVoices().find((x) => 's:' + x.voiceURI === S.voice);
      if (v) { u.voice = v; u.lang = v.lang; } u.rate = S.speed; u.onend = () => ok('end'); u.onerror = (e) => ok(e.error === 'canceled' || e.error === 'interrupted' ? 'stopped' : 'error');
      st.sysDone = ok; speechSynthesis.speak(u);
    });
  }
  /** "Natural voices are not installed": the engine is an optional download, so nothing is fetched until the user presses Download. */
  async function needEngine() {
    const mb = (await kokoro.cached(S.gpu)) ? ENGINE_MB : (S.gpu ? SIZE_MB.gpu : SIZE_MB.wasm);
    const phone = matchMedia('(max-width:560px),(max-height:500px)').matches;   // the phone bar has room for two short lines
    fail(phone ? `Natural voices are not installed (${mb} MB, one time).` : 'Natural voices are not installed. Download them once (' + mb + ' MB)' + (sysVoices().length ? ' or read with a system voice.' : ' to read aloud.'));
    nbGet.textContent = 'Download'; const sz = document.createElement('span'); sz.className = 'nb-sz'; sz.textContent = ' · ' + mb + ' MB'; nbGet.append(sz); nbGet.hidden = false;   // the size also sits in the sentence, so phones show just "Download"
  }
  async function ensureEngine(gen) {
    if (!isKokoro()) return true;
    if (kokoro.ready && kokoro.w) { await kokoro.ready; return gen === st.gen; }
    if (!st.allowDl && !(await kokoro.installed())) { if (gen === st.gen) await needEngine(); return false; }
    st.loading = true; setIcons(); nbProg.hidden = true; st.err = null; nbSys.hidden = true; nbGet.hidden = true;
    const cached = await kokoro.cached(S.gpu); st.dl = !cached; say(cached ? 'Loading the voice…' : `Downloading voice, ${S.gpu ? SIZE_MB.gpu : SIZE_MB.wasm} MB, one time. 0%`); if (!cached) { nbProg.hidden = false; nbProg.value = 0; }
    try { await kokoro.start(S.gpu, true); S.used = true; save(); engineRow(); } finally { st.loading = false; nbProg.hidden = true; }
    return gen === st.gen;
  }
  function fail(msg) {
    st.err = msg; st.active = false; st.paused = false; st.gen++; unmark(); player.cancel(); if (window.speechSynthesis) speechSynthesis.cancel(); st.gate = null;
    if (matchMedia('(max-width:560px),(max-height:500px)').matches && /\)\. /.test(msg)) { console.warn(msg); msg = msg.replace(/ \(.*\)\./, '.'); }   // the phone bar has two short lines: show the advice, log the technical reason
    say(msg); nbSys.hidden = !sysVoices().length; setIcons(); updateMedia();
  }
  async function playChapterSys(gen, i) {
    while (gen === st.gen) {
      if (i >= st.sents.length) return 'end';
      const here = st.sents[i], sp = spreadAt(here.s);
      if (sp !== host.pos().s) { st.selfNav = true; try { host.showSpread(sp, sp > host.pos().s ? 1 : -1); } finally { st.selfNav = false; } }
      st.expect = host.pos(); st.idx = i; mark(i); noteResume(i); say(readingText());
      const r = await sysPlay(here.say);
      if (gen !== st.gen) return 'stopped';
      if (r === 'error') throw new Error('The system voice stopped working');
      const pz = here.after === 'sentence' ? 0 : pauseSec(here.after, S.speed) - 0.25 / S.speed;   // system voices already leave a short pause after a sentence
      if (pz > 0.05) { await sleep(pz * 1000); if (gen !== st.gen) return 'stopped'; }
      i++;
      if (st.sleepAt && Date.now() >= st.sleepAt) { stop('Sleep timer: stopped reading.'); return 'stopped'; }
    }
    return 'stopped';
  }
  const readingText = () => {
    const r = meter.rtf; const slow = isKokoro() && r != null && r < 1;
    return `Reading${S.sleep && S.sleep !== '0' && st.sleepAt ? ' · timer ' + Math.max(0, Math.ceil((st.sleepAt - Date.now()) / 60000)) + ' min' : ''}${slow ? ' · slow voice engine (' + r.toFixed(1) + '×), short pauses are likely' : ''}`;
  };

  /* ---- speaking: the natural voice, with read-ahead ---- */
  const inflight = new Map();
  /** one clip of audio at speed 1.0: from the device cache if it is there, else made by the engine (and saved). */
  function clipAudio(text) {
    const key = cacheKey(host.bookId?.() || '-', S.voice, text);
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      const hit = await getClip(key); if (hit) return { ...hit, cached: true };
      const t0 = performance.now(), a = await kokoro.synth(text, S.voice.slice(2), 1), ms = performance.now() - t0;
      const sec = a.samples.length / a.sr; meter.add(sec, ms); if (meter.rtf != null && (S.rtf == null || Math.abs(meter.rtf - S.rtf) / S.rtf > 0.15)) { S.rtf = +meter.rtf.toFixed(2); save(); } log(`made ${sec.toFixed(1)} s of audio in ${(ms / 1000).toFixed(1)} s (${(sec / (ms / 1000)).toFixed(2)}x) · ${text.length} chars`); showDiag();
      putClip(key, a.samples, a.sr); return { samples: a.samples, sr: a.sr, cached: false };
    })();
    inflight.set(key, p); const done = () => inflight.delete(key); p.then(done, done); return p;
  }
  function gateCheck(forced) {   // may playback start yet?
    const g = st.gate; if (!g || g.started) return;
    if (forced) g.forced = true;
    const buffered = player.bufferedSec(), d = startDecision({ rtf: meter.rtf, bufferedSec: buffered, waitedMs: performance.now() - g.t0, forced: g.forced, haveFirst: buffered > 0, nextSynthSec: g.nextSec || 0 });
    if (!d.start) { if (buffered > 0) { say(`Getting ahead of the voice: ${Math.round(buffered)} of ${Math.round(d.need)} seconds ready. This computer makes speech slower than it plays.`); nbNow.hidden = false; } return; }
    g.started = true; clearInterval(g.timer); nbNow.hidden = true; log('play starts after', Math.round(performance.now() - g.t0), 'ms,', d.why, ', buffered', buffered.toFixed(1), 's'); g.ttfs = performance.now() - g.t0;
    player.go(); say(readingText());
  }
  async function produce(gen, clips) {
    let next = 0;
    while (gen === st.gen) {
      const plan = planNext({ nextIdx: next, total: clips.length, bufferedSec: player.bufferedSec(), bufferedBytes: player.bufferedSec() * 24000 * 4, targetSec: TARGET_SEC });
      if (plan === 'done') { player.end(); gateCheck(); if (st.gate && !st.gate.started) gateCheck(true); return; }
      if (plan === 'wait') { await sleep(250); continue; }
      const c = clips[next], a = await clipAudio(c.text);
      if (gen !== st.gen) return;
      const t = { samples: shortenPauses(trimSilence(a.samples, a.sr), a.sr), sr: a.sr };   // the engine's own lead/trail silence goes: the pauses are the chosen ones
      player.enqueue(c, t.samples, t.sr, S.speed, clipWords(c, t), pauseSec(c.gap, S.speed)); next++; if (st.gate) st.gate.nextSec = clips[next] ? clips[next].text.length * 0.07 : 0; gateCheck(); await sleep(0);   // let the page breathe between clips
    }
  }
  async function playChapterKokoro(gen, i) {
    const clips = buildClips(st.sents, i, { firstMax: firstLimit(rtfNow()) }); if (!clips.length) return 'end';
    player.reset(); st.gate = { t0: performance.now(), started: false, forced: false, timer: setInterval(() => gateCheck(), 1000) };
    say('Preparing the voice…'); let lastSaid = -1;
    const end = new Promise((ok) => { player.onDrain = ok; });
    player.onFrame = frame;
    player.onStart = (c) => {
      if (gen !== st.gen || c.i === lastSaid) return; lastSaid = c.i; const here = st.sents[c.i];
      if (st.sleepAt && Date.now() >= st.sleepAt && c.i !== i) { stop('Sleep timer: stopped reading.'); return; }
      const sp = spreadAt(here.s);
      if (sp !== host.pos().s) { st.selfNav = true; try { host.showSpread(sp, sp > host.pos().s ? 1 : -1); } finally { st.selfNav = false; } }
      st.expect = host.pos(); st.idx = c.i; mark(c.i); markWord(null); noteResume(c.i); say(readingText());
    };
    produce(gen, clips).catch((e) => { if (gen === st.gen) fail('The natural voice could not start (' + String(e.message || e).slice(0, 80) + '). You can use a system voice instead.'); });
    const r = await end; const g = st.gate; if (g) clearInterval(g.timer);
    if (gen === st.gen) log('chapter done: gaps', player.gaps, 'total', player.gapSec.toFixed(1), 's');
    return r;
  }
  async function run(fromOffset) {
    const gen = ++st.gen; st.active = true; st.err = null; nbSys.hidden = true; nbGet.hidden = true; st.resumeShown = false; idleGen++; setIcons();
    try {
      if (!(await ensureEngine(gen))) return;
      buildModel();
      let i = chooseIndex(fromOffset);
      for (;;) {
        const r = isKokoro() ? await playChapterKokoro(gen, i) : await playChapterSys(gen, i);
        if (gen !== st.gen || r === 'stopped') return;
        if (S.sleep === 'chapter') { stop('Sleep timer: stopped at the end of the chapter.'); return; }
        unmark(); st.selfNav = true; let more; try { more = await host.nextChapter(); } finally { st.selfNav = false; }
        if (gen !== st.gen) return;
        if (!more) { flushResume(); stop('End of the book.'); return; }
        buildModel(); st.expect = host.pos(); i = 0;
      }
    } catch (e) {
      if (gen !== st.gen) return;
      fail(isKokoro() ? 'The natural voice could not start (' + String(e.message || e).slice(0, 80) + '). You can use a system voice instead.' : 'Reading stopped: ' + String(e.message || e).slice(0, 80));
    }
  }
  function stop(msg) {
    st.gen++; st.active = false; st.paused = false; st.loading = false; st.err = null; nbGet.hidden = true; st.sleepAt = 0; st.gate = null; unmark(); player.cancel(); flushResume();
    if (window.speechSynthesis) speechSynthesis.cancel(); nbProg.hidden = true; player.paused = false; player.ctx?.resume?.(); st.resumeShown = false; st.resumeDismissed = false; setIcons(); updateMedia();
    if (msg) host.toast(msg);
    setTimeout(() => { refreshResume(); schedulePremake(); }, 400);
  }
  async function pause() { st.paused = true; setIcons(); say('Paused'); flushResume(); if (isKokoro()) await player.pause(); else speechSynthesis.pause(); updateMedia(); }
  async function resume() { st.paused = false; setIcons(); say(readingText()); if (isKokoro()) await player.resume(); else speechSynthesis.resume(); updateMedia(); }
  function setSleep() { st.sleepAt = /^\d+$/.test(S.sleep) && +S.sleep > 0 ? Date.now() + +S.sleep * 60000 : 0; }
  function toggle() {
    if (!host.canRead()) { host.toast('Narrator reads Book mode. Switch from the original PDF pages first.'); return; }
    if (!st.active && !st.loading) { if (noVoice()) return; setSleep(); player.ensure(); run(); return; }
    if (st.loading) return;
    st.paused ? resume() : pause();
  }
  function restartHere(off) { if (!st.active) return; st.gen++; st.gate = null; player.cancel(); if (window.speechSynthesis) speechSynthesis.cancel(); unmark(); run(off); }
  /** start (or restart) reading at an offset in the chapter text: used by "Read from here", the margin play button and Alt+click */
  function startAt(off) {
    if (!host.canRead()) { host.toast('Narrator reads Book mode. Switch from the original PDF pages first.'); return; }
    if (st.loading) return;
    if (st.active) { st.paused = false; player.paused = false; player.ctx?.resume?.(); restartHere(off); return; }
    if (noVoice()) return; setSleep(); player.ensure(); run(off);
  }
  function readFromSelection() {
    const sel = getSelection(); if (!sel || sel.isCollapsed || !host.flow.contains(sel.anchorNode)) { host.toast('Select some text first.'); return; }
    buildModel(); const r = sel.getRangeAt(0), nd = st.nodes.find((x) => x.n === r.startContainer); if (!nd) return;
    const off = nd.s + r.startOffset; sel.removeAllRanges(); startAt(off);
  }

  /* ---- start from a spot: ▶ in the margin next to the hovered paragraph (mouse), Alt+click on a sentence, "Read from here" in the selection menu ---- */
  const here = document.createElement('button'); here.className = 'narr-here'; here.type = 'button'; here.hidden = true; here.setAttribute('aria-label', 'Read from here'); here.title = 'Read from here';
  here.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10-6.5z"/></svg>'; document.body.append(here);
  let hereBlk = null, hereT = 0, moveRaf = 0;
  const caretNode = (x, y) => { const p = document.caretPositionFromPoint?.(x, y); if (p) return { n: p.offsetNode, o: p.offset }; const r = document.caretRangeFromPoint?.(x, y); return r ? { n: r.startContainer, o: r.startOffset } : null; };
  const hideHere = () => { here.hidden = true; hereBlk = null; };
  host.flow.addEventListener('mousemove', (e) => {
    if (bar.hidden || !matchMedia('(pointer:fine)').matches || moveRaf) return;
    const x = e.clientX, y = e.clientY;
    moveRaf = requestAnimationFrame(() => {
      moveRaf = 0; clearTimeout(hereT); const c = caretNode(x, y), blk = c && c.n && (c.n.nodeType === 3 ? c.n.parentElement : c.n)?.closest?.(BLOCK);
      if (!blk || !host.flow.contains(blk) || blk === host.flow) { hereT = setTimeout(hideHere, 500); return; }
      if (blk === hereBlk && !here.hidden) return;
      const r = document.createRange(); r.selectNodeContents(blk); const rc = [...r.getClientRects()].find((q) => q.width > 2 && q.height > 2); if (!rc) return;
      hereBlk = blk; here.style.left = Math.max(2, rc.left - 28) + 'px'; here.style.top = rc.top + rc.height / 2 - 12 + 'px'; here.hidden = false;
    });
  });
  host.flow.addEventListener('mouseleave', () => { hereT = setTimeout(hideHere, 500); });
  here.addEventListener('mouseenter', () => clearTimeout(hereT)); here.addEventListener('mouseleave', () => { hereT = setTimeout(hideHere, 300); });
  here.addEventListener('click', () => {
    const blk = hereBlk; hideHere(); if (!blk) return; buildModel();
    const nd = st.nodes.find((x) => blk.contains(x.n) && /\S/.test(x.n.data)); if (nd) startAt(nd.s + (nd.n.data.length - nd.n.data.trimStart().length));
  });
  host.flow.addEventListener('click', (e) => {   // Alt+click: start at the sentence you click
    if (!e.altKey || e.button) return; const c = caretNode(e.clientX, e.clientY); if (!c) return;
    buildModel(); const nd = st.nodes.find((x) => x.n === c.n); if (!nd) return; e.preventDefault(); e.stopPropagation();
    startAt(nd.s + Math.min(c.o, nd.n.data.length));
  }, true);

  /* ---- make audio ahead of time while nobody is listening (only for a voice that is already on this device) ---- */
  let idleGen = 0, preT = 0;
  function schedulePremake() { clearTimeout(preT); if (st.active || st.loading || !S.used) return; preT = setTimeout(premake, 1800); }
  async function premake() {
    const my = ++idleGen; if (st.active || st.loading || !isKokoro() || !host.canRead() || !host.bookId?.()) return;
    try {
      if (!(await kokoro.cached(S.gpu)) || !(await kokoro.installed())) return;
      if (my !== idleGen) return; buildModel(); if (!kokoro.w || !kokoro.ready) { await kokoro.start(S.gpu); } else await kokoro.ready;
      if (my !== idleGen || st.active) return; buildModel();
      const clips = buildClips(st.sents, idxAt(pageTopOffset()), { firstMax: firstLimit(rtfNow()) }); let sec = 0;
      for (const c of clips) {
        if (my !== idleGen || st.active || st.loading) return; while (document.hidden && my === idleGen) await sleep(1000);
        if (sec >= 90) break;
        const key = cacheKey(host.bookId(), S.voice, c.text);
        if (await hasClip(key)) { sec += c.text.length / 15; continue; }
        const a = await clipAudio(c.text); sec += a.samples.length / a.sr; await sleep(150);   // yield between sentences: low priority
      }
      log('pre-made the audio for the next sentences');
    } catch { /* quiet: this is only a head start */ }
  }

  /* ---- hooks the app calls ---- */
  function pageChanged(sameText) {   // sameText: the page was laid out again (phone turned, text size), nobody turned a page
    if (st.loading) return;
    if (!st.active) { st.resumeDismissed = false; clearTimeout(preT); idleGen++; refreshResume(); schedulePremake(); return; }
    if (st.selfNav) return;
    if (sameText) { st.expect = host.pos(); const x = st.sents[st.idx]; if (x) { mark(st.idx); follow(x.s); } return; }   // keep talking, and put the highlight back on the new page
    const p = host.pos(); if (st.expect && p.c === st.expect.c && p.s === st.expect.s) return;
    st.expect = p; restartHere();
  }
  function bookOpened() { st.resumeRec = null; st.resumeBook = null; st.resumeShown = false; st.resumeDismissed = false; setTimeout(() => { refreshResume(); schedulePremake(); }, 600); }
  function bookClosed() { flushResume(); idleGen++; clearTimeout(preT); if (st.active || st.loading || st.err) stop(); st.resumeShown = false; hideHere(); setIcons(); }

  /* ---- controls ---- */
  btn.addEventListener('click', toggle); nbPlay.addEventListener('click', toggle);
  nbNow.addEventListener('click', () => gateCheck(true));
  $('#nbStop').addEventListener('click', () => { if (st.resumeShown && !st.active) { st.resumeShown = false; st.resumeDismissed = true; setIcons(); return; } if (st.loading) { kokoro.dispose(); } stop(); });
  $('#btnNarrCfg').addEventListener('click', () => { host.openPanel('#narrPanel'); showDiag(); showCacheInfo(); engineRow(); schedulePremake(); });
  $('#narrGo').addEventListener('click', () => { host.closePanels(); if (!st.active) toggle(); else restartHere(); });
  $('#narrVoice').addEventListener('change', (e) => { S.voice = e.target.value; save(); idleGen++; if (st.active) { const off = st.sents[st.idx]?.s; if (window.speechSynthesis) speechSynthesis.cancel(); restartHere(off); } else schedulePremake(); });
  speedO.addEventListener('input', () => { S.speed = parseFloat(speedO.value); $('#narrSpeedO').textContent = S.speed.toFixed(2) + '×'; save(); });
  speedO.addEventListener('change', () => { if (st.active) restartHere(st.sents[st.idx]?.s); });   // clips are cached at 1.0 and stretched when played, so a speed change never remakes audio
  $('#narrSleep').addEventListener('change', (e) => { S.sleep = e.target.value; save(); setSleep(); });
  $('#narrGpu').addEventListener('change', (e) => { S.gpu = e.target.checked; S.rtf = null; save(); kokoro.dispose(); meter.rows = []; });
  $('#narrCacheClear')?.addEventListener('click', async () => { await clearCache(); inflight.clear(); await showCacheInfo(); host.toast('Voice cache cleared.'); });
  $('#narrTest').addEventListener('click', async () => {
    if (st.active) { host.toast('Stop reading first, then try a voice.'); return; }
    const phrase = 'It was the best of times, it was the worst of times.';
    try { if (isKokoro()) { host.closePanels(); st.active = true; setIcons(); const gen = ++st.gen; if (!(await ensureEngine(gen))) return; say('Preparing…'); const a = await clipAudio(phrase); say('Reading a sample'); await player.playOnce(a.samples, a.sr, S.speed); stop(); } else { await sysPlay(phrase); } } catch (e) { fail('The voice could not start (' + String(e.message || e).slice(0, 80) + ').'); }
  });
  /* the optional voice engine: state in the panel, Download button in the panel and in the bar */
  async function engineRow() {
    const row = $('#narrEngRow'); if (!row) return; row.hidden = host.natural === false; if (row.hidden) return;
    const have = await kokoro.installed(), mb = (await kokoro.cached(S.gpu)) ? ENGINE_MB : (S.gpu ? SIZE_MB.gpu : SIZE_MB.wasm);
    $('#narrEngInfo').textContent = have ? 'Installed. Works offline.' : `Not installed. ${mb} MB, one time.`; $('#narrEngGet').hidden = have;
  }
  async function install() {
    st.allowDl = true; if (st.active || st.loading) return; host.closePanels(); const gen = ++st.gen;
    try { if (await ensureEngine(gen)) host.toast('Natural voices are installed.'); } catch (e) { fail('The natural voices could not be installed (' + String(e.message || e).slice(0, 80) + '). You can use a system voice instead.'); }
    setIcons(); engineRow();
  }
  $('#narrEngGet')?.addEventListener('click', install);
  nbGet.addEventListener('click', () => { nbGet.hidden = true; st.err = null; install().then(() => { if (!st.err && !st.active && !st.loading && kokoro.ready) toggle(); }); });   // from the bar: the user was about to read, so carry on once installed
  nbSys.addEventListener('click', () => { const v = sysVoices(); if (!v.length) { host.toast('No system voices found on this device.'); return; } const pick = v.find((x) => /natural|online|aria|jenny|samantha|google us/i.test(x.name)) || v[0]; S.voice = 's:' + pick.voiceURI; save(); fillVoices(); st.err = null; setIcons(); toggle(); });
  addEventListener('pagehide', () => { flushResume(); try { speechSynthesis.cancel(); } catch {} });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushResume(); });

  function updateMedia() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: host.title() || 'Pagelantern', artist: 'Narrator' });
      navigator.mediaSession.playbackState = st.active ? (st.paused ? 'paused' : 'playing') : 'none';
      navigator.mediaSession.setActionHandler('play', () => { if (!st.active || st.paused) toggle(); });
      navigator.mediaSession.setActionHandler('pause', () => { if (st.active && !st.paused) toggle(); });
      navigator.mediaSession.setActionHandler('stop', () => stop());
    } catch {}
  }
  setIcons();
  return { buildModel, toggle, stop, pageChanged, bookOpened, bookClosed, readFromSelection, startAt, get active() { return st.active; }, state: st, engine: kokoro, settings: S, player, meter };
}
