import {z} from 'zod';
import {boardSchema, cardAssetIds, type Board} from './model.ts';
import {markdownAssetIds} from './markdown-image.ts';

export const boardClipboardType = 'application/x-hydra-whiteboard+json';
export const boardClipboardSchema = z.object({
  format: z.literal('hydra-whiteboard-selection'), version: z.literal(1), board: boardSchema,
}).refine(value => value.board.cards.length > 0, 'Clipboard selection is empty')
  .refine(({board}) => board.cards.every(card => cardAssetIds(card).every(id => board.assets.some(asset => asset.id === id))), 'Clipboard asset is missing');
export type BoardClipboard = z.infer<typeof boardClipboardSchema>;
export const pasteSelectionSchema = z.object({boardId: z.uuid(), clipboard: boardClipboardSchema,
  position: z.object({x: z.number().finite(), y: z.number().finite()})});

export function copyCards(board: Board, ids: string[]): BoardClipboard {
  const cards = board.cards.filter(card => ids.includes(card.id));
  const assets = new Set(cards.flatMap(cardAssetIds));
  return boardClipboardSchema.parse({format: 'hydra-whiteboard-selection', version: 1, board: {
    ...board, cards, assets: board.assets.filter(asset => assets.has(asset.id)),
    groups: board.groups?.filter(group => group.cardIds.every(id => ids.includes(id))),
  }});
}
export function readBoardClipboard(data: DataTransfer): BoardClipboard | undefined {
  const text = data.getData(boardClipboardType) || data.getData('text/plain');
  if (!text.includes('hydra-whiteboard-selection')) return;
  try {return boardClipboardSchema.parse(JSON.parse(text));} catch {return;}
}

// Remap identities once for the entire selection, retaining shared assets and layout.
export function cloneCards(value: BoardClipboard, position: {x: number; y: number}) {
  const board = structuredClone(boardClipboardSchema.parse(value).board);
  const ids = new Map([...board.cards, ...board.assets, ...(board.groups || [])].map(item => [item.id, crypto.randomUUID()]));
  const dx = position.x - Math.min(...board.cards.map(card => card.x));
  const dy = position.y - Math.min(...board.cards.map(card => card.y));
  board.cards = board.cards.map(({sessionId, ...card}) => ({...card, id: ids.get(card.id)!, x: card.x + dx, y: card.y + dy,
    ...(card.kind === 'conversation' ? {sessionId: crypto.randomUUID()} : {}),
    ...(card.assetId ? {assetId: ids.get(card.assetId)!} : {}),
    ...(card.files ? {files: card.files.map(file => ({...file, assetId: ids.get(file.assetId)!}))} : {}),
    content: card.kind === 'markdown' ? markdownAssetIds(card.content).reduce((text, id) => text.replaceAll(id, ids.get(id)!), card.content) : card.content,
  }));
  board.assets = board.assets.map(asset => ({...asset, id: ids.get(asset.id)!}));
  board.groups = board.groups?.map(group => ({...group, id: ids.get(group.id)!, cardIds: group.cardIds.map(id => ids.get(id)!)}));
  return board;
}
