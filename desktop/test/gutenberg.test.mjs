// The Gutenberg bridge lives in app.mjs (which imports electron), so load just that block and run it with a fake fetch.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const src = fs.readFileSync(new URL('../app.mjs', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('const GB_OK'), src.indexOf('export async function start('));
const { gutenberg } = await import('data:text/javascript,' + encodeURIComponent(block));
const resp = (status, headers, body = '') => ({ status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, arrayBuffer: async () => new TextEncoder().encode(body).buffer });

test('rejects anything off the allowlist', async () => {
  for (const p of ['/etc/passwd', '/ebooks/1.opds/../x', '/ebooks/search.opds/?q=a;b', '/ebooks/12.kindle.images', '/cache/epub/12/../x.jpg', 'https://evil.example/x', '/ebooks/search.opds/?' + 'a'.repeat(300)]) {
    const r = await gutenberg(p, async () => { throw new Error('must not fetch'); }); assert.equal(r.ok, false, p);
  }
});
test('allows catalog, details, epub, cover', async () => {
  const urls = [];
  const f = async (u) => { urls.push(u); return resp(200, { 'content-type': 'application/atom+xml; charset=UTF-8' }, '<feed/>'); };
  for (const p of ['/ebooks/search.opds/?sort_order=downloads', '/ebooks/search.opds/?query=marcus+aurelius&sort_order=downloads', '/ebooks/2680.opds']) assert.equal((await gutenberg(p, f)).ok, true, p);
  assert.ok(urls.every((u) => u.startsWith('https://www.gutenberg.org/')));
});
test('follows redirects only within gutenberg.org', async () => {
  const good = async (u) => u.includes('/ebooks/') ? resp(302, { location: 'https://www.gutenberg.org/cache/epub/2680/pg2680-images-3.epub' }) : resp(200, { 'content-type': 'application/epub+zip' }, 'PK');
  const r = await gutenberg('/ebooks/2680.epub3.images', good); assert.equal(r.ok, true); assert.equal(r.type, 'application/epub+zip');
  const bad = async () => resp(302, { location: 'https://evil.example/x.epub' });
  assert.equal((await gutenberg('/ebooks/2680.epub.images', bad)).ok, false);
  const http = async () => resp(302, { location: 'http://www.gutenberg.org/x' });
  assert.equal((await gutenberg('/ebooks/2680.epub.noimages', http)).ok, false);
});
test('refuses unexpected content types', async () => {
  assert.equal((await gutenberg('/ebooks/2680.opds', async () => resp(200, { 'content-type': 'text/html' }, 'x'))).ok, false);
});
