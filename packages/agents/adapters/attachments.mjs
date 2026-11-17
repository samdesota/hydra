import {readFile} from 'node:fs/promises';
import {imagePreview} from '../server/image-preview.mjs';

export const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
// Bounded viewing copies of attached images for providers that take inline image data.
// Originals stay on disk and their paths are in the prompt.
export async function imageBlocks(attachments) {
  const images = [];
  for (const file of attachments.filter(file => imageTypes.includes(file.mimeType))) {
    try {images.push((await imagePreview(`data:${file.mimeType};base64,${(await readFile(file.path)).toString('base64')}`)).image);} catch {}
  }
  return images;
}
