// The voice engine must stay a separate download: no engine file anywhere in the project, and every place that names its hash names the same one.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PIN = '6067712fe4c43cdb36c762f860a5ab8d96ea1d9c8882466438eb9f3d0d20be8f';
const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['.git', 'node_modules', 'www', 'dist', 'out'].includes(e.name)) continue; const f = path.join(d, e.name); e.isDirectory() ? walk(f, out) : out.push(f); } return out; };
test('no engine file is in the project (by name or by content)', () => {
  for (const f of walk(root)) {
    assert.ok(!/kokoro[-.]web/i.test(path.basename(f)), 'engine file name: ' + f);
    if (fs.statSync(f).size > 1500000 || /\.(png|gif|ico|epub|woff2|wasm)$/.test(f)) continue;
    const t = fs.readFileSync(f, 'utf8'); assert.ok(!t.includes('Instance:function(e,A)' + '{this.exports=function(e)'), 'eSpeak NG compiled code in ' + f);
  }
});
test('the same sha256 is pinned in the server, the desktop app, the worker and the notices', () => {
  for (const f of ['serve.mjs', 'desktop/app.mjs', 'js/tts-worker.js', 'THIRD_PARTY_NOTICES.md', 'licenses/NARRATOR-ENGINE.txt']) assert.ok(fs.readFileSync(path.join(root, f), 'utf8').includes(PIN), f);
  const all = walk(root).filter((f) => /\.(mjs|js|md|txt|html)$/.test(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.deepEqual([...new Set(all.match(/\b[0-9a-f]{64}\b/g))].filter((h) => h !== '08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9' && h !== PIN && !/^[0-9a-f]{64}$/.test('x')), [], 'only the engine pin and the ort-jsep hash may appear');
});
test('the worker loads the engine dynamically and never statically', () => {
  const w = fs.readFileSync(path.join(root, 'js/tts-worker.js'), 'utf8');
  assert.ok(!/^\s*import\s[^(]*from\s/m.test(w), 'no static import in the worker'); assert.match(w, /await import\(/);
  assert.match(w, /sha256\(buf\)\) !== ENGINE_SHA/); assert.match(w, /if \(!allowDownload\)/);
});
