import sharp from 'sharp';
import {appIconInput, type AppIcon} from '../src/appearance.ts';

export async function normalizeAppIcon(input: unknown): Promise<AppIcon | undefined> {
  const icon = appIconInput.parse(input);
  if (!icon) return undefined;
  if (icon.type === 'emoji') return icon;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(icon.data)) throw new Error('Invalid image encoding');
  const bytes = Buffer.from(icon.data, 'base64');
  if (bytes.length > 2 * 1024 * 1024) throw new Error('App images must be 2 MiB or smaller');
  const image = sharp(bytes, {limitInputPixels: 16000000, animated: false});
  const meta = await image.metadata();
  if (!['png', 'jpeg', 'webp', 'gif'].includes(meta.format || '') && !(meta.format === 'heif' && meta.compression === 'av1')) throw new Error('Choose a PNG, JPEG, WebP, GIF or AVIF image');
  const png = await image.rotate().resize(128, 128, {fit: 'inside', withoutEnlargement: true}).png().toBuffer();
  return {type: 'image', src: 'data:image/png;base64,' + png.toString('base64')};
}
