// Bounded ZIP reader for EPUB's stored/deflated entries. No extraction to disk.
export const MAX_EPUB_BYTES = 80 * 1024 * 1024;
const MAX_EXPANDED = 160 * 1024 * 1024, MAX_ENTRY = 24 * 1024 * 1024;
export function crc32(bytes: Uint8Array) {
  let crc = -1;
  for (const byte of bytes) {crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));}
  return (crc ^ -1) >>> 0;
}
export async function readArchive(blob: Blob): Promise<Record<string, Uint8Array>> {
  if (!blob.size || blob.size > MAX_EPUB_BYTES) throw new Error('Choose an EPUB smaller than 80 MB.');
  const bytes = new Uint8Array(await blob.arrayBuffer()), view = new DataView(bytes.buffer);
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
  if (end < 0 || end < bytes.length - 65557) throw new Error('This file is not a valid EPUB archive.');
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error('Split EPUB archives are unsupported.');
  const count = view.getUint16(end + 10, true), directory = view.getUint32(end + 16, true);
  if (!count || count > 10000 || directory + view.getUint32(end + 12, true) !== end) throw new Error('Invalid or oversized EPUB directory.');
  const files: Record<string, Uint8Array> = Object.create(null);
  let cursor = directory, total = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) throw new Error('Invalid EPUB entry.');
    const flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true), checksum = view.getUint32(cursor + 16, true);
    const compressed = view.getUint32(cursor + 20, true), size = view.getUint32(cursor + 24, true), nameSize = view.getUint16(cursor + 28, true);
    const start = view.getUint32(cursor + 42, true);
    const name = new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(cursor + 46, cursor + 46 + nameSize));
    cursor += 46 + nameSize + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
    if (cursor > end || !name || name.startsWith('/') || name.includes('\\') || name.includes('\0') || name.split('/').includes('..') || Object.hasOwn(files, name)) throw new Error('Invalid EPUB file path.');
    if (flags & 1 || ![0, 8].includes(method)) throw new Error('Encrypted or unsupported EPUB compression.');
    total += size;
    if (size > MAX_ENTRY || total > MAX_EXPANDED || start + 30 > directory || view.getUint32(start, true) !== 0x04034b50) throw new Error('EPUB exceeds safe extraction limits.');
    const localNameSize = view.getUint16(start + 26, true);
    if (view.getUint16(start + 8, true) !== method || view.getUint16(start + 6, true) !== flags ||
        new TextDecoder().decode(bytes.subarray(start + 30, start + 30 + localNameSize)) !== name) throw new Error('Inconsistent EPUB entry.');
    const dataStart = start + 30 + localNameSize + view.getUint16(start + 28, true);
    if (dataStart + compressed > directory) throw new Error('Truncated EPUB entry.');
    const source = bytes.slice(dataStart, dataStart + compressed);
    let result = source;
    if (method === 8) {
      const reader = new Blob([source]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const chunks: Uint8Array[] = []; let length = 0;
      try {while (true) {const part = await reader.read(); if (part.done) break; length += part.value.length;
        if (length > size) throw new Error('Invalid EPUB expanded size.'); chunks.push(part.value);
      }} finally {await reader.cancel();}
      result = new Uint8Array(length); let at = 0; for (const chunk of chunks) {result.set(chunk, at); at += chunk.length;}
    }
    if (result.length !== size || crc32(result) !== checksum) throw new Error('Damaged EPUB file.');
    if (!name.endsWith('/')) files[name] = result;
  }
  if (new TextDecoder().decode(files.mimetype).trim() !== 'application/epub+zip' || !files['META-INF/container.xml']) throw new Error('This archive is not an EPUB book.');
  if (files['META-INF/encryption.xml']) throw new Error('Encrypted EPUB resources are unsupported. Import a DRM-free book without encrypted fonts.');
  return files;
}
