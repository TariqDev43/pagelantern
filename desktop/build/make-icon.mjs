// Packs PNGs rendered from build/icon.svg into build/icon.ico (PNG-in-ICO).
// Render each size first with chrome-headless-shell --screenshot into the folder given as argv[2] (files i16.png ... i256.png). See README.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), dir = process.argv[2];
const sizes = [16, 32, 48, 64, 128, 256], pngs = sizes.map((n) => fs.readFileSync(path.join(dir, `i${n}.png`)));
fs.copyFileSync(path.join(dir, 'i256.png'), path.join(here, 'icon.png'));
const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
let off = 6 + 16 * pngs.length; const ents = [];
pngs.forEach((png, i) => { const n = sizes[i], e = Buffer.alloc(16); e[0] = e[1] = n === 256 ? 0 : n; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(png.length, 8); e.writeUInt32LE(off, 12); off += png.length; ents.push(e); });
fs.writeFileSync(path.join(here, 'icon.ico'), Buffer.concat([head, ...ents, ...pngs]));
console.log('icon.ico', off, 'bytes');
