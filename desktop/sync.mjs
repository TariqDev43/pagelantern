// Copies the web app (the repo root: index.html, css/, js/, vendor/) into desktop/www/, together with the service switchboard pagelantern.config.json.
// pagelantern.config.local.json (git-ignored, optional) is laid over pagelantern.config.json, so your own addresses never get committed. Run by `npm run build`.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), src = process.env.READER_SRC || path.dirname(here), out = path.join(here, 'www');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out);
for (const f of ['index.html', 'css', 'js', 'vendor', 'sample']) fs.cpSync(path.join(src, f), path.join(out, f), { recursive: true });
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(src, f), 'utf8')); } catch { return {}; } };
const base = read('pagelantern.config.json'), local = read('pagelantern.config.local.json');
const merged = { cloud: { ...base.cloud, ...local.cloud }, updates: { ...base.updates, ...local.updates } };
fs.writeFileSync(path.join(out, 'pagelantern.config.json'), JSON.stringify(merged, null, 2) + '\n');
const ver = /VERSION\s*=\s*'([^']+)'/.exec(fs.readFileSync(path.join(out, 'js/version.js'), 'utf8'))[1];
const pkgFile = path.join(here, 'package.json'), pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
if (pkg.version !== ver) { pkg.version = ver; fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n'); }
const on = [merged.cloud.enabled && 'cloud', merged.updates.enabled && 'updates'].filter(Boolean);
console.log(`www/ synced from ${src}, version ${ver}; services on: ${on.join(', ') || 'none'}`);
