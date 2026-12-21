// Discover sources (v1.6.0): result shaping, duplicate collapsing and licence lines. Pure functions, no network, no DOM (tested in test/sources.test.mjs).
// The network side lives in discover.js; the proxies (serve.mjs + desktop app) hold the real allowlists.
export const SRC = {
  gb: { name: 'Gutenberg', pref: 3, home: 'https://www.gutenberg.org/' },
  ia: { name: 'Internet Archive', pref: 1, home: 'https://archive.org/' },
  ws: { name: 'Wikisource', pref: 2, home: 'https://en.wikisource.org/' },
};
export const SRC_ORDER = ['gb', 'ia', 'ws'];

const strip = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function titleKey(t) {
  let s = strip(t).replace(/\s*[\/:;].*$/, '').replace(/\(.*?\)/g, ' ').replace(/^(the|a|an)\s+/, '');
  return s.replace(/[^a-z0-9]+/g, ' ').trim();
}
export function lastName(a) { const w = strip(a).replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean); return w[w.length - 1] || ''; }

// Internet Archive creators look like "Marcus Aurelius, Emperor of Rome, 121-180" or "Jowett, Benjamin, 1817-1893": keep the first creator, "First Last".
export function iaAuthor(c) {
  let one = [].concat(c || [])[0]; if (!one) return '';
  one = String(one).replace(/\s*,?\s*\(?\b\d{3,4}\??\s*[-–]\s*\d{0,4}\??\)?\.?/g, '').replace(/\s+/g, ' ').trim();
  const parts = one.split(/\s*,\s*/).filter(Boolean);
  if (parts.length >= 2 && parts[1].split(' ').length <= 3 && !/\b(of|the|sir|baron|emperor|king|saint|st\.?)\b/i.test(parts[1])) return `${parts[1]} ${parts[0]}`.trim();
  return parts[0] || '';
}
const oneLine = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const shortTitle = (t) => { let s = oneLine([].concat(t || '')[0]).replace(/\s+\/\s+.*$/, ''); if (s.length > 70) s = s.replace(/\s+[:;]\s+.*$/, ''); return s.replace(/[\s.:;,]+$/, '').slice(0, 140); };

export function parseIa(json) {
  const docs = json?.response?.docs; if (!Array.isArray(docs)) return [];
  const out = [];
  for (const d of docs) {
    if (!d || typeof d.identifier !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._\-]{0,99}$/.test(d.identifier) || d.identifier.includes('..')) continue;
    const title = shortTitle(d.title); if (!title) continue;
    out.push({ src: 'ia', id: d.identifier, title, author: iaAuthor(d.creator), year: parseInt(d.year, 10) || null, lang: [].concat(d.language || [])[0] || '', lic: licenceFrom(d.licenseurl) });
  }
  return out;
}
export function parseWs(json) {
  const pages = json?.query?.pages; if (!Array.isArray(pages)) return [];
  const out = [];
  for (const p of [...pages].sort((a, b) => (a.index || 0) - (b.index || 0))) {
    const t = oneLine(p?.title);
    if (!t || t.includes('/') || p.pageprops?.disambiguation !== undefined || /^(Encyclop|Dictionary of|Index:|Page:|Category:|Author:|Portal:|Wikisource:|Template:)/i.test(t)) continue;
    const cats = (p.categories || []).map((c) => String(c.title || ''));
    if (!cats.some((c) => /^Category:PD-/i.test(c))) continue;       // only texts marked public domain
    const yc = cats.map((c) => /^Category:(\d{4}) works$/.exec(c)).find(Boolean);
    out.push({ src: 'ws', id: t, title: t.slice(0, 140), author: '', year: yc ? Number(yc[1]) : null, lang: 'English', lic: 'pd' });
  }
  return out;
}
export function licenceFrom(url) {
  const u = String(url || '');
  if (/creativecommons\.org\/publicdomain\/zero/i.test(u)) return 'cc0';
  const m = /creativecommons\.org\/licenses\/(by(?:-sa)?)\//i.exec(u); if (m) return m[1].toLowerCase();
  return 'pd';
}
export function licenceLine(it) {
  if (it.src === 'gb') return 'Public domain in the USA. Free from Project Gutenberg.';
  if (it.src === 'ws') return 'Public domain text from Wikisource. Wikisource\u2019s own additions are CC BY-SA 4.0, credited to Wikisource contributors.';
  if (it.lic === 'cc0') return 'Creative Commons CC0 (public domain dedication), from the Internet Archive.';
  if (it.lic === 'by' || it.lic === 'by-sa') return `Creative Commons ${it.lic === 'by' ? 'BY' : 'BY-SA'}, from the Internet Archive. Credit the author and the Internet Archive.`;
  return 'Public domain' + (it.year ? ` (published ${it.year})` : ' (published before 1930)') + ', from the Internet Archive.';
}
export function sourceLink(it) {
  if (it.src === 'gb') return 'https://www.gutenberg.org/ebooks/' + encodeURIComponent(it.id);
  if (it.src === 'ia') return 'https://archive.org/details/' + encodeURIComponent(it.id);
  return 'https://en.wikisource.org/wiki/' + encodeURIComponent(String(it.id).replace(/ /g, '_')).replace(/%2C/g, ',').replace(/%3A/g, ':');
}

// Merge lists from several sources: drop duplicates (same title key and same author, or one side has no author), keeping the preferred source
// (Standard Ebooks would come first but is not offered, see README; then Gutenberg, then Wikisource, then Internet Archive), then interleave so every source shows near the top.
export function mergeResults(lists) {
  const kept = [];
  for (const key of Object.keys(lists)) {
    (lists[key] || []).forEach((it, idx) => {
      const tk = titleKey(it.title), ln = lastName(it.author);
      const hit = kept.find((k) => k.tk === tk && tk && (!k.ln || !ln || k.ln === ln));
      if (!hit) { kept.push({ it, idx, tk, ln }); return; }
      if ((SRC[it.src]?.pref || 0) > (SRC[hit.it.src]?.pref || 0)) { hit.alt = hit.it; hit.it = it; hit.idx = Math.min(hit.idx, idx); hit.ln = hit.ln || ln; }
      else { hit.alt = hit.alt || it; hit.ln = hit.ln || ln; }
    });
  }
  return kept.sort((a, b) => a.idx - b.idx || (SRC[b.it.src]?.pref || 0) - (SRC[a.it.src]?.pref || 0)).map((k) => (k.alt ? { ...k.it, alsoOn: [k.alt.src] } : k.it));
}
export const sniff = (bytes) => (bytes[0] === 0x50 && bytes[1] === 0x4b ? 'epub' : bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 ? 'pdf' : null);
