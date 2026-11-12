import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {MAX_EPUB_BYTES, readArchive} from '../src/archive.ts';

const idPattern = /^[a-f0-9]{64}$/;
const chunkSize = 384 * 1024;
const colors = new Set(['yellow', 'green', 'blue', 'pink', 'purple']);
const MAX_HIGHLIGHTS = 50000;
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
// The browser owns highlights (IndexedDB) and mirrors a read-only copy here.
function cleanHighlight(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !/^[a-z0-9-]{8,64}$/.test(value.id) || !idPattern.test(value.bookId || '')) throw new Error('Invalid highlight.');
  return {id: value.id, bookId: value.bookId, book: text(value.book, 500), author: text(value.author, 500), chapter: text(value.chapter, 500),
    text: text(value.text, 8000), note: text(value.note, 4000), color: colors.has(value.color) ? value.color : 'yellow',
    created: Number.isFinite(value.created) ? value.created : 0, updated: Number.isFinite(value.updated) ? value.updated : 0};
}
const inside = (file, folder) => file === folder || file.startsWith(folder + path.sep);

export async function openAgentEpubLibrary(directory) {
  await mkdir(directory, {recursive: true, mode: 0o700});
  const epubPath = id => path.join(directory, `${id}.epub`);
  const metadataPath = id => path.join(directory, `${id}.json`);
  const highlightsPath = path.join(directory, 'highlights.json');
  async function readHighlights() {
    try {const value = JSON.parse(await readFile(highlightsPath, 'utf8')); return Array.isArray(value) ? value : [];}
    catch {return [];}
  }
  let highlightWrites = Promise.resolve();
  function storeHighlights(body) {
    if (!body || typeof body !== 'object' || !Array.isArray(body.highlights)) throw new Error('Invalid highlights.');
    const incoming = body.highlights.map(cleanHighlight);
    const write = highlightWrites.then(async () => {
      const merged = new Map((body.replace === true ? [] : await readHighlights()).map(item => [item.id, item]));
      for (const item of incoming) merged.set(item.id, item);
      if (merged.size > MAX_HIGHLIGHTS) throw new Error('Too many highlights.');
      const temporary = highlightsPath + '.tmp';
      await writeFile(temporary, JSON.stringify([...merged.values()]), {mode: 0o600}); await rename(temporary, highlightsPath);
      return {ok: true, count: merged.size};
    });
    highlightWrites = write.then(() => {}, () => {});
    return write;
  }
  async function findHighlights(input = {}) {
    const query = typeof input.query === 'string' ? input.query.toLocaleLowerCase() : '';
    const book = typeof input.book === 'string' ? input.book.toLocaleLowerCase() : '';
    const limit = Number.isSafeInteger(input.limit) && input.limit > 0 ? Math.min(input.limit, 500) : 100;
    const matches = (await readHighlights())
      .filter(item => !book || item.bookId === book || item.book.toLocaleLowerCase().includes(book))
      .filter(item => !query || `${item.text}\n${item.note}`.toLocaleLowerCase().includes(query))
      .sort((a, b) => b.created - a.created);
    return {total: matches.length, highlights: matches.slice(0, limit).map(({id, bookId, book, author, chapter, text, note, color, created}) =>
      ({id, bookId, book, author, chapter, text, ...(note ? {note} : {}), color, created: new Date(created).toISOString()}))};
  }
  async function list() {
    const entries = await readdir(directory);
    const books = [];
    for (const name of entries.filter(name => idPattern.test(name.slice(0, -5)) && name.endsWith('.json'))) {
      try {
        const value = JSON.parse(await readFile(path.join(directory, name), 'utf8'));
        const info = await stat(epubPath(value.id));
        if (idPattern.test(value.id) && typeof value.name === 'string' && info.isFile()) books.push({...value, size: info.size});
      } catch {}
    }
    return books.sort((a, b) => a.added - b.added);
  }
  async function stage(file, folders, signal) {
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('EPUB path must be absolute.');
    signal.throwIfAborted();
    const resolved = await realpath(file);
    const roots = await Promise.all(folders.map(folder => realpath(folder)));
    if (!roots.some(folder => inside(resolved, folder))) throw new Error('EPUB must be inside an authorized workspace.');
    const info = await stat(resolved);
    if (!info.isFile() || !info.size || info.size > MAX_EPUB_BYTES) throw new Error('Choose an EPUB file smaller than 80 MB.');
    const bytes = await readFile(resolved); signal.throwIfAborted();
    await readArchive(new Blob([bytes])); signal.throwIfAborted();
    const id = createHash('sha256').update(bytes).digest('hex');
    const metadata = {id, name: path.basename(resolved), added: Date.now()};
    await writeFile(epubPath(id), bytes, {mode: 0o600});
    await writeFile(metadataPath(id), JSON.stringify(metadata), {mode: 0o600});
    return metadata;
  }
  return {
    manifest: {id: 'hydra.epub', version: '1.0.0', apiVersion: 1, name: 'Books', capabilities: ['Import EPUBs', 'Read highlights']},
    context(_sessionId, signal, runtime = {}) {
      const folders = runtime.folders || [];
      return {tools: [{name: 'import_epub', description: 'Import a DRM-free EPUB file from an authorized workspace into the Hydra Library. The file must already exist on disk.',
        inputSchema: {type: 'object', additionalProperties: false, required: ['path'], properties: {path: {type: 'string', description: 'Absolute path to an EPUB file in an authorized workspace.'}}}},
      {name: 'list_highlights', description: "Read the user's highlights and notes from books in the Hydra Library, newest first. Each result includes the book, chapter, highlighted text, the user's note (if any), color and creation time.",
        inputSchema: {type: 'object', additionalProperties: false, properties: {
          book: {type: 'string', description: 'Optional book title (substring, case-insensitive) or book id to restrict results.'},
          query: {type: 'string', description: 'Optional text to search for in highlighted text and notes.'},
          limit: {type: 'integer', minimum: 1, maximum: 500, description: 'Maximum highlights to return (default 100).'}}}}],
      async call(name, input) {
        if (name === 'list_highlights') return {content: [{type: 'text', text: JSON.stringify(await findHighlights(input || {}))}]};
        if (name !== 'import_epub') throw new Error('Unknown EPUB tool.');
        const book = await stage(input?.path, folders, signal);
        return {content: [{type: 'text', text: JSON.stringify({imported: true, book: book.name, id: book.id})}]};
      }};
    },
    async request(parts, body, url) {
      if (!parts.length && body === undefined) return list();
      if (parts[0] === 'highlights' && parts.length === 1) return body === undefined ? findHighlights({limit: 500}) : storeHighlights(body);
      const id = parts[0];
      if (!idPattern.test(id || '')) throw new Error('Invalid EPUB import.');
      if (parts.length === 1 && body === undefined) {
        const offset = Number(url.searchParams.get('offset') || 0), info = await stat(epubPath(id));
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > info.size) throw new Error('Invalid EPUB offset.');
        const bytes = await readFile(epubPath(id));
        const end = Math.min(bytes.length, offset + chunkSize);
        return {data: bytes.subarray(offset, end).toString('base64'), next: end, size: bytes.length};
      }
      if (parts[1] === 'complete' && parts.length === 2 && body !== undefined) {
        await Promise.all([unlink(epubPath(id)).catch(() => {}), unlink(metadataPath(id)).catch(() => {})]);
        return {ok: true};
      }
      throw new Error('Unknown EPUB request.');
    },
  };
}
