import sharp from 'sharp';
import {createHash} from 'node:crypto';

// Viewing policy, not a claim about a provider's request-size limit. Originals
// remain in the asset store. PNG preserves alpha; photographs use JPEG.
const MAX_EDGE = 2000, MAX_BYTES = 512 * 1024, CACHE_BYTES = 16 * 1024 * 1024;
const cache = new Map();
let cachedBytes = 0;
export async function imagePreview(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl || '');
  if (!match) throw new Error('This file is not a supported image.');
  const input = Buffer.from(match[2], 'base64');
  if (input.length > 20 * 1024 * 1024) throw new Error('Image is too large to preview.');
  const key = createHash('sha256').update(input).digest('hex');
  if (cache.has(key)) {const value = cache.get(key); cache.delete(key); cache.set(key, value); return value;}
  const options = {limitInputPixels: 64 * 1024 * 1024, animated: false};
  try {
    const metadata = await sharp(input, options).metadata();
    if (!metadata.width || !metadata.height) throw new Error('Missing dimensions');
    let result, info;
    if (input.length <= MAX_BYTES && metadata.width <= MAX_EDGE && metadata.height <= MAX_EDGE && !metadata.orientation && (metadata.pages || 1) === 1) {
      result = input; info = {width: metadata.width, height: metadata.height, format: metadata.format};
    } else {
      for (const edge of [MAX_EDGE, 1568, 1024, 768, 512]) {
        for (const quality of [85, 65, 45]) {
          let pipeline = sharp(input, options).rotate().resize({width: edge, height: edge, fit: 'inside', withoutEnlargement: true});
          pipeline = metadata.hasAlpha ? pipeline.png({palette: true, quality, compressionLevel: 9}) : pipeline.jpeg({quality, mozjpeg: true});
          const encoded = await pipeline.toBuffer({resolveWithObject: true});
          result = encoded.data; info = encoded.info;
          if (result.length <= MAX_BYTES) break;
        }
        if (result.length <= MAX_BYTES) break;
      }
    }
    if (result.length > MAX_BYTES) throw new Error('Preview exceeds viewing budget');
    const mimeType = `image/${info.format === 'jpg' ? 'jpeg' : info.format}`;
    const value = {image: {type: 'image', mimeType, data: result.toString('base64')},
      description: `Viewing copy: ${info.width} × ${info.height}; original: ${metadata.width} × ${metadata.height}. Original asset is unchanged.`};
    const size = value.image.data.length;
    while (cachedBytes + size > CACHE_BYTES && cache.size) {
      const first = cache.keys().next().value; cachedBytes -= cache.get(first).image.data.length; cache.delete(first);
    }
    cache.set(key, value); cachedBytes += size;
    return value;
  } catch {throw new Error('Could not prepare this image for viewing. The original asset is unchanged. Try a smaller supported image.');}
}
