import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const src = fs.readFileSync(new URL('../app.mjs', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('const EXT_HOSTS'), src.indexOf('// Project Gutenberg bridge'));
const { externalOk } = await import('data:text/javascript,' + encodeURIComponent(block));
test('allows only the listed https sites and the one mailto', () => {
  for (const u of ['https://builtbytariq.com', 'https://builtbytariq.com/#contact', 'https://builtbytariq.com/privacy/', 'https://www.gutenberg.org/ebooks/1', 'https://archive.org/details/x', 'https://en.wikisource.org/wiki/A', 'mailto:hello@builtbytariq.com']) assert.equal(externalOk(u), true, u);
});
test('refuses everything else', () => {
  for (const u of ['http://builtbytariq.com', 'https://evil.example/', 'https://builtbytariq.com.evil.example/', 'https://x@builtbytariq.com/', 'https://builtbytariq.com:8443/', 'mailto:other@example.com', 'mailto:hello@builtbytariq.com@evil.com', 'file:///etc/passwd', 'javascript:alert(1)', 'reader://app/x', '', null, 42]) assert.equal(externalOk(u), false, String(u));
});
