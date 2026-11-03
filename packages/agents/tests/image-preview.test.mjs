import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {randomBytes, createHash} from 'node:crypto';
import {imagePreview} from '../server/image-preview.mjs';
const url = (bytes, mime = 'png') => `data:image/${mime};base64,${bytes.toString('base64')}`;
test('large photographs are bounded, aspect ratio is retained, originals unchanged and previews cached', async () => {
  const input = await sharp(randomBytes(2400 * 1600 * 3), {raw: {width: 2400, height: 1600, channels: 3}}).png().toBuffer();
  const originalHash = createHash('sha256').update(input).digest('hex');
  const preview = await imagePreview(url(input)), bytes = Buffer.from(preview.image.data, 'base64');
  const info = await sharp(bytes).metadata();
  assert.equal(preview.image.mimeType, 'image/jpeg');
  assert(bytes.length <= 512 * 1024); assert(info.width <= 2000); assert(info.height <= 2000);
  assert(Math.abs(info.width / info.height - 1.5) < 0.01);
  assert.equal(createHash('sha256').update(input).digest('hex'), originalHash);
  assert.equal(await imagePreview(url(input)), preview);
  assert.match(preview.description, /original: 2400 × 1600/);
});
test('transparent images retain alpha and small safe images are not recompressed', async () => {
  const input = await sharp({create: {width: 2500, height: 1000, channels: 4, background: {r: 20, g: 40, b: 80, alpha: 0.3}}}).png().toBuffer();
  const preview = await imagePreview(url(input));
  assert.equal(preview.image.mimeType, 'image/png');
  assert((await sharp(Buffer.from(preview.image.data, 'base64')).metadata()).hasAlpha);
  const small = await sharp(input).resize(100, 40).png().toBuffer();
  assert.equal((await imagePreview(url(small))).image.data, small.toString('base64'));
});
test('malformed or oversized input fails without returning unbounded original bytes', async () => {
  await assert.rejects(imagePreview('data:image/png;base64,aGVsbG8='), /Could not prepare/);
  await assert.rejects(imagePreview('data:text/plain;base64,aGVsbG8='), /supported image/);
  await assert.rejects(imagePreview(url(Buffer.alloc(21 * 1024 * 1024))), /too large/);
});
