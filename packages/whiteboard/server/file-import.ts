import {lookup} from 'node:dns/promises';
import type {LookupAddress} from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import {isIP} from 'node:net';
import {open, realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {MAX_FILE_BYTES, MAX_PDF_BYTES, fileImportSchema} from '../src/files.ts';

// Reject non-public destinations, including IPv4-mapped IPv6. DNS is pinned on
// the actual connection and revalidated on every redirect.
export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 ||
      a === 192 && (b === 168 || b === 0 || b === 2) || a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19 || b === 51) || a === 203 && b === 0);
  }
  // Public global unicast only; exclude transition/tunneling and documentation.
  if (isIP(address) !== 6 || !/^[23]/.test(address) || /^(2002:|3fff:)/i.test(address)) return false;
  const parts = address.split(':');
  return parts[0] !== '2001' || (parseInt(parts[1] || '0', 16) > 0x1ff && parseInt(parts[1], 16) !== 0xdb8);
}
// Only PDFs may exceed the image limit; anything else stops at MAX_FILE_BYTES.
async function bounded(stream: AsyncIterable<Uint8Array>) {
  const chunks: Buffer[] = []; let size = 0, limit = MAX_PDF_BYTES, sniffed = false;
  for await (const chunk of stream) {
    size += chunk.length;
    chunks.push(Buffer.from(chunk));
    if (!sniffed && (size >= 1024 || size > MAX_FILE_BYTES)) {
      sniffed = true;
      if (!/%PDF-\d\.\d/.test(Buffer.concat(chunks).toString('latin1', 0, 1024))) limit = MAX_FILE_BYTES;
    }
    if (size > limit) throw new Error(`File exceeds ${limit} bytes; original quality was not changed`);
  }
  return Buffer.concat(chunks);
}
export async function download(url: URL, signal: AbortSignal, redirects = 0): Promise<Buffer> {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use a public HTTP(S) URL without credentials');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  signal.throwIfAborted();
  const addresses = isIP(hostname) ? [{address: hostname, family: isIP(hostname)}] : await new Promise<LookupAddress[]>((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener('abort', aborted, {once: true});
    void lookup(hostname, {all: true}).then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(({address}) => !publicAddress(address))) throw new Error('URL must resolve to a public network address');
  const selected = addresses[0];
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).get(url, {
      // Some public image hosts reject requests without a browser-compatible user agent.
      signal, headers: {'User-Agent': 'Mozilla/5.0', 'Accept-Encoding': 'identity'},
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [selected]); else callback(null, selected.address, selected.family);
      },
    }, response => {
      void (async () => {
        if ([301, 302, 303, 307, 308].includes(response.statusCode || 0)) {
          response.destroy();
          if (!response.headers.location || redirects >= 5) throw new Error('Too many redirects or missing redirect URL');
          return download(new URL(response.headers.location, url), signal, redirects + 1);
        }
        if (response.statusCode !== 200) {response.destroy(); throw new Error(`Download failed: HTTP ${response.statusCode}`);}
        if (Number(response.headers['content-length']) > MAX_PDF_BYTES) {response.destroy(); throw new Error(`File exceeds ${MAX_PDF_BYTES} bytes`);}
        if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') {response.destroy(); throw new Error('Compressed HTTP responses are not supported');}
        return bounded(response);
      })().then(resolve, reject);
    });
    request.on('error', reject);
  });
}
export async function importSource(value: unknown, folders: string[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  const input = fileImportSchema.parse(value);
  if (input.url) {
    const url = new URL(input.url);
    const name = input.name || path.posix.basename(url.pathname) || 'download';
    return {name, bytes: await download(url, signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000))};
  }
  if (!path.isAbsolute(input.path!)) throw new Error('Local file paths must be absolute');
  const filename = await realpath(input.path!);
  const roots = await Promise.all(folders.map(folder => realpath(folder)));
  if (!roots.some(root => {const relative = path.relative(root, filename); return relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);}))
    throw new Error('File must be inside a folder authorized for this conversation');
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Choose a regular file');
    if (stat.size > MAX_PDF_BYTES) throw new Error(`File exceeds ${MAX_PDF_BYTES} bytes`);
    return {name: input.name || path.basename(filename), bytes: await bounded(file.createReadStream({autoClose: false, signal}))};
  } finally {await file.close();}
}
