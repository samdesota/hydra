import {validateIntegrationCard} from '../../integrations/src/bundled.ts';
import {z} from 'zod';
import {appIdFromUrl} from '../../app-kit/src/tabs.ts';
import {validMindmap} from './mindmap.ts';
import {fileManifest, storedFileSchema} from './files.ts';
import {MIN_IMAGE_WIDTH, markdownAssetIds} from './markdown-image.ts';
import {PDF_MIME, validPdfPosition} from './pdf-position.ts';
import {validLink} from './link-card.ts';

const emojiSegmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
export function isBoardEmoji(value: string) {
  return value === '' || (value.length <= 64 && [...emojiSegmenter.segment(value)].length === 1 &&
    /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(value));
}
export const emojiSchema = z.string().refine(isBoardEmoji, 'Choose a single emoji');

const cardFields = z.object({
  id: z.uuid(), kind: z.enum(['markdown', 'image', 'pdf', 'code', 'conversation', 'browser', 'mindmap', 'integration', 'app', 'link']),
  x: z.number().finite(), y: z.number().finite(),
  width: z.number().nonnegative().max(2400), height: z.number().nonnegative().max(2400),
  sessionId: z.uuid().optional(),
  content: z.string().max(200_000), assetId: z.uuid().optional(), files: fileManifest.optional(),
  // Markdown notes fit their content (up to their saved width) until the user resizes them.
  autoSize: z.boolean().optional(),
});
export const cardPatchSchema = cardFields.omit({id: true, kind: true, assetId: true, sessionId: true}).partial();
export const cardSchema = cardFields.refine(card => card.kind === 'markdown' || (card.width >= 220 && card.height >= 160),
  'Image, PDF, code, conversation, browser, link and mindmap cards must be at least 220 × 160').refine(card => {
  if (card.kind !== 'browser') return true;
  try {return ['http:', 'https:', 'about:', 'chrome:', 'chrome-extension:'].includes(new URL(card.content).protocol);}
  catch {return false;}
}, 'Browser cards require a supported URL').refine(card => card.kind !== 'link' || validLink(card.content), 'Link card content must be JSON {url, title?, description?} with an HTTP(S) URL').refine(card => card.kind !== 'pdf' || validPdfPosition(card.content), 'PDF card content must be a {page, offset} reading position').refine(card => card.kind !== 'mindmap' || validMindmap(card.content), 'Mindmap content must be a valid JSON tree').refine(card => {
  if (card.kind !== 'integration') return true;
  try {validateIntegrationCard(card.content); return true;} catch {return false;}
}, 'Invalid integration card data').refine(card => card.kind !== 'app' || !!appIdFromUrl(card.content), 'App cards require an installed app identity');
export function resizeCard(kind: Card['kind'], width: number, height: number) {
  return {width: Math.max(kind === 'markdown' ? 0 : 220, Math.min(2400, width)),
    height: Math.max(kind === 'markdown' ? 0 : 160, Math.min(2400, height))};
}
// A new note starts one line tall: line height plus padding and borders.
export const NOTE_LINE_HEIGHT = 42;
// Auto-size notes never shrink narrower than this; their saved width is the maximum.
export const AUTO_MIN_WIDTH = 100;
// Portable assets, never profile-specific file paths or temporary blob URLs.
export const inlineAssetSchema = z.object({id: z.uuid(), name: z.string().max(300),
  data: z.string().max(7_000_000).regex(/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/)});
export const assetSchema = z.union([storedFileSchema, inlineAssetSchema]);
// Shared agent inputs: conversation/session lifecycle is intentionally separate.
export const agentCreateCardSchema = cardFields.omit({id: true, sessionId: true}).extend({
  kind: z.enum(['markdown', 'code', 'image', 'pdf', 'browser', 'mindmap', 'integration', 'app', 'link']), asset: inlineAssetSchema.optional(),
}).strict().refine(value => value.kind === 'image' ? Boolean(value.asset || value.assetId) && !(value.asset && value.assetId)
  : value.kind === 'pdf' ? Boolean(value.assetId) && !value.asset : value.kind === 'link' ? !(value.asset && value.assetId) : !value.asset && !value.assetId,
'Image cards require exactly one asset or assetId; PDF cards require an imported PDF assetId; link cards accept an optional thumbnail asset or assetId; other cards accept neither');
// Every non-conversation card must be exposed to agents. Check both directions so
// adding a saved card kind or narrowing the tool schema cannot silently drift.
type AssertNoUncoveredKinds<T extends never> = T;
export type AgentCardSchemaCoverage = AssertNoUncoveredKinds<
  Exclude<Exclude<Card['kind'], 'conversation'>, z.infer<typeof agentCreateCardSchema>['kind']> |
  Exclude<z.infer<typeof agentCreateCardSchema>['kind'], Exclude<Card['kind'], 'conversation'>>
>;
export const agentUpdateCardSchema = z.object({
  id: z.uuid(), patch: cardPatchSchema.strict(), assetId: z.uuid().optional(),
  asset: inlineAssetSchema.optional(),
}).strict().refine(value => Object.keys(value.patch).length > 0 || value.asset || value.assetId, 'Patch must not be empty')
  .refine(value => !(value.asset && value.assetId), 'Supply asset or assetId');
export const agentDeleteCardSchema = z.object({id: z.uuid()}).strict();
export const agentMarkdownImageSchema = z.object({
  cardId: z.uuid(), assetId: z.uuid(), alt: z.string().max(300).optional(),
  widthPercent: z.number().int().min(MIN_IMAGE_WIDTH).max(100).optional(), position: z.enum(['start', 'end']).default('end'),
}).strict();
export const agentMutationSchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('create'), input: agentCreateCardSchema}),
  z.object({type: z.literal('update'), input: agentUpdateCardSchema}),
  z.object({type: z.literal('delete'), input: agentDeleteCardSchema}),
  z.object({type: z.literal('addMarkdownImage'), input: agentMarkdownImageSchema}),
  z.object({type: z.literal('putFile'), input: storedFileSchema}),
  z.object({type: z.literal('removeFile'), input: z.object({id: z.uuid()})}),
]);
export const groupSchema = z.object({id: z.uuid(), title: z.string().trim().min(1).max(100),
  cardIds: z.array(z.uuid()).min(1).max(1000)});
export type Group = z.infer<typeof groupSchema>;
export const boardSchema = z.object({version: z.literal(1), id: z.uuid(), title: z.string().trim().min(1).max(100),
  // Optional to preserve legacy migration fingerprints.
  emoji: emojiSchema.optional(),
  groups: z.array(groupSchema).max(1000).optional(),
  cards: z.array(cardSchema).max(1000), assets: z.array(assetSchema).max(1000),
}).superRefine((board, context) => {
  if (new Set(board.cards.map(card => card.id)).size !== board.cards.length ||
      new Set(board.assets.map(asset => asset.id)).size !== board.assets.length)
    context.addIssue({code: 'custom', message: 'Duplicate card or asset ID'});
  const members = new Set<string>(), groupIds = new Set<string>();
  for (const group of board.groups || []) {
    if (groupIds.has(group.id)) context.addIssue({code: 'custom', message: 'Duplicate group ID'});
    groupIds.add(group.id);
    for (const id of group.cardIds) {
      if (members.has(id) || !board.cards.some(card => card.id === id))
        context.addIssue({code: 'custom', message: 'Invalid or duplicate group member'});
      members.add(id);
    }
  }
  for (const card of board.cards) {
    if (card.kind === 'image' && !board.assets.some(asset => asset.id === card.assetId && (!('mimeType' in asset) || asset.mimeType.startsWith('image/'))))
      context.addIssue({code: 'custom', message: 'Image asset is missing or is not an image'});
    if (card.kind === 'pdf' && !board.assets.some(asset => asset.id === card.assetId && 'mimeType' in asset && asset.mimeType === PDF_MIME))
      context.addIssue({code: 'custom', message: 'PDF asset is missing or is not a PDF'});
    if (card.kind === 'link' && card.assetId && !board.assets.some(asset => asset.id === card.assetId && (!('mimeType' in asset) || asset.mimeType.startsWith('image/'))))
      context.addIssue({code: 'custom', message: 'Link thumbnail is missing or is not an image'});
    if (card.kind !== 'image' && card.kind !== 'pdf' && card.kind !== 'link' && card.assetId) context.addIssue({code: 'custom', message: 'Only image, PDF and link cards accept assetId'});
    if (card.files && card.kind !== 'code') context.addIssue({code: 'custom', message: 'Only code cards accept files'});
    for (const file of card.files || []) if (!board.assets.some(asset => asset.id === file.assetId))
      context.addIssue({code: 'custom', message: 'Attached file is missing'});
  }
});
export type Card = z.infer<typeof cardSchema>;
// Every asset a card displays or attaches; files in this list must stay on the board.
export const cardAssetIds = (card: Card) => [...card.assetId ? [card.assetId] : [], ...(card.files || []).map(file => file.assetId),
  ...card.kind === 'markdown' ? markdownAssetIds(card.content) : []];
export type Asset = z.infer<typeof assetSchema>;
export type Board = z.infer<typeof boardSchema>;
export const emptyBoard = (id: string = crypto.randomUUID()): Board => ({version: 1, id, title: 'Untitled whiteboard', cards: [], assets: []});
export const boardUrl = (id: string) => `hydra-whiteboard://${z.uuid().parse(id)}`;
export function boardIdFromUrl(url: string): string | undefined {
  const match = /^hydra-whiteboard:\/\/([\da-f-]+)$/i.exec(url);
  return match && z.uuid().safeParse(match[1]).success ? match[1] : undefined;
}
export function serializeBoard(board: Board) { if (board.assets.some(asset => !asset.data)) throw new Error('Resolve file bytes before exporting'); return JSON.stringify(boardSchema.parse({...board, cards: board.cards.map(({sessionId, ...card}) => card)}), null, 2); }
export function parseBoard(json: string) { return boardSchema.parse(JSON.parse(json)); }
export const sampleCode = '<!doctype html>\n<style>body{font:16px system-ui;padding:24px;background:#f5f3ff}button{padding:12px 20px;border:0;border-radius:12px;background:#6d4aff;color:white;cursor:pointer}</style>\n<h2>A little interaction</h2>\n<button id="count">Clicked 0 times</button>\n<script>let n=0; document.querySelector("button").onclick=e=>e.target.textContent=`Clicked ${++n} times`;</script>';
// Standalone web renderer: a sandboxed data document with a restrictive CSP.
// Hosts with stricter CSP (including Hydra) must supply an isolated preview URL.
export function previewUrl(code: string) {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(`<meta http-equiv="Content-Security-Policy" content="${policy}"><meta charset="utf-8">${code}`);
}
