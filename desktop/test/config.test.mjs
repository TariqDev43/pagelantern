// pagelantern.config.json: everything is off unless the file says so AND the values are well-formed https addresses.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { parseConfig, readConfig, OFF } from '../config.mjs';
const KEY = 'MCowBQYDK2VwAyEApkDksNWrdOOvYg3J3KBP5Gp6TcWvaj+Zev5xJQZHswU=';   // a throwaway public key made for this test (its private half was never saved)
const good = { cloud: { enabled: true, url: 'https://cloud.example/api/reader.php' }, updates: { enabled: true, feed: 'https://raw.githubusercontent.com/o/r/main/', publicKey: KEY, releases: 'https://github.com/o/r/releases' } };

test('the shipped config has every service off', () => {
  const c = readConfig(new URL('../../pagelantern.config.json', import.meta.url).pathname);
  assert.deepEqual(c, OFF); assert.equal(c.cloud.enabled, false); assert.equal(c.updates.enabled, false);
});
test('missing, broken or odd files mean off', () => {
  for (const raw of [undefined, null, '', '{', '[]', '42', '"x"', {}, { cloud: 1, updates: 'yes' }]) assert.deepEqual(parseConfig(raw), OFF, String(raw));
  assert.deepEqual(readConfig('/nonexistent/file.json'), OFF);
});
test('enabled needs the word true and good addresses', () => {
  const c = parseConfig(good); assert.equal(c.cloud.enabled, true); assert.equal(c.updates.enabled, true); assert.equal(c.updates.releases, 'https://github.com/o/r/releases');
  assert.equal(parseConfig({ ...good, cloud: { ...good.cloud, enabled: 'true' } }).cloud.enabled, false);
  for (const url of ['http://cloud.example/x', 'https://u:p@cloud.example/x', 'https://cloud.example:8443/x', 'https://cloud.example/x?a=1', 'ftp://x', '', 'not a url']) assert.equal(parseConfig({ cloud: { enabled: true, url } }).cloud.enabled, false, url);
  for (const feed of ['http://f.example/', 'https://f.example/no-slash', 'https://u@f.example/', '']) assert.equal(parseConfig({ updates: { ...good.updates, feed } }).updates.enabled, false, feed);
  assert.equal(parseConfig({ updates: { ...good.updates, publicKey: '' } }).updates.enabled, false);
  assert.equal(parseConfig({ updates: { ...good.updates, publicKey: 'a b' } }).updates.enabled, false);
  assert.equal(parseConfig({ updates: { ...good.updates, releases: 'https://evil.example/o/r/releases' } }).updates.releases, '');
});
test('the file is never written to', () => { const a = fs.readFileSync(new URL('../../pagelantern.config.json', import.meta.url), 'utf8'); readConfig(new URL('../../pagelantern.config.json', import.meta.url).pathname); assert.equal(fs.readFileSync(new URL('../../pagelantern.config.json', import.meta.url), 'utf8'), a); });
