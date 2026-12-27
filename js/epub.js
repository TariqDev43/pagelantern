// EPUB reader: unzip (JSZip), read OPF/spine/TOC, give back sanitized chapter HTML with images as blob URLs.
const parseXml = (t, type = 'application/xml') => new DOMParser().parseFromString(t, type);
const ns = (el, name) => [...el.getElementsByTagNameNS('*', name)];
const dirOf = p => p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
function resolve(base, rel) {
  const [pathPart, frag = ''] = rel.split('#');
  if (!pathPart) return { path: base, frag };
  const u = new URL(pathPart, 'http://x/' + dirOf(base));
  let p = u.pathname.slice(1); try { p = decodeURIComponent(p); } catch {}
  return { path: p, frag: decodeURIComponent(frag) };
}
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

export async function openEpub(blob) {
  const zip = await JSZip.loadAsync(blob);
  const file = (p) => zip.file(p) || zip.file(encodeURI(p)) || null;
  const text = async (p) => { const f = file(p); if (!f) throw new Error('Missing ' + p); return f.async('string'); };

  const container = parseXml(await text('META-INF/container.xml'));
  const opfPath = ns(container, 'rootfile')[0]?.getAttribute('full-path');
  if (!opfPath) throw new Error('Not a valid EPUB (no package file)');
  const opf = parseXml(await text(opfPath));
  const md = (n) => ns(opf, n)[0]?.textContent?.trim() || '';

  const manifest = {};
  for (const it of ns(opf, 'item')) manifest[it.getAttribute('id')] = { href: resolve(opfPath, it.getAttribute('href')).path, type: it.getAttribute('media-type') || '', props: it.getAttribute('properties') || '' };
  const spine = ns(opf, 'itemref').filter(r => r.getAttribute('linear') !== 'no').map(r => manifest[r.getAttribute('idref')]).filter(Boolean)
    .filter(m => /x?html|xml/.test(m.type));
  if (!spine.length) throw new Error('This EPUB has no readable chapters');
  const spineIdx = new Map(spine.map((m, i) => [m.href, i]));

  // ----- table of contents
  const toc = [];
  const navItem = Object.values(manifest).find(m => /\bnav\b/.test(m.props));
  const addToc = (label, href, base, depth) => {
    if (!href) return; const r = resolve(base, href); const c = spineIdx.get(r.path);
    if (c === undefined || !label) return; toc.push({ label: label.replace(/\s+/g, ' ').trim(), c, frag: r.frag, depth });
  };
  try {
    if (navItem) {
      const d = parseXml(await text(navItem.href), 'text/html');
      const navs = [...d.querySelectorAll('nav')];
      const nav = navs.find(n => (n.getAttribute('epub:type') || n.getAttribute('type') || '') === 'toc') || navs[0];
      const walk = (ol, depth) => { for (const li of ol.children) { const a = li.querySelector(':scope>a, :scope>span>a'); if (a) addToc(a.textContent, a.getAttribute('href'), navItem.href, depth); const sub = li.querySelector(':scope>ol'); if (sub) walk(sub, depth + 1); } };
      const top = nav?.querySelector('ol'); if (top) walk(top, 0);
    }
    if (!toc.length) {
      const ncxItem = Object.values(manifest).find(m => /ncx/.test(m.type));
      if (ncxItem) {
        const d = parseXml(await text(ncxItem.href));
        const walk = (el, depth) => { for (const np of [...el.children].filter(e => e.localName === 'navPoint')) { const lab = ns(np, 'text')[0]?.textContent; const c = ns(np, 'content')[0]?.getAttribute('src'); addToc(lab, c, ncxItem.href, depth); walk(np, depth + 1); } };
        walk(ns(d, 'navMap')[0], 0);
      }
    }
  } catch (e) { console.warn('toc', e); }

  const titleOfChapter = new Map();
  for (const t of toc) if (!titleOfChapter.has(t.c) && !t.frag) titleOfChapter.set(t.c, t.label);
  for (const t of toc) if (!titleOfChapter.has(t.c)) titleOfChapter.set(t.c, t.label);

  // ----- cover
  let cover = null;
  try {
    let item = Object.values(manifest).find(m => /cover-image/.test(m.props));
    if (!item) { const id = ns(opf, 'meta').find(m => m.getAttribute('name') === 'cover')?.getAttribute('content'); item = manifest[id]; }
    if (item && file(item.href)) cover = new Blob([await file(item.href).async('uint8array')], { type: item.type || 'image/jpeg' });
  } catch {}

  const urls = new Map();
  async function blobUrl(path) {
    if (urls.has(path)) return urls.get(path);
    const f = file(path); if (!f) return null;
    const ext = path.split('.').pop().toLowerCase();
    const u = URL.createObjectURL(new Blob([await f.async('uint8array')], { type: MIME[ext] || 'application/octet-stream' }));
    urls.set(path, u); return u;
  }

  const cache = new Map();
  async function load(i) {
    if (cache.has(i)) return cache.get(i);
    const m = spine[i];
    const raw = await text(m.href);
    let doc = parseXml(raw, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) doc = parseXml(raw, 'text/html');
    const srcBody = doc.body || ns(doc.documentElement, 'body')[0];
    const out = document.implementation.createHTMLDocument('');
    const body = out.body; if (srcBody) body.appendChild(out.importNode(srcBody, true));
    // Clean what the page will really show: XHTML keeps <IFRAME> or ONCLICK in capitals apart from their lower-case names, and showing the chapter turns
    // them into real ones. Written out and read once as HTML, every name is lower case before the cleaning starts.
    body.innerHTML = body.innerHTML;
    body.querySelectorAll('script,style,link,meta,base,iframe,frame,frameset,object,embed,form,audio,video,noscript,template,title').forEach(n => n.remove());
    body.querySelectorAll('[style]').forEach(n => n.removeAttribute('style'));
    body.querySelectorAll('*').forEach(n => { for (const a of [...n.attributes]) if (/^on/i.test(a.name)) n.removeAttribute(a.name); });
    // svg wrapping a single image (common for covers) -> plain img
    for (const s of [...body.querySelectorAll('svg')]) {
      const im = s.querySelector('image'); if (!im) { s.remove(); continue; }
      const href = im.getAttribute('xlink:href') || im.getAttribute('href'); const img = out.createElement('img'); img.setAttribute('src', href || ''); img.setAttribute('alt', ''); s.replaceWith(img);
    }
    for (const img of body.querySelectorAll('img')) {
      img.removeAttribute('width'); img.removeAttribute('height'); img.removeAttribute('srcset'); img.setAttribute('loading', 'eager');
      const src = img.getAttribute('src') || ''; if (/^(data:|blob:)/.test(src)) continue;
      const r = resolve(m.href, src); const u = await blobUrl(r.path);
      if (u) img.setAttribute('src', u); else img.remove();
    }
    for (const a of body.querySelectorAll('a[href],area[href]')) {
      const h = a.getAttribute('href');
      if (/^(https?:|mailto:)/i.test(h)) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer'); }
      else { const r = resolve(m.href, h); a.setAttribute('href', '#'); a.dataset.int = r.path + '#' + r.frag; }
    }
    let title = titleOfChapter.get(i);
    if (!title) { const h = body.querySelector('h1,h2,h3,h4,title'); title = h?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 80) || ''; }
    const res = { html: body.innerHTML, title };
    cache.set(i, res); return res;
  }

  const chapters = spine.map((m, i) => ({
    title: titleOfChapter.get(i) || '', weight: file(m.href)?._data?.uncompressedSize || 4000, load: () => load(i),
  }));
  const lang = md('language') || 'en';
  return {
    kind: 'epub', meta: { title: md('title') || 'Untitled', author: ns(opf, 'creator')[0]?.textContent?.trim() || '', lang: lang.slice(0, 2) }, cover,
    chapters, toc, spineIdx, files: { resolveInternal: (s) => { const [p, f] = s.split('#'); return { c: spineIdx.get(p), frag: f }; } },
    dispose() { urls.forEach(u => URL.revokeObjectURL(u)); urls.clear(); cache.clear(); },
  };
}
