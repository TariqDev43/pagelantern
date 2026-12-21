// Reads pagelantern.config.json (the one switchboard for the two network services Pagelantern can talk to). Everything is OFF unless the file turns it on
// AND the values are well-formed https addresses. Used by the desktop starter (main.mjs) and the publish scripts. Never throws: a bad file means "off".
import fs from 'node:fs';

export const OFF = Object.freeze({ cloud: { enabled: false, url: '' }, updates: { enabled: false, feed: '', publicKey: '', releases: '' } });
const https = (s, re) => { try { const u = new URL(s); return u.protocol === 'https:' && !u.username && !u.password && !u.port && re.test(u.href) ? u.href : ''; } catch { return ''; } };

export function parseConfig(raw) {
  let c; try { c = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return structuredClone(OFF); }
  if (!c || typeof c !== 'object') return structuredClone(OFF);
  const out = structuredClone(OFF);
  const cl = c.cloud, up = c.updates;
  if (cl && cl.enabled === true) { const url = https(cl.url, /^https:\/\/[^?#]+$/); if (url) out.cloud = { enabled: true, url }; }
  if (up && up.enabled === true) {
    const feed = https(up.feed, /\/$/), releases = https(up.releases, /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases$/);
    const key = typeof up.publicKey === 'string' && /^[A-Za-z0-9+/=]{20,100}$/.test(up.publicKey) ? up.publicKey : '';
    if (feed && key) out.updates = { enabled: true, feed, publicKey: key, releases };   // `releases` is only needed for full (whole-app) updates
  }
  return out;
}
export function readConfig(file) { try { return parseConfig(fs.readFileSync(file, 'utf8')); } catch { return structuredClone(OFF); } }
