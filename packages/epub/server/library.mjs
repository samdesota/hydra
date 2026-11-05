import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, realpath, stat, unlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {MAX_EPUB_BYTES, readArchive} from '../src/archive.ts';

const idPattern = /^[a-f0-9]{64}$/;
const chunkSize = 384 * 1024;
const inside = (file, folder) => file === folder || file.startsWith(folder + path.sep);

export async function openAgentEpubLibrary(directory) {
  await mkdir(directory, {recursive: true, mode: 0o700});
  const epubPath = id => path.join(directory, `${id}.epub`);
  const metadataPath = id => path.join(directory, `${id}.json`);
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
    manifest: {id: 'hydra.epub', version: '1.0.0', apiVersion: 1, name: 'Books', capabilities: ['Import EPUBs']},
    context(_sessionId, signal, runtime = {}) {
      const folders = runtime.folders || [];
      return {tools: [{name: 'import_epub', description: 'Import a DRM-free EPUB file from an authorized workspace into the Hydra Library. The file must already exist on disk.',
        inputSchema: {type: 'object', additionalProperties: false, required: ['path'], properties: {path: {type: 'string', description: 'Absolute path to an EPUB file in an authorized workspace.'}}}}],
      async call(name, input) {
        if (name !== 'import_epub') throw new Error('Unknown EPUB tool.');
        const book = await stage(input?.path, folders, signal);
        return {content: [{type: 'text', text: JSON.stringify({imported: true, book: book.name, id: book.id})}]};
      }};
    },
    async request(parts, body, url) {
      if (!parts.length && body === undefined) return list();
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
