#!/usr/bin/env node
// Builds sample/pagelantern-sample.epub: a short original text written for this project (CC0 1.0, public-domain dedication), so the repo ships a book nobody owns.
// Dependency-free: a tiny deterministic zip writer (same input, same bytes). Usage: node scripts/make-sample-epub.mjs
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TITLE = 'A Short Guide to Slow Reading', AUTHOR = 'The Pagelantern Project', ID = 'urn:uuid:5d3a7c1e-0b6f-4c52-9d54-2f8e6a1b7c01', LANG = 'en';

const chapters = [
  ['Why slow?', `
<p>Most of what we read these days is read in passing: a headline between two meetings, a message on a crowded train, a page skimmed for the one fact it holds. There is nothing wrong with that. A road sign is meant to be read at speed. But a book is not a road sign, and a book read like one gives back about as much.</p>
<p>Slow reading is not reading with a frown. It is reading with room around the words. You let a sentence finish before you start the next one. You notice when a paragraph changed its mind. You stop, now and then, simply because something deserved it.</p>
<blockquote><p>A good page is a small room. It is polite to stay a while before you leave.</p></blockquote>
<p>This little book is both a guide and a test drive. Every page of it is here for you to practise on: turn the pages, select a word, write in the margin, change the light. Nothing you do is sent anywhere. The book stays on your device, and so do your notes.</p>`],
  ['The lantern keeper', `
<p>Long ago, on a coast with more fog than houses, there lived a lantern keeper named Odalys. Her tower stood at the end of a stony path, and every evening she climbed its ninety-one steps with a can of oil and a pocket of matches.</p>
<p>Ships passed the tower all night. Most of their sailors never saw Odalys, and she never saw them. She only saw the sea, which was dark, and the light, which was hers. Yet she kept the flame exactly as bright at midnight as she had at dusk, because the one ship that needed it was always the one she could not see.</p>
<p>One winter a young sailor came ashore, soaked and a little ashamed. His boat had found the rocks, he said, but the light had found him first. He wanted to thank the keeper, and he had expected a grand person in a grand room. He found a woman with oil on her sleeves, eating soup.</p>
<p>&ldquo;You kept it burning,&rdquo; he said.</p>
<p>&ldquo;That is the whole job,&rdquo; said Odalys. &ldquo;The rest is waiting.&rdquo;</p>
<p>Reading, she liked to say afterwards, was much the same. You hold the light steady for whoever arrives, and sometimes the one who arrives is you, a year later, lost and grateful.</p>`],
  ['Words worth a second look', `
<p>Some words reward a pause. Try it here: double-click any word in this chapter, or select it and press <em>D</em>, and Pagelantern will show how it is said, what it means and a few similar words. (This needs the local server; a plain static copy hides it.)</p>
<p>An old parchment can be a <em>palimpsest</em>: a page scraped clean and written on again, with the earlier text still faintly there beneath the later one. Memory is often like that. So is a well-loved book, where your own pencil marks sit over what you underlined ten years ago.</p>
<p>Some things are <em>ephemeral</em>, lasting only a day, like the mist on the lantern keeper's glass. A voice can be <em>sonorous</em>, full and deep, the way a church bell is. A mood can be <em>tranquil</em> without being dull, and a plan can be <em>meticulous</em> without being any fun at all.</p>
<p>There is no vocabulary test. The point is the pause itself. A word you looked up on Tuesday has a way of turning up again on Friday, as if it had been waiting for you to be ready.</p>`],
  ['Marking the margins', `
<p>Writing in a book was once considered rude. Then readers discovered that it was the fastest way to make a book theirs. Pagelantern keeps the habit and drops the mess.</p>
<h2>Highlights</h2>
<p>Select a few words and choose a colour. The highlight stays with the passage, even if you change the font, the size or the width of the page. Yellow for things to remember, green for things to try, rose for things to argue with.</p>
<h2>Notes</h2>
<p>Choose <em>Add note</em> and write what you thought. Your note is linked to the sentence that caused it. Later you can search every note across every book, and export them as plain Markdown that you can keep anywhere.</p>
<h2>Ribbons</h2>
<p>The ribbon button at the top lays a bookmark on the page you are reading, like a silk ribbon between the leaves. You can keep several, in different colours.</p>
<p>None of this is hard to remember, which is the idea. A tool for slow reading should get out of the way and let the page do the talking.</p>`],
  ['Coming back', `
<p>The last habit is the simplest one: come back. Read ten pages tonight and ten tomorrow. Pagelantern remembers where you stopped, down to the paragraph, so there is nothing to find and nothing to lose.</p>
<p>If you read aloud better than you read silently, press <em>N</em> to have the book read to you, one sentence at a time, with the sentence lit as it is spoken. If your eyes are tired, change the theme or the text size, or turn on the dark mode in the top bar. The book will wait.</p>
<p>Odalys would approve. The light stays on, the sea stays where it is, and whoever is out there in the dark gets home in the end.</p>
<p class="end">&mdash; The end &mdash;</p>
<h2>About this sample</h2>
<p>This text was written for the Pagelantern project and is dedicated to the public domain under the Creative Commons CC0 1.0 Universal dedication (https://creativecommons.org/publicdomain/zero/1.0/). Copy it, change it, print it. No permission is needed.</p>`],
];

const xhtml = (title, body) => `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${LANG}" xml:lang="${LANG}">\n<head><meta charset="utf-8"/><title>${title}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>\n<body>\n${body}\n</body>\n</html>\n`;
const files = [];
const add = (name, data) => files.push({ name, data: Buffer.from(data) });
add('mimetype', 'application/epub+zip');
add('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n`);
add('OEBPS/style.css', `body{font-family:serif;line-height:1.55}\nh1{font-size:1.6em;margin:1.2em 0 .6em}\nh2{font-size:1.15em;margin:1.4em 0 .4em}\nblockquote{margin:1.2em 1.5em;font-style:italic}\n.end{text-align:center;margin:2em 0}\n`);
const items = chapters.map(([t, b], i) => { const f = `ch${i + 1}.xhtml`; add('OEBPS/' + f, xhtml(t, `<h1>${t}</h1>${b}`)); return { f, t, id: 'ch' + (i + 1) }; });
add('OEBPS/nav.xhtml', xhtml('Contents', `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${items.map((x) => `<li><a href="${x.f}">${x.t}</a></li>`).join('')}</ol></nav>`));
add('OEBPS/toc.ncx', `<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${ID}"/></head><docTitle><text>${TITLE}</text></docTitle><navMap>${items.map((x, i) => `<navPoint id="n${i + 1}" playOrder="${i + 1}"><navLabel><text>${x.t}</text></navLabel><content src="${x.f}"/></navPoint>`).join('')}</navMap></ncx>\n`);
add('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">${ID}</dc:identifier><dc:title>${TITLE}</dc:title><dc:creator>${AUTHOR}</dc:creator><dc:language>${LANG}</dc:language><dc:rights>CC0 1.0 Universal (public domain dedication)</dc:rights><dc:date>2026-12-19</dc:date><meta property="dcterms:modified">2026-12-19T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="css" href="style.css" media-type="text/css"/>${items.map((x) => `<item id="${x.id}" href="${x.f}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine toc="ncx">${items.map((x) => `<itemref idref="${x.id}"/>`).join('')}</spine></package>\n`);

// --- tiny deterministic zip writer (mimetype stored first, the rest deflated, fixed timestamp) ---
const DT = (1 << 16 | 0) + 0, DATE = ((2026 - 1980) << 9) | (12 << 5) | 19;   // 2026-12-19 00:00:00
const parts = [], central = []; let off = 0;
for (const f of files) {
  const name = Buffer.from(f.name), stored = f.name === 'mimetype', data = stored ? f.data : zlib.deflateRawSync(f.data, { level: 9 }), crc = zlib.crc32(f.data);
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(stored ? 0 : 8, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(DATE, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
  parts.push(lh, name, data);
  const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(stored ? 0 : 8, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(DATE, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
  central.push(ch, name); off += 30 + name.length + data.length;
}
const cd = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
const out = path.join(root, 'sample', 'pagelantern-sample.epub');
fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, Buffer.concat([...parts, cd, end]));
console.log(`${out}: ${files.length} files, ${fs.statSync(out).size} bytes, ${chapters.length} chapters`);
