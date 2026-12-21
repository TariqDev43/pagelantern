// Permanent starter: picks the newest signed version that works, then starts its app.mjs.
import { app, dialog, net, protocol } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createUpdater } from './updater.mjs';
import { readConfig } from './config.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const dev = !app.isPackaged; // test hooks below never work in the packaged app
if (dev && process.env.RD_USER_DATA) app.setPath('userData', process.env.RD_USER_DATA);
// Services come from pagelantern.config.json (off by default). The test hooks below only work unpackaged.
const CONFIG = readConfig(path.join(HERE, 'www', 'pagelantern.config.json'));
if (dev && process.env.RD_UPDATE_URL && process.env.RD_UPDATE_KEY) CONFIG.updates = { enabled: true, feed: process.env.RD_UPDATE_URL, publicKey: process.env.RD_UPDATE_KEY, releases: CONFIG.updates.releases };
const UPDATES = CONFIG.updates.enabled;

protocol.registerSchemesAsPrivileged([{ scheme: 'reader', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(async () => {
  const baseVersion = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8')).version;
  const updater = UPDATES ? createUpdater({ root: path.join(app.getPath('userData'), 'updates'), baseVersion, url: CONFIG.updates.feed,
    publicKey: crypto.createPublicKey({ key: Buffer.from(CONFIG.updates.publicKey, 'base64'), format: 'der', type: 'spki' }), fetch: (...a) => net.fetch(...a) }) : null;
  const run = updater ? updater.choose(HERE) : { dir: HERE, version: baseVersion };   // updates off: always run the files this app was built with
  const restart = () => { app.relaunch(); app.exit(0); };
  try {
    const code = await import(pathToFileURL(path.join(run.dir, 'app.mjs')).href);
    await code.start({ dir: run.dir, baseDir: HERE, version: run.version, updater, restart, config: CONFIG });
  } catch (e) {
    if (updater && run.dir !== HERE) { updater.failed(run.version); return restart(); } // go back to the version before it
    dialog.showErrorBox('Pagelantern could not start', String(e?.message || e));
    app.exit(1);
  }
});
