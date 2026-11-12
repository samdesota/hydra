import {deflateRawSync} from 'node:zlib';
import {crc32} from '../src/archive.ts';
export function zip(entries, compress = true) {
  const locals = [], records = []; let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const raw = Buffer.from(value), data = compress && name !== 'mimetype' ? deflateRawSync(raw) : raw;
    const method = data === raw ? 0 : 8, filename = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(filename.length, 26);
    const record = Buffer.alloc(46); record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(method, 10);
    record.writeUInt32LE(crc32(raw), 16); record.writeUInt32LE(data.length, 20); record.writeUInt32LE(raw.length, 24); record.writeUInt16LE(filename.length, 28); record.writeUInt32LE(offset, 42);
    locals.push(local, filename, data); records.push(record, filename); offset += local.length + filename.length + data.length;
  }
  const directory = Buffer.concat(records), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(records.length / 2, 8); end.writeUInt16LE(records.length / 2, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
export const chapters = ['The quiet shore', 'A map of small things', 'Returning home'];
export function fixtureEntries() {
  return {mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/book.opf"/></rootfiles></container>',
    'EPUB/book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Art of Paying Attention</dc:title><dc:creator>Hydra Test Library</dc:creator></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cover" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/>${chapters.map((_, i) => `<item id="c${i}" href="chapter${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
    'EPUB/cover.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900"><rect width="600" height="900" fill="#315c52"/><circle cx="300" cy="250" r="120" fill="#d7c889"/><path d="M160 560h280M190 620h220" stroke="#f7f1d7" stroke-width="18"/><text x="300" y="470" fill="#f7f1d7" font-family="serif" font-size="52" text-anchor="middle">ATTENTION</text></svg>`,
    'EPUB/nav.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${chapters.map((label, i) => `<li><a href="chapter${i}.xhtml">${label}</a></li>`).join('')}</ol></nav></body></html>`,
    ...Object.fromEntries(chapters.map((title, i) => [`EPUB/chapter${i}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1><p><em>Notes on noticing the world around us</em></p><div id="d0">Some books set every paragraph in a division rather than a paragraph element.</div>${Array.from({length: 28}, (_, j) => `<p id="p${j}">The path beside the water changed with every visit. On some mornings it was the light that drew our attention; on others, the sound of a single bird carried farther than we expected. We learned to slow down, to notice the small things, and to leave room for a different way of seeing.</p>`).join('')}<p><a href="chapter2.xhtml">Read a related passage</a></p><script>parent.postMessage({type:'unsafe-book-script'},'*')</script><img src="https://example.invalid/tracker" onerror="parent.postMessage({type:'unsafe-book-script'},'*')"/></body></html>`])),
  };
}
export const fixtureEpub = () => zip(fixtureEntries());
