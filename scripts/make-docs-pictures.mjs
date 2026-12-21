#!/usr/bin/env node
// Re-takes the pictures in docs/ from the real app and the sample book that ships here (an original text, CC0). Needs playwright-core (not a dependency: npm i --no-save playwright-core)
// and Chrome (CHROME=/path if not found). Usage: node scripts/make-docs-pictures.mjs
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { createServer } from '../serve.mjs';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), out = path.join(root, 'docs');
const pw = await import(process.env.PW_CORE || 'playwright-core'); const chromium = pw.chromium || pw.default.chromium;
const chrome = process.env.CHROME || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find((p) => fs.existsSync(p));
const srv = createServer({ proxies: false }); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}/`;
const br = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
const sample = path.join(root, 'sample', 'pagelantern-sample.epub');
async function fresh(w, h, scheme) { const ctx = await br.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, colorScheme: scheme }); const p = await ctx.newPage(); await p.goto(base); await p.waitForSelector('#shelf', { state: 'attached' }); return { ctx, p }; }
const shot = (p, f) => p.screenshot({ path: path.join(out, f) });
try {
  // shelf (with the sample on it) in light and dark
  let { ctx, p } = await fresh(1280, 800, 'light'); await p.setInputFiles('#fileInput', sample); await p.waitForTimeout(1500);
  await p.click('#btnLibrary'); await p.waitForTimeout(600); await shot(p, 'shelf-light.png');
  await p.click('#btnTheme'); await p.waitForTimeout(500); await shot(p, 'shelf-dark.png');
  await p.click('#btnTheme'); await p.waitForTimeout(300);
  // open the book, turn pages, highlight
  await p.locator('#shelf .cardmain').first().click(); await p.waitForTimeout(1200);
  for (let i = 0; i < 2; i++) { await p.keyboard.press('ArrowRight'); await p.waitForTimeout(900); }
  await shot(p, 'page-turn.png');
  const pt = await p.evaluate(() => { const root = document.querySelector('#book'), tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = tw.nextNode())) { if (n.nodeValue.trim().length < 70) continue; const r = document.createRange(); r.setStart(n, 8); r.setEnd(n, 50); const b = r.getBoundingClientRect(); if (b.width > 60 && b.x > 200 && b.x < 600 && b.y > 250 && b.y < 600) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); return [b.x + b.width / 2, b.y + b.height / 2]; } } return null; });
  await p.dispatchEvent('#flow', 'mouseup', { clientX: pt[0], clientY: pt[1] }); await p.waitForTimeout(400); await shot(p, 'highlight-menu.png');
  await p.locator('#pop button').first().click(); await p.waitForTimeout(700); await shot(p, 'highlight.png');
  await ctx.close();
  // phone, dark
  ({ ctx, p } = await fresh(360, 740, 'dark')); await p.setInputFiles('#fileInput', sample); await p.waitForTimeout(1500); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(800); await shot(p, 'phone-dark.png');
  await ctx.close();
} finally { await br.close(); srv.close(); }
console.log('pictures written to docs/');
