#!/usr/bin/env node
// Looks for private information and secrets in every file git tracks, minified files and image metadata included. Exit code 1 = something found.
//   node scripts/scan-private.mjs              scan the tracked files (the working copy of each one)
//   node scripts/scan-private.mjs --history    also scan every commit (added lines, authors, messages) in the whole git history
//   node scripts/scan-private.mjs --entropy    also list long random-looking strings, for a human to judge (informational, never fails)
//
// Built in (generic, nothing personal): key blocks, well-known token formats, private network addresses and "tailnet" names, home-folder paths, e-mail addresses
// (only the project contact is allowed), image metadata (EXIF/XMP/text chunks/GPS).
// Your own words (names, host names, old project names, personal addresses) go in scripts/private-patterns.local.txt, which is git-ignored so this public
// script never contains them. One per line: plain text (case-insensitive) or /regex/flags. Lines starting with # are comments.
// Another file can be named with PAGELANTERN_PRIVATE_PATTERNS=/path/to/file.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = new Set(process.argv.slice(2));
const git = (...a) => execFileSync('git', a, { cwd: root, maxBuffer: 1 << 30, encoding: 'buffer' });

const ALLOWED_EMAILS = new Set(['hello@builtbytariq.com']);
// Third-party licence texts carry their authors' own contact lines; those are theirs to publish, so e-mail addresses are accepted in these files only.
const THIRD_PARTY_FILE = /^(vendor\/.*(LICENSE|NOTICE|OFL).*\.txt|vendor\/fonts\/OFL-.*\.txt|THIRD_PARTY_NOTICES\.md|licenses\/.*|(.*\/)?package-lock\.json)$/i;
const OK_HOME = /^(web_user|user|you|yourname|name|username|runner|example|jane|public|default)$/i;   // placeholder names in docs and library code

const rules = [
  ['private key block', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/],
  ['token: GitHub', /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['token: AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['token: Slack', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['token: API key (sk-)', /\bsk-[A-Za-z0-9_-]{24,}/],
  ['token: Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['token: JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['credentials in a URL', /\b[a-z][a-z0-9+.-]{1,12}:\/\/[^\s/:@'"]{1,64}:[^\s/@'"]{3,64}@[a-z0-9.-]{1,80}/i],
  ['secret assignment', /\b(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i],
  ['tailnet name (.ts.net)', /\b[a-z0-9-]+\.ts\.net\b/i],
  ['tailnet machine id (tail<hex>)', /\btail[0-9a-f]{8,}\b/i],
  ['Tailscale address (100.64-127.x.x)', /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/],
  ['phone number (international)', /(?<![\w.+])\+\d{1,3}[ -]?\(?\d{2,4}\)?[ -]?\d{3,4}[ -]?\d{3,4}(?!\d)/],
  ['phone number (mobile, local style)', /(?<![\d.,])03\d{2}[ -]?\d{7}(?![\d,])/],
  ['money amount (currency code + number)', /\b(PKR|Rs\.?|USD|EUR|GBP|AED)\s?\d[\d,]*/],
  ['money amount (symbol + 3 or more digits)', /[$\u20ac\u00a3]\s?\d{3,}/],
  ['bank account (IBAN)', /\b[A-Z]{2}\d{2}[A-Z0-9]{4}\d{7}[A-Z0-9]{0,16}\b/],
  ['private LAN address', /\b(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/],
];
const homeRe = /(?:\/home\/|\/Users\/|[A-Za-z]:\\+Users\\+)([A-Za-z0-9_.][A-Za-z0-9_. -]{0,30}?)(?=[\\/]|["'`\s)]|$)/g;
const emailRe = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,6}\.[A-Za-z]{2,24}/g;

// ---- your own patterns (never committed)
const local = [];
const pf = process.env.PAGELANTERN_PRIVATE_PATTERNS || path.join(root, 'scripts', 'private-patterns.local.txt');
if (fs.existsSync(pf)) for (const raw of fs.readFileSync(pf, 'utf8').split(/\r?\n/)) {
  const l = raw.trim(); if (!l || l.startsWith('#')) continue;
  const m = /^\/(.+)\/([a-z]*)$/.exec(l);
  try { local.push([`your pattern ${local.length + 1}`, m ? new RegExp(m[1], m[2].includes('g') ? m[2] : m[2]) : new RegExp(l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')]); } catch { console.error('Bad pattern ignored (line shown as number): ' + (local.length + 1)); }
} else console.error('note: scripts/private-patterns.local.txt not found, so only the built-in generic checks ran. Add your own words there (git-ignored).');

const hits = [];
const hit = (where, what, snippet) => hits.push({ where, what, snippet: String(snippet).replace(/[\r\n\t]+/g, ' ').slice(0, 90) });
const around = (s, i, n = 28) => s.slice(Math.max(0, i - n), i + n);

function scanText(where, s, { emailsOk = false, binary = false } = {}) {
  const numericOk = binary || /^(vendor\/|licenses\/|history \(added)/.test(where) || /package-lock\.json$/.test(where);   // minified libraries are full of long digit runs
  for (const [what, re] of [...rules, ...local]) { if (numericOk && /^(phone|money|bank)/.test(what)) continue; const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'); let m; while ((m = g.exec(s))) { hit(where, what, around(s, m.index)); if (m.index === g.lastIndex) g.lastIndex++; } }
  let m; homeRe.lastIndex = 0;
  while ((m = homeRe.exec(s))) if (!OK_HOME.test(m[1].trim())) hit(where, 'home-folder path', around(s, m.index));
  if (!emailsOk) { emailRe.lastIndex = 0; while ((m = emailRe.exec(s))) if (!ALLOWED_EMAILS.has(m[0].toLowerCase()) && !/[:/]/.test(s[m.index - 1] || '') && !/[a-z][A-Z]/.test(m[0].split('.').pop()) && !/@(example\.(com|org|net)|e\.com|b\.co)$/i.test(m[0]) && !/^[a-z]@[a-z]\.[a-z]{2,3}$/i.test(m[0])) hit(where, 'e-mail address', m[0]); }
}

// ---- image metadata: any EXIF/XMP/text/comment block fails (our pictures should carry none)
function imageMeta(where, b) {
  const isPng = b.length > 8 && b.readUInt32BE(0) === 0x89504e47, isJpg = b[0] === 0xff && b[1] === 0xd8, isGif = b.toString('latin1', 0, 3) === 'GIF', isWebp = b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';
  if (isPng) { let o = 8; while (o + 12 <= b.length) { const len = b.readUInt32BE(o), t = b.toString('latin1', o + 4, o + 8); if (['tEXt', 'iTXt', 'zTXt', 'eXIf'].includes(t)) hit(where, 'image metadata (PNG ' + t + ')', b.toString('latin1', o + 8, o + 8 + Math.min(len, 40)).replace(/[^\x20-\x7e]/g, '.')); if (t === 'IEND') break; o += 12 + len; } }
  else if (isJpg) { let o = 2; while (o + 4 <= b.length && b[o] === 0xff) { const mk = b[o + 1]; if (mk === 0xda) break; const len = b.readUInt16BE(o + 2); if (mk === 0xe1 || mk === 0xed || mk === 0xfe || mk === 0xe2) hit(where, 'image metadata (JPEG segment 0x' + mk.toString(16) + ')', b.toString('latin1', o + 4, o + 4 + 20).replace(/[^\x20-\x7e]/g, '.')); o += 2 + len; } }
  else if (isGif) { let o = 13; if (b[10] & 0x80) o += 3 * (1 << ((b[10] & 7) + 1)); while (o < b.length) { const t = b[o]; if (t === 0x3b) break; if (t === 0x2c) { if (b[o + 9] & 0x80) o += 3 * (1 << ((b[o + 9] & 7) + 1)); o += 10 + 1; while (b[o]) o += b[o] + 1; o++; continue; } if (t === 0x21) { const lab = b[o + 1]; if (lab === 0xfe) hit(where, 'image metadata (GIF comment)', b.toString('latin1', o + 3, o + 30)); if (lab === 0xff) { const id = b.toString('latin1', o + 3, o + 14); if (!/^(NETSCAPE2\.0|ANIMEXTS1\.0)/.test(id)) hit(where, 'image metadata (GIF application block)', id); } o += 2; while (b[o]) o += b[o] + 1; o++; continue; } break; } }
  else if (isWebp) { let o = 12; while (o + 8 <= b.length) { const t = b.toString('latin1', o, o + 4), len = b.readUInt32LE(o + 4); if (['EXIF', 'XMP ', 'ICCP'].includes(t) && t !== 'ICCP') hit(where, 'image metadata (WebP ' + t.trim() + ')', ''); o += 8 + len + (len & 1); } }
}
const strings = (b) => b.toString('latin1').match(/[\x20-\x7e]{6,}/g)?.join('\n') ?? '';

// ---- what to scan
const files = git('ls-files', '-z').toString('utf8').split('\0').filter(Boolean);
let n = 0;
for (const f of files) {
  const full = path.join(root, f); if (!fs.existsSync(full)) continue;
  n++; hitPath(f);
  const b = fs.readFileSync(full), isImg = /\.(png|jpe?g|gif|webp|ico|bmp|avif)$/i.test(f), isBin = /\.(woff2?|ttf|otf|epub|zip|gz|wasm|onnx|bin)$/i.test(f) || isImg;
  if (isImg) imageMeta(f, b);
  const text = isBin ? strings(b) : b.toString('utf8');
  scanText(f, text, { emailsOk: THIRD_PARTY_FILE.test(f), binary: isBin });
}
function hitPath(f) { for (const [what, re] of local) if (new RegExp(re.source, re.flags.replace('g', '')).test(f)) hit(f, what + ' (in the file name)', f); }

// ---- history: every added line of every commit, and who wrote it
if (args.has('--history')) {
  const meta = git('log', '--all', '--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B%x1e').toString('utf8').split('\x1e').map((x) => x.trim()).filter(Boolean);
  for (const c of meta) {
    const [h, an, ae, cn, ce, body] = c.split('\x1f'), where = `commit ${h.slice(0, 8)}`;
    for (const e of [ae, ce]) if (!ALLOWED_EMAILS.has(e.toLowerCase())) hit(where, 'commit author e-mail', e);
    scanText(where + ' (author/message)', `${an}\n${cn}\n${body}`);
  }
  const log = git('log', '--all', '-p', '--no-color', '--text', '--format=commit %h').toString('latin1');
  let where = 'history';
  const added = [];
  for (const line of log.split('\n')) { if (line.startsWith('commit ')) where = line.slice(0, 15); else if (line.startsWith('+') && !line.startsWith('+++')) added.push(line.slice(1)); }
  // one pass over all added text (minified files are one long line, so no per-line limit)
  scanText('history (added lines)', added.join('\n'), { emailsOk: true });
  n += meta.length;
}

// ---- long random-looking strings, for a human to judge
if (args.has('--entropy')) {
  const ent = (s) => { const f = {}; for (const c of s) f[c] = (f[c] || 0) + 1; return -Object.values(f).reduce((a, v) => a + (v / s.length) * Math.log2(v / s.length), 0); };
  const seen = new Map();
  for (const f of files) {
    if (/\.(woff2?|png|jpe?g|gif|webp|ico|epub|zip|wasm)$/i.test(f) || /package-lock\.json$/.test(f)) continue;
    const s = fs.readFileSync(path.join(root, f), 'utf8');
    for (const m of s.matchAll(/[A-Za-z0-9+/_=-]{40,}/g)) if (ent(m[0]) > 4.3 && !/^[A-Za-z]+$/.test(m[0])) seen.set(f, [...(seen.get(f) || []), m[0].slice(0, 12) + '… (' + m[0].length + ')']);
  }
  for (const [f, l] of seen) console.log(`entropy candidate  ${f}: ${l.length} string(s), e.g. ${l.slice(0, 3).join(', ')}`);
}

const uniq = [...new Map(hits.map((h) => [h.where + h.what + h.snippet, h])).values()];
for (const h of uniq) console.log(`FOUND  ${h.where}  [${h.what}]  ${h.snippet}`);
console.log(uniq.length ? `\n${uniq.length} finding(s) in ${n} item(s). Fix them, then run again.` : `Clean: ${n} item(s) scanned${args.has('--history') ? ' (files + history)' : ''}, no findings.`);
process.exit(uniq.length ? 1 : 0);
