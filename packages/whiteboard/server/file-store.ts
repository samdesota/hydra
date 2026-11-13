import {createHash, randomUUID} from 'node:crypto';
import {mkdir, open, readFile, readdir, rename, rm} from 'node:fs/promises';
import path from 'node:path';
import {formatBytes, maxBytes, MAX_PDF_BYTES, storedFileSchema, type StoredFile} from '../src/files.ts';

export function describeFile(bytes: Buffer, name: string) {
  if (!bytes.length || bytes.length > MAX_PDF_BYTES) throw new Error(`Files must contain 1 byte to ${formatBytes(MAX_PDF_BYTES)}`);
  let mimeType: StoredFile['mimeType'], width: number | undefined, height: number | undefined;
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && bytes.toString('ascii', 12, 16) === 'IHDR') {
    mimeType = 'image/png'; width = bytes.readUInt32BE(16); height = bytes.readUInt32BE(20);
  } else if (bytes.length >= 10 && /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) {
    mimeType = 'image/gif'; width = bytes.readUInt16LE(6); height = bytes.readUInt16LE(8);
  } else if (bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    mimeType = 'image/webp';
    const kind = bytes.toString('ascii', 12, 16);
    if (kind === 'VP8X') {width = 1 + bytes.readUIntLE(24, 3); height = 1 + bytes.readUIntLE(27, 3);}
    else if (kind === 'VP8 ' && bytes.subarray(23, 26).equals(Buffer.from([157, 1, 42]))) {width = bytes.readUInt16LE(26) & 16383; height = bytes.readUInt16LE(28) & 16383;}
    else if (kind === 'VP8L' && bytes[20] === 47) {const bits = bytes.readUInt32LE(21); width = (bits & 16383) + 1; height = ((bits >>> 14) & 16383) + 1;}
  } else if (bytes[0] === 255 && bytes[1] === 216) {
    mimeType = 'image/jpeg';
    for (let offset = 2; offset + 8 < bytes.length;) {
      if (bytes[offset++] !== 255) break;
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 217 || marker === 218) break;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker) && length >= 8) {
        height = bytes.readUInt16BE(offset + 3); width = bytes.readUInt16BE(offset + 5); break;
      }
      offset += length;
    }
  } else if (/%PDF-\d\.\d/.test(bytes.toString('latin1', 0, 1024))) {
    // PDF readers accept a header anywhere in the first 1 KiB.
    mimeType = 'application/pdf';
  } else {
    const types: Record<string, StoredFile['mimeType']> = {'.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json'};
    mimeType = types[path.extname(name).toLowerCase()];
    if (!mimeType) throw new Error('Supported files: PNG, JPEG, GIF, WebP, PDF, CSS, JS and JSON');
    const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    if (text.includes('\0')) throw new Error('Text files must be UTF-8 without NUL bytes');
    if (mimeType === 'application/json') JSON.parse(text);
  }
  if (bytes.length > maxBytes(mimeType)) throw new Error(`${mimeType === 'application/pdf' ? 'PDFs' : 'Images and text files'} must be at most ${formatBytes(maxBytes(mimeType))}`);
  if (mimeType.startsWith('image/') && (!width || !height || width * height > 40_000_000)) throw new Error('Invalid image dimensions or image exceeds 40 megapixels');
  return storedFileSchema.parse({id: randomUUID(), name: name.slice(0, 300), mimeType, width, height,
    byteSize: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')});
}

export function fileStore(directory: string) {
  const filename = (boardId: string, hash: string) => {
    if (!/^[a-f0-9-]{36}$/.test(boardId) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid asset address');
    return path.join(directory, boardId, hash);
  };
  return {
    async prune(retained: Map<string, Set<string>>) {
      await mkdir(directory, {recursive: true});
      for (const board of await readdir(directory, {withFileTypes: true})) {
        if (!board.isDirectory() || !/^[a-f0-9-]{36}$/.test(board.name)) continue;
        for (const file of await readdir(path.join(directory, board.name), {withFileTypes: true})) {
          if (file.isFile() && !retained.get(board.name)?.has(file.name)) await rm(path.join(directory, board.name, file.name));
        }
      }
    },
    async discardBoard(boardId: string) {
      const target = path.dirname(filename(boardId, '0'.repeat(64)));
      await rm(target, {recursive: true, force: true});
    },
    async put(boardId: string, bytes: Buffer, name: string) {
      const asset = describeFile(bytes, name), target = filename(boardId, asset.sha256);
      await mkdir(path.dirname(target), {recursive: true});
      const temporary = target + '.' + randomUUID() + '.tmp';
      try {
        const handle = await open(temporary, 'wx', 0o600);
        try {await handle.writeFile(bytes); await handle.sync();} finally {await handle.close();}
        await rename(temporary, target);
      }
      finally {await rm(temporary, {force: true});}
      return asset;
    },
    // Takes ownership of a staged upload: verifies it, then moves it into place.
    async adopt(boardId: string, staged: string, name: string) {
      const asset = describeFile(await readFile(staged), name), target = filename(boardId, asset.sha256);
      await mkdir(path.dirname(target), {recursive: true});
      await rename(staged, target);
      return asset;
    },
    path: (boardId: string, asset: StoredFile) => filename(boardId, asset.sha256),
    async read(boardId: string, asset: StoredFile) {
      const bytes = await readFile(filename(boardId, asset.sha256));
      if (bytes.length !== asset.byteSize || createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new Error('Stored file failed integrity check');
      return `data:${asset.mimeType};base64,${bytes.toString('base64')}`;
    },
    // Partial reads cannot verify the whole-file hash; the size check still
    // rejects truncated or replaced files. Full reads remain hash-checked.
    async readRange(boardId: string, asset: StoredFile, offset: number, length: number) {
      const handle = await open(filename(boardId, asset.sha256), 'r');
      try {
        if ((await handle.stat()).size !== asset.byteSize) throw new Error('Stored file failed integrity check');
        const size = Math.max(0, Math.min(length, asset.byteSize - offset)), bytes = Buffer.alloc(size);
        let read = 0;
        while (read < size) {
          const {bytesRead} = await handle.read(bytes, read, size - read, offset + read);
          if (!bytesRead) throw new Error('Stored file failed integrity check');
          read += bytesRead;
        }
        return bytes;
      } finally {await handle.close();}
    },
    async remove(boardId: string, hash: string) {await rm(filename(boardId, hash), {force: true});},
  };
}
