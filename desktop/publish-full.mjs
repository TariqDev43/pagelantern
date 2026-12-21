// Builds the signed full-update files from dist/Reader-win32-x64 (run `npm run build` first). Usage: node publish-full.mjs <updates repo folder> [zip folder]
// full.json (small, signed) goes into the updates repo; the zip (~100 MB) goes to the zip folder (default desktop/out/) and is uploaded by hand as a GitHub Release asset. Nothing is published here.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'; import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STARTER } from './updater.mjs';
import { loadFullCore } from './fullcore.mjs';
import { readConfig } from './config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), out = process.argv[2], zipDir = process.argv[3] || path.join(here, 'out');
if (!out) throw new Error('usage: node publish-full.mjs <updates repo folder> [zip folder]');
const cfg = readConfig(path.join(here, 'www', 'pagelantern.config.json'));
if (!cfg.updates.enabled || !cfg.updates.releases) throw new Error('Turn updates on in pagelantern.config.json (or pagelantern.config.local.json), with a releases address, then run npm run sync.');
const core = await loadFullCore();
const policy = core.fullPolicy(cfg.updates.releases);
const { version } = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
const app = path.join(here, 'dist/Reader-win32-x64');
if (!fs.existsSync(path.join(app, 'Reader.exe')) || !fs.existsSync(path.join(app, 'resources/app.asar'))) throw new Error('dist/Reader-win32-x64 is missing: run npm run build first.');
const asarPkg = JSON.parse(execFileSync('node', ['-e', "const a=require('@electron/asar');process.stdout.write(a.extractFile(process.argv[1],'package.json'))", path.join(app, 'resources/app.asar')], { cwd: here }).toString());
if (asarPkg.version !== version) throw new Error(`dist is version ${asarPkg.version}, package.json says ${version}: run npm run build again.`);
const key = crypto.createPrivateKey(fs.readFileSync((process.env.RD_SIGN_KEY || (() => { throw new Error('Set RD_SIGN_KEY to the path of your Ed25519 private key (PEM). See README, "Publishing updates".'); })())));
fs.mkdirSync(zipDir, { recursive: true });
const zip = path.join(zipDir, `vellum-full-${version}.zip`);
fs.rmSync(zip, { force: true });
execFileSync('zip', ['-r', '-X', '-9', '-q', zip, '.'], { cwd: app });   // contents at the top of the zip (no wrapper folder)
const body = fs.readFileSync(zip);
const info = { version, starter: STARTER, sha256: crypto.createHash('sha256').update(body).digest('hex'), size: body.length, url: policy.expectedUrl(version) };
info.signature = crypto.sign(null, core.fullSignedText(info), key).toString('base64');
core.checkFull(info, crypto.createPublicKey(key), policy);   // the same checks the app makes
const n = core.listZip(zip).entries.length;            // and the same zip rules
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'full.json'), JSON.stringify(info, null, 2) + '\n');
console.log(`${version}: starter ${STARTER}, ${n} zip entries, ${(body.length / 1048576).toFixed(1)} MB, sha256 ${info.sha256}\nzip: ${zip}\nupload as GitHub Release "full-${version}" asset vellum-full-${version}.zip on ${cfg.updates.releases.replace(/\/releases$/, '')}`);
