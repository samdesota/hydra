// Markdown images point at board assets, keeping file bytes out of card content.
// The reference is ordinary Markdown: ![alt](hydra-asset:<id>#width=60).
const uuid = '[\\da-f]{8}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{12}';
const source = new RegExp(`^hydra-asset:(${uuid})(?:#width=(\\d{1,3}))?$`, 'i');
const references = new RegExp(`hydra-asset:(${uuid})`, 'gi');
export const MIN_IMAGE_WIDTH = 10;
export type MarkdownImage = {assetId: string; alt?: string; width?: number};
export type ImageResolver = (assetId: string) => Promise<string | undefined>;

export const clampImageWidth = (width: number) => Math.max(MIN_IMAGE_WIDTH, Math.min(100, Math.round(width)));
export function imageSource(assetId: string, width = 100) {
  const percent = clampImageWidth(width);
  return `hydra-asset:${assetId}${percent < 100 ? `#width=${percent}` : ''}`;
}
export function parseImageSource(src: string) {
  const match = source.exec(src);
  return match ? {assetId: match[1], width: clampImageWidth(Number(match[2] || 100))} : undefined;
}
// Over-matching a reference inside a code block only keeps a file a little longer.
export const markdownAssetIds = (content: string) => [...new Set(Array.from(content.matchAll(references), match => match[1]))];
export function markdownImage({assetId, alt = '', width}: MarkdownImage) {
  return `![${alt.replace(/\s+/g, ' ').trim().replace(/[\\[\]*_`]/g, '\\$&')}](${imageSource(assetId, width)})`;
}
export function addMarkdownImage(content: string, image: MarkdownImage, position: 'start' | 'end' = 'end') {
  const row = markdownImage(image);
  return (position === 'start' ? [row, content.trimStart()] : [content.trimEnd(), row]).filter(Boolean).join('\n\n');
}
