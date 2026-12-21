// Internet Archive + Wikisource bridge (v1.6.0): allowlist, eligibility, redirects, size/type/magic-byte checks. No network: fetch is faked.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const mark = (s) => s.slice(s.indexOf('// ---- LIBS-CORE BEGIN'), s.indexOf('// ---- LIBS-CORE END ----') + 27);
const appSrc = fs.readFileSync(new URL('../app.mjs', import.meta.url), 'utf8');
const block = mark(appSrc);
const { libPlan, libFetch, iaEligible } = await import('data:text/javascript,' + encodeURIComponent(block));
test('the local server (serve.mjs) runs the identical code', () => {
  const srv = new URL('../../serve.mjs', import.meta.url);
  assert.equal(mark(fs.readFileSync(srv, 'utf8')), block);
});
test('good paths map to fixed hosts', () => {
  const ok = (k, p, host) => { const r = libPlan(k, p); assert.ok(r, p); assert.equal(new URL(r.url).protocol, 'https:'); assert.equal(new URL(r.url).hostname, host, p); return r; };
  const s = ok('ia', '/search?q=plato%20republic&page=2', 'archive.org'); const du = decodeURIComponent(s.url).replace(/\+/g, ' '); assert.match(du, /NOT access-restricted-item:true/); assert.match(du, /NOT collection:\(inlibrary OR printdisabled OR lendinglibrary/);
  assert.ok(ok('ia', '/download/meditationsofmar00marc/meditationsofmar00marc.epub', 'archive.org').check.includes('/metadata/meditationsofmar00marc/metadata'));
  ok('ia', '/download/abc.def-1/abc.def-1.pdf', 'archive.org'); ok('ia', '/img/meditationsofmar00marc', 'archive.org');
  ok('ws', '/search?q=meditations+marcus', 'en.wikisource.org'); ok('ws', '/epub?page=The_Meditations_of_the_Emperor_Marcus_Antoninus', 'ws-export.wmcloud.org'); ok('ws', "/epub?page=Alice%27s_Adventures_(1865)", 'ws-export.wmcloud.org');
});
test('evil paths are refused', () => {
  const bad = [['ia', '/download/a/b.epub'], ['ia', '/download/a/a.epub/extra'], ['ia', '/download/../../etc/passwd'], ['ia', '/download/a%2f..%2fb/a%2f..%2fb.epub'], ['ia', '/download/a/a.exe'], ['ia', '/download/-a/-a.epub'],
    ['ia', '/advancedsearch.php?q=x'], ['ia', '/metadata/a'], ['ia', '/borrow/a'], ['ia', '/services/loans/loan/?action=borrow&identifier=a'], ['ia', '/stream/a/a.epub'], ['ia', '/details/a'], ['ia', 'https://evil.example/search?q=a'], ['ia', '//evil.example/x'],
    ['ia', '/search?q=a;b'], ['ia', '/search?q='], ['ia', '/search?q=x&page=0'], ['ia', '/search?q=' + 'a'.repeat(300)], ['ia', '/search?q=a%2Fb'], ['ia', '/img/a/b'], ['ia', '/img/a%5Cb'],
    ['ws', '/epub?page=a%2Fb'], ['ws', '/epub?page=a/b'], ['ws', '/epub?page=..'], ['ws', '/epub?page=a%00'], ['ws', '/w/api.php?action=query'], ['ws', '/epub?page=x&format=pdf'], ['ws', '/epub?page=x&url=https://evil.example'], ['ws', '/search?q=a&gsrnamespace=0'],
    ['gb', '/search?q=a'], ['zz', '/search?q=a'], ['ia', null], ['ia', 5], ['ws', '/epub?page=' + 'a'.repeat(250)]];
  for (const [k, p] of bad) assert.equal(libPlan(k, p), null, k + ' ' + p);
});
test('search terms cannot inject query syntax', () => {
  assert.equal(libPlan('ia', '/search?q=' + encodeURIComponent('x) OR (collection:inlibrary')), null);   // raw ( ) : are not allowed in the path at all
  const r = libPlan('ia', '/search?q=x%29%20OR%20%28collection%3Ainlibrary%20AND%20y');
  const q = new URL(r.url).searchParams.get('q'); const head = q.slice(0, q.indexOf(' AND mediatype'));
  assert.equal(head, '(title:(x or collection inlibrary and y) OR creator:(x or collection inlibrary and y))');
  assert.ok(!head.includes('collection:'));
  assert.ok(q.includes('NOT collection:(inlibrary OR printdisabled OR lendinglibrary OR browserlending)'));
});
test('iaEligible: only clearly free items', () => {
  const base = { mediatype: 'texts', date: '1887', collection: ['americana'] };
  assert.equal(iaEligible(base), true);
  assert.equal(iaEligible({ ...base, date: '1930-01-01' }), false); assert.equal(iaEligible({ ...base, date: '1929-12-31' }), true); assert.equal(iaEligible({ ...base, date: '' }), false);
  assert.equal(iaEligible({ ...base, 'access-restricted-item': 'true' }), false);
  assert.equal(iaEligible({ ...base, collection: ['inlibrary', 'americana'] }), false); assert.equal(iaEligible({ ...base, collection: 'printdisabled' }), false); assert.equal(iaEligible({ ...base, collection: ['lendinglibrary'] }), false);
  assert.equal(iaEligible({ ...base, mediatype: 'movies' }), false); assert.equal(iaEligible({ ...base, is_dark: true }), false);
  assert.equal(iaEligible({ mediatype: 'texts', date: '2007', licenseurl: 'https://creativecommons.org/licenses/by-sa/4.0/' }), true);
  assert.equal(iaEligible({ mediatype: 'texts', date: '2007', licenseurl: 'https://creativecommons.org/licenses/by-nc/4.0/' }), false);
  assert.equal(iaEligible({ mediatype: 'texts', date: '2007' }), false); assert.equal(iaEligible(null), false); assert.equal(iaEligible({}), false);
});
const resp = (status, headers = {}, body = '') => ({ status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, arrayBuffer: async () => (typeof body === 'string' ? new TextEncoder().encode(body) : body).buffer });
const epub = Uint8Array.of(0x50, 0x4b, 3, 4, 1, 2, 3);
const meta = (m) => resp(200, { 'content-type': 'application/json' }, JSON.stringify({ result: m }));
test('ia download: checks metadata first, follows redirects only within archive.org', async () => {
  const seen = [];
  const f = async (u) => { seen.push(u);
    if (u.includes('/metadata/')) return meta({ mediatype: 'texts', date: '1887', collection: ['americana'] });
    if (u.startsWith('https://archive.org/download/')) return resp(302, { location: 'https://dn760103.eu.archive.org/0/items/x/x.epub' });
    return resp(200, { 'content-type': 'application/epub+zip' }, epub); };
  const r = await libFetch('ia', '/download/x/x.epub', f); assert.equal(r.status, 200); assert.equal(r.type, 'application/epub+zip'); assert.ok(seen[0].includes('/metadata/x/metadata')); assert.equal(seen.length, 3);
});
test('ia download refuses lending items and never fetches the file', async () => {
  const seen = [];
  const f = async (u) => { seen.push(u); return meta({ mediatype: 'texts', date: '1950', collection: ['inlibrary', 'printdisabled'], 'access-restricted-item': 'true' }); };
  const r = await libFetch('ia', '/download/lend/lend.epub', f); assert.equal(r.status, 403); assert.equal(seen.length, 1);
});
test('evil redirects are refused', async () => {
  const okMeta = (u) => u.includes('/metadata/') ? meta({ mediatype: 'texts', date: '1887' }) : null;
  for (const loc of ['https://evil.example/x.epub', 'http://archive.org/x', 'https://archive.org.evil.example/x', 'https://evilarchive.org/x', 'https://user@archive.org/x', 'https://archive.org:8443/x', 'https://notarchive.org/x']) {
    const r = await libFetch('ia', '/download/x/x.epub', async (u) => okMeta(u) || resp(302, { location: loc })); assert.equal(r.status, 502, loc);
  }
  const w = await libFetch('ws', '/epub?page=A', async () => resp(302, { location: 'https://en.wikisource.org/x' })); assert.equal(w.status, 502);   // not an export host
});
test('type, size and magic-byte checks', async () => {
  const good = (u) => u.includes('/metadata/') ? meta({ mediatype: 'texts', date: '1887' }) : null;
  assert.equal((await libFetch('ia', '/download/x/x.epub', async (u) => good(u) || resp(200, { 'content-type': 'text/html' }, 'PK..'))).status, 502);
  assert.equal((await libFetch('ia', '/download/x/x.epub', async (u) => good(u) || resp(200, { 'content-type': 'application/epub+zip' }, '<html>nope'))).status, 502);
  assert.equal((await libFetch('ia', '/download/x/x.epub', async (u) => good(u) || resp(200, { 'content-type': 'application/epub+zip', 'content-length': String(60 * 1024 * 1024) }, epub))).status, 502);
  assert.equal((await libFetch('ia', '/search?q=plato', async () => resp(200, { 'content-type': 'application/json', 'content-length': String(3 * 1024 * 1024) }, '{}'))).status, 502);
  const pdf = await libFetch('ia', '/download/x/x.pdf', async (u) => good(u) || resp(200, { 'content-type': 'application/pdf' }, '%PDF-1.4 ...')); assert.equal(pdf.status, 200); assert.equal(pdf.type, 'application/pdf');
  assert.equal((await libFetch('ws', '/epub?page=Walden', async () => resp(200, { 'content-type': 'application/epub+zip' }, epub))).status, 200);
});
test('search works with a fake answer and 404 maps to 404', async () => {
  const r = await libFetch('ws', '/search?q=walden', async (u) => { assert.ok(u.startsWith('https://en.wikisource.org/w/api.php?')); return resp(200, { 'content-type': 'application/json; charset=utf-8' }, '{"query":{"pages":[]}}'); }); assert.equal(r.status, 200);
  assert.equal((await libFetch('ia', '/img/x', async () => resp(404))).status, 404);
  assert.equal((await libFetch('ia', '/img/x', async () => { throw new Error('net'); })).status, 504);
});
