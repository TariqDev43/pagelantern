// Signed updates. Part of the permanent starter: updates can't replace this file or main.mjs.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

export const STARTER = 1; // raise when main.mjs or updater.mjs changes; updates that need it then ask for a full download
const MAX = 5 * 1024 * 1024;
const NAME = /^(app\.mjs|preload\.cjs|www\/index\.html|www\/(css|js)\/[a-z0-9-]+\.(css|js))$/; // vendor/ (pdf.js, fonts) only comes with a full download
const NEEDED = ['app.mjs', 'preload.cjs', 'www/index.html', 'www/js/app.js', 'www/js/version.js'];
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export const newer = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
export const signedText = (i) => Buffer.from(`reader-desktop\n${i.version}\n${i.starter}\n${i.sha256}\n`);

export function checkInfo(info, publicKey) {
  const ok = info && VERSION.test(info.version) && Number.isInteger(info.starter) && /^[0-9a-f]{64}$/.test(info.sha256) && typeof info.signature === 'string'
    && crypto.verify(null, signedText(info), publicKey, Buffer.from(info.signature, 'base64'));
  if (!ok) throw new Error("The update isn't signed correctly, so it was refused.");
}
export function openBundle(info, body, publicKey) {
  checkInfo(info, publicKey);
  if (body.length > MAX || crypto.createHash('sha256').update(body).digest('hex') !== info.sha256) throw new Error("The download doesn't match the signed update, so it was refused.");
  const { files } = JSON.parse(zlib.gunzipSync(body, { maxOutputLength: 4 * MAX }).toString('utf8'));
  if (!files || !NEEDED.every((f) => typeof files[f] === 'string') || !Object.entries(files).every(([n, t]) => NAME.test(n) && typeof t === 'string')) throw new Error('The update has missing or unexpected files, so it was refused.');
  if (/VERSION\s*=\s*'([^']+)'/.exec(files['www/js/version.js'])?.[1] !== info.version) throw new Error("The update's version label doesn't match, so it was refused.");
  return files;
}

export function createUpdater({ root, baseVersion, publicKey, url, fetch }) {
  const stateFile = path.join(root, 'state.json');
  const read = () => {
    try {
      const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const v = (x) => (VERSION.test(x || '') ? x : null);
      return { current: v(s.current), previous: v(s.previous), trying: v(s.trying), tries: Number(s.tries) || 0, bad: Array.isArray(s.bad) ? s.bad : [] };
    } catch { return { current: null, previous: null, trying: null, tries: 0, bad: [] }; }
  };
  const write = (s) => { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(s)); fs.renameSync(`${stateFile}.tmp`, stateFile); };
  const dirOf = (v) => path.join(root, v);

  // Checks the saved bundle's signature again, then unpacks it fresh, so changed files are never run.
  function unpack(v) {
    const info = JSON.parse(fs.readFileSync(path.join(root, `${v}.json`), 'utf8'));
    const files = openBundle(info, fs.readFileSync(path.join(root, `${v}.gz`)), publicKey);
    if (info.version !== v || info.starter > STARTER) throw new Error('Wrong update.');
    const dir = dirOf(v);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [n, t] of Object.entries(files)) { const f = path.join(dir, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); }
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    return dir;
  }
  const drop = (s, v) => {
    if (!s.bad.includes(v)) s.bad.push(v);
    if (s.current === v) { s.current = s.previous && !s.bad.includes(s.previous) ? s.previous : null; s.previous = null; }
    s.trying = null; s.tries = 0;
  };

  return {
    // Picks what to run. A version that twice failed to finish starting is skipped.
    choose(baseDir) {
      const s = read();
      if (s.trying && s.tries >= 2) drop(s, s.trying);
      let pick = null;
      while (!pick && s.current && newer(s.current, baseVersion) && !s.bad.includes(s.current)) {
        try { pick = { dir: unpack(s.current), version: s.current }; } catch { drop(s, s.current); }
      }
      if (pick) { s.tries = s.trying === pick.version ? s.tries + 1 : 1; s.trying = pick.version; } else { s.trying = null; s.tries = 0; }
      try { write(s); } catch { return { dir: baseDir, version: baseVersion }; }
      return pick || { dir: baseDir, version: baseVersion };
    },
    healthy() { const s = read(); if (s.trying) { s.trying = null; s.tries = 0; write(s); } },
    failed(v) { const s = read(); drop(s, v); write(s); },
    async check(running) {
      const info = JSON.parse((await download('latest.json', 10_000)).toString('utf8'));
      checkInfo(info, publicKey);
      const s = read();
      if (!newer(info.version, running)) return { state: 'latest', version: running };
      if (info.starter > STARTER) return { state: 'full', version: info.version };
      if (s.bad.includes(info.version)) return { state: 'bad', version: info.version };
      return { state: s.current === info.version ? 'ready' : 'available', version: info.version, info };
    },
    async install(running) {
      const found = await this.check(running);
      if (found.state === 'ready') return found;
      if (found.state !== 'available') throw new Error('There is no update to install.');
      const body = await download(`bundle-${found.version}.json.gz`, MAX);
      openBundle(found.info, body, publicKey);
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, `${found.version}.gz`), body);
      fs.writeFileSync(path.join(root, `${found.version}.json`), JSON.stringify(found.info));
      unpack(found.version);
      const s = read();
      s.previous = running === baseVersion ? null : running; s.current = found.version; s.trying = null; s.tries = 0;
      write(s);
      return { state: 'ready', version: found.version };
    },
  };

  async function download(name, max) {
    let res;
    try { res = await fetch(url + name, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000) }); } catch { throw new Error("Couldn't reach the update site. Check your internet."); }
    if (res.status === 404) throw new Error("The update site isn't set up yet, or this file is missing.");
    if (!res.ok) throw new Error(`The update site returned error ${res.status}.`);
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > max) throw new Error('The update is too big, so it was refused.');
    return body;
  }
}
