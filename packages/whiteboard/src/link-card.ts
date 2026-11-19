import {z} from 'zod';

// Web link cards show a page as a compact link (title, thumbnail, short
// description) instead of a live browser pane. Content is JSON so the card
// stays portable; the thumbnail is the card's image asset.
export const LINK_SIZE = {width: 320, height: 300};
export const BROWSER_SIZE = {width: 520, height: 480};
const webUrl = z.string().max(8192).refine(value => {
  try {return ['http:', 'https:'].includes(new URL(value).protocol);} catch {return false;}
}, 'Web links require an HTTP(S) URL');
export const linkContentSchema = z.object({
  url: webUrl, title: z.string().max(300).optional(), description: z.string().max(1000).optional(),
}).strict();
export type LinkContent = z.infer<typeof linkContentSchema>;

export function parseLink(content: string): LinkContent | undefined {
  try {return linkContentSchema.parse(JSON.parse(content));} catch {return undefined;}
}
export const validLink = (content: string) => !!parseLink(content);
export function linkContent(value: LinkContent) {
  const title = value.title?.trim().slice(0, 300), description = value.description?.trim().slice(0, 1000);
  return JSON.stringify(linkContentSchema.parse({url: value.url, ...title ? {title} : {}, ...description ? {description} : {}}));
}
/** Pasted text that is exactly one HTTP(S) URL. */
export function pastedUrl(text: string): string | undefined {
  const value = text.trim();
  if (!value || /\s/.test(value) || value.length > 8192) return undefined;
  try {const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && url.hostname ? url.href : undefined;}
  catch {return undefined;}
}
/** Accepts "example.com/page" as well as full URLs. */
export function typedUrl(text: string): string | undefined {
  const value = text.trim();
  return pastedUrl(value) || (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/.test(value) ? pastedUrl('https://' + value) : undefined);
}
export const linkHost = (url: string) => {try {return new URL(url).hostname.replace(/^www\./, '');} catch {return url;}};

// Host services for previews (Hydra supplies these through its agent worker).
// `page` reads the live pane when `cardId` names a browser card, otherwise the
// URL; `image` is base64 bytes. `describe` writes the brief AI description.
export type LinkPage = {url: string; title?: string; description?: string; text?: string; image?: {data: string; mimeType: string}};
export type LinkPreviewHost = {page(url: string, cardId?: string): Promise<LinkPage>; describe(page: LinkPage): Promise<string>};

/** Re-encode a remote image or screenshot as a small WebP thumbnail. */
export async function thumbnailFile(image: {data: string; mimeType: string}, maxWidth = 960): Promise<File> {
  const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], {type: image.mimeType}));
  try {
    const scale = Math.min(1, maxWidth / bitmap.width), width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, width, height);
    return new File([await canvas.convertToBlob({type: 'image/webp', quality: .85})], 'Link thumbnail.webp', {type: 'image/webp'});
  } finally {bitmap.close();}
}

type Placed = {id: string; kind: string; x: number; y: number; content: string};
// Conversions keep the card's identity (so its group), position and URL.
export function toLinkCard(card: Placed, page?: Pick<LinkPage, 'title' | 'description'>, assetId?: string) {
  const url = card.kind === 'browser' ? pastedUrl(card.content) : undefined;
  if (!url) throw new Error('Only web pages can become web links');
  return {id: card.id, kind: 'link' as const, x: card.x, y: card.y, ...LINK_SIZE, ...(assetId ? {assetId} : {}),
    content: linkContent({url, title: page?.title, description: page?.description})};
}
export function toBrowserCard(card: Placed) {
  const link = card.kind === 'link' ? parseLink(card.content) : undefined;
  if (!link) throw new Error('Not a web link card');
  return {id: card.id, kind: 'browser' as const, x: card.x, y: card.y, ...BROWSER_SIZE, content: link.url};
}
