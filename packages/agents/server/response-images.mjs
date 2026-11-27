import sharp from 'sharp';
import {constants} from 'node:fs';
import {open, realpath} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Local images an agent embeds in a response with Markdown (`![alt](/path)`).
// The agent page cannot read files, so they are read here, only from the
// conversation's folders, and returned as bytes for a data: URL. Web images
// (https:) load directly in the page as ordinary <img> requests.
// Bytes must sniff as a raster image (never SVG).
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const PASSTHROUGH_BYTES = 2 * 1024 * 1024, DISPLAY_EDGE = 2000;

export function sniffImage(bytes) {
  const ascii = (start, end) => bytes.subarray(start, end).toString('latin1');
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'image/gif';
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

function inside(roots, file) {
  return roots.some(root => {const relative = path.relative(root, file); return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);});
}

async function readLocal(file, roots) {
  if (!path.isAbsolute(file)) throw new Error('Image paths must be absolute.');
  const real = await realpath(file).catch(() => {throw new Error('Image not found.');});
  const allowed = (await Promise.all(roots.map(root => realpath(root).catch(() => undefined)))).filter(Boolean);
  if (!inside(allowed, real)) throw new Error('Image must be inside a folder available to this conversation.');
  const handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Image must be a regular file.');
    if (stat.size > MAX_IMAGE_BYTES) throw new Error(`Image exceeds ${MAX_IMAGE_BYTES} bytes.`);
    return await handle.readFile();
  } finally {await handle.close();}
}

// Re-encoding large images keeps bridge traffic bounded; small ones pass
// through so animation and exact bytes survive. Either way, sharp must decode it.
async function display(bytes) {
  const mimeType = sniffImage(bytes);
  if (!mimeType) throw new Error('Only PNG, JPEG, GIF and WebP images can be shown.');
  const options = {limitInputPixels: 64 * 1024 * 1024, animated: false};
  let metadata;
  try {metadata = await sharp(bytes, options).metadata();} catch {throw new Error('Could not read this image.');}
  if (!metadata.width || !metadata.height) throw new Error('Could not read this image.');
  if (bytes.length <= PASSTHROUGH_BYTES && metadata.width <= DISPLAY_EDGE && metadata.height <= DISPLAY_EDGE)
    return {mimeType, base64: bytes.toString('base64'), width: metadata.width, height: metadata.height};
  const {data, info} = await sharp(bytes, options).rotate().resize({width: DISPLAY_EDGE, height: DISPLAY_EDGE, fit: 'inside', withoutEnlargement: true})
    .webp({quality: 85}).toBuffer({resolveWithObject: true});
  return {mimeType: 'image/webp', base64: data.toString('base64'), width: info.width, height: info.height};
}

export async function responseImage(src, roots) {
  if (typeof src !== 'string' || !src || src.length > 8192) throw new Error('Invalid image source.');
  if (/^https?:/i.test(src)) throw new Error('Web images load in the page.');
  const file = /^file:/i.test(src) ? fileURLToPath(src) : src;
  if (!path.isAbsolute(file)) throw new Error('Use an absolute file path or an https URL for images.');
  return display(await readLocal(file, roots));
}
