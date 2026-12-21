// Builds an update bundle from www/ (run `node sync.mjs` first) and, unless --unsigned, signs it. Usage: node publish.mjs [--unsigned] <output folder>. The version comes from package.json.
// Your Ed25519 private key (PEM) is NEVER in git: give its path in RD_SIGN_KEY. Its public half goes into pagelantern.config.json (updates.publicKey).
// --unsigned prepares everything without touching any key: it writes the bundle and latest.unsigned.json (version, starter, sha256, size). The bundle is byte-for-byte reproducible,
// so a later signed run on the same files gives the same sha256 (compare them before publishing).
// PAGELANTERN_LEGACY_CONFIG=<file> (same shape as pagelantern.config.json) fills the LEGACY_CONFIG slot in the bundle's app.mjs, for copies installed before this project was open source
// (their starter passes no config). The repository never contains it.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { STARTER, openBundle, signedText } from './updater.mjs';
import { readConfig } from './config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), args = process.argv.slice(2), unsigned = args.includes('--unsigned'), out = args.find((a) => !a.startsWith('--'));
if (!out) throw new Error('usage: node publish.mjs [--unsigned] <output folder>');
const { version } = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
const names = ['app.mjs', 'preload.cjs', 'www/index.html', ...['css', 'js'].flatMap((d) => fs.readdirSync(path.join(here, 'www', d)).map((f) => `www/${d}/${f}`))];
const files = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(here, n), 'utf8')]));
if (process.env.PAGELANTERN_LEGACY_CONFIG) {
  const cfg = readConfig(process.env.PAGELANTERN_LEGACY_CONFIG), slot = 'const LEGACY_CONFIG = null;';
  if (!cfg.updates.enabled) throw new Error('PAGELANTERN_LEGACY_CONFIG: updates must be enabled with a valid feed, public key and releases address.');
  if (files['app.mjs'].split(slot).length !== 2) throw new Error('app.mjs: the LEGACY_CONFIG slot was not found exactly once.');
  files['app.mjs'] = files['app.mjs'].replace(slot, () => `const LEGACY_CONFIG = ${JSON.stringify(cfg)};`);
}
const body = zlib.gzipSync(JSON.stringify({ files }));
const info = { version, starter: STARTER, sha256: crypto.createHash('sha256').update(body).digest('hex') };
fs.mkdirSync(out, { recursive: true });
const bundle = path.join(out, `bundle-${version}.json.gz`);
if (fs.existsSync(bundle) && !fs.readFileSync(bundle).equals(body)) throw new Error(`${version} was already published with different code. Raise VERSION in js/version.js.`);
if (unsigned) {
  fs.writeFileSync(bundle, body);
  fs.writeFileSync(path.join(out, 'latest.unsigned.json'), JSON.stringify({ ...info, size: body.length }, null, 2) + '\n');
  console.log(`${version}: ${names.length} files, ${(body.length / 1024).toFixed(0)} KB, UNSIGNED (sha256 ${info.sha256})`);
} else {
  const key = crypto.createPrivateKey(fs.readFileSync((process.env.RD_SIGN_KEY || (() => { throw new Error('Set RD_SIGN_KEY to the path of your Ed25519 private key (PEM). See README, "Publishing updates".'); })())));
  info.signature = crypto.sign(null, signedText(info), key).toString('base64');
  openBundle(info, body, crypto.createPublicKey(key)); // the same checks the app makes
  fs.writeFileSync(bundle, body);
  fs.writeFileSync(path.join(out, 'latest.json'), JSON.stringify({ ...info, size: body.length }, null, 2) + '\n'); // size is for the "Update 1.9.0 · 3 MB" label only, not signed; the download is checked by the signed sha256
  console.log(`${version}: ${names.length} files, ${(body.length / 1024).toFixed(0)} KB`);
}
