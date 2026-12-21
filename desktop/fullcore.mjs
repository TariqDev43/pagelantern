// Loads the pure FULL-CORE block out of app.mjs (app.mjs imports electron, so it can't be imported outside the app). Used by publish-full.mjs and the tests.
import fs from 'node:fs';
const IMPORTS = "import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import zlib from 'node:zlib'; import { pipeline } from 'node:stream/promises'; import { Readable } from 'node:stream';\n";
export async function loadFullCore() {
  const src = fs.readFileSync(new URL('./app.mjs', import.meta.url), 'utf8');
  const a = src.indexOf('// ---- FULL-CORE BEGIN'), b = src.indexOf('// ---- FULL-CORE END ----');
  if (a < 0 || b < a) throw new Error('FULL-CORE block not found in app.mjs');
  return import('data:text/javascript,' + encodeURIComponent(IMPORTS + src.slice(a, b)));
}
