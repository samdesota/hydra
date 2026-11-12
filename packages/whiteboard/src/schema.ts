import {hydb, id, text, json} from '@438d/hydb';
import {hyapp, createClientCommandFactory, createCommandContract} from '@438d/hyapp';
import {z} from 'zod';
import {emojiSchema, assetSchema, groupSchema, boardSchema, cardAssetIds, cardSchema, cardPatchSchema, emptyBoard, type Board} from './model.ts';

// Membership arrays preserve the existing paint order and let a transaction resolve
// its children by primary key (HyDB transactions do not expose query/scan).
export const boards = hydb.table('whiteboards', {
  id: id().primaryKey(), whiteboardId: id().notNull(), title: text().notNull(), emoji: text(),
  cardIds: json<string[]>().notNull(), assetIds: json<string[]>().notNull(), groupIds: json<string[]>(),
});
export const placements = hydb.table('whiteboardPlacements', {
  whiteboardId: id().primaryKey().references(() => boards.id), id: id().primaryKey(), data: json<Board['cards'][number]>().notNull(),
});
export const assets = hydb.table('whiteboardAssets', {
  whiteboardId: id().primaryKey().references(() => boards.id), id: id().primaryKey(), data: json<Board['assets'][number]>().notNull(),
});
export const groups = hydb.table('whiteboardGroups', {
  whiteboardId: id().primaryKey().references(() => boards.id), id: id().primaryKey(), data: json<NonNullable<Board['groups']>[number]>().notNull(),
});
// Profile-level migration bookkeeping, never editable whiteboard content.
export const receipts = hydb.table('whiteboardImports', {id: text().primaryKey(), digest: text().notNull()});
export const contentTables = {boards, placements, assets, groups};
export const schema = hydb.schema({...contentTables, receipts});
export const boardQuery = hydb.query(boards).many();
export const principal = z.object({scope: z.literal('profile')});
export const writePolicies = [...Object.values(contentTables), receipts].map(table => hydb.writePolicy(principal).allowAll(table));
export const readPolicies = [...Object.values(contentTables), receipts].map(table => hydb.readPolicy(principal).allowAll(table));
export const changeSchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('create'), id: z.uuid()}),
  z.object({type: z.literal('setEmoji'), id: z.uuid(), emoji: emojiSchema}),
  z.object({type: z.literal('rename'), id: z.uuid(), title: z.string().trim().min(1).max(100)}),
  z.object({type: z.literal('putAsset'), id: z.uuid(), asset: assetSchema}),
  z.object({type: z.literal('removeAsset'), id: z.uuid(), assetId: z.uuid()}),
  z.object({type: z.literal('insertSelection'), id: z.uuid(), selection: boardSchema}),
  z.object({type: z.literal('putCard'), id: z.uuid(), card: cardSchema, asset: assetSchema.optional()}),
  z.object({type: z.literal('patchCard'), id: z.uuid(), cardId: z.uuid(), patch: cardPatchSchema}),
  z.object({type: z.literal('moveCards'), id: z.uuid(), cardIds: z.array(z.uuid()).min(1).max(1000), dx: z.number().finite(), dy: z.number().finite(), memberships: z.array(z.object({cardId: z.uuid(), groupId: z.uuid()})).max(1000).optional()}),
  z.object({type: z.literal('removeCards'), id: z.uuid(), cardIds: z.array(z.uuid()).min(1).max(1000)}),
  z.object({type: z.literal('putGroup'), id: z.uuid(), group: groupSchema}),
  z.object({type: z.literal('renameGroup'), id: z.uuid(), groupId: z.uuid(), title: z.string().trim().min(1).max(100)}),
  z.object({type: z.literal('removeFromGroup'), id: z.uuid(), cardId: z.uuid()}),
  z.object({type: z.literal('removeGroup'), id: z.uuid(), groupId: z.uuid()}),
  z.object({type: z.literal('removeCard'), id: z.uuid(), cardId: z.uuid()}),
]);
export type Change = z.infer<typeof changeSchema>;
export const snapshotSchema = z.object({version: z.literal(1), revision: z.number().int().nonnegative(), boards: z.array(boardSchema)})
  .refine(value => new Set(value.boards.map(board => board.id)).size === value.boards.length, 'Duplicate board ID');
export type Snapshot = z.infer<typeof snapshotSchema>;
export const clientCommands = hyapp.commandRegistry({change: createClientCommandFactory().define({contract: createCommandContract({input: changeSchema})})});

// Shared semantics for backend commands and the frontend's pending edit layers.
export function applyChange(current: Board | undefined, input: Change): Board {
  if (input.type === 'create') return current || emptyBoard(input.id);
  if (!current) throw new Error('Whiteboard not found');
  const board = structuredClone(current);
  if (input.type === 'setEmoji') board.emoji = input.emoji;
  if (input.type === 'rename') board.title = input.title;
  if (input.type === 'putAsset') board.assets = [...board.assets.filter(asset => asset.id !== input.asset.id), input.asset];
  if (input.type === 'removeAsset') {
    if (board.cards.some(card => cardAssetIds(card).includes(input.assetId))) throw new Error('File is still referenced by a card');
    board.assets = board.assets.filter(asset => asset.id !== input.assetId);
  }
  if (input.type === 'insertSelection') {
    board.cards.push(...input.selection.cards);
    board.assets.push(...input.selection.assets);
    if (input.selection.groups?.length) board.groups = [...board.groups || [], ...input.selection.groups];
  }
  if (input.type === 'putCard') {
    if (input.asset) board.assets = [...board.assets.filter(asset => asset.id !== input.asset!.id), input.asset];
    board.cards = [...board.cards.filter(card => card.id !== input.card.id), input.card];
  }
  if (input.type === 'patchCard') {
    const card = board.cards.find(card => card.id === input.cardId);
    if (!card) throw new Error('Card no longer exists');
    Object.assign(card, input.patch);
  }
  if (input.type === 'removeCard') board.cards = board.cards.filter(card => card.id !== input.cardId);
  if (input.type === 'moveCards') {
    for (const id of new Set(input.cardIds)) {
      const card = board.cards.find(card => card.id === id);
      if (!card) throw new Error('Card no longer exists');
      card.x += input.dx; card.y += input.dy;
    }
  }
  if (input.type === 'moveCards' && input.memberships) {
    for (const {cardId, groupId} of input.memberships) {
      if (!input.cardIds.includes(cardId)) throw new Error('Membership requires a moved card');
      const target = board.groups?.find(group => group.id === groupId);
      if (!target) throw new Error('Group no longer exists');
      for (const group of board.groups || []) group.cardIds = group.cardIds.filter(id => id !== cardId);
      target.cardIds.push(cardId);
    }
    board.groups = board.groups?.filter(group => group.cardIds.length);
  }
  if (input.type === 'removeFromGroup') board.groups = board.groups?.map(group => ({...group, cardIds: group.cardIds.filter(id => id !== input.cardId)})).filter(group => group.cardIds.length);
  if (input.type === 'removeCards') board.cards = board.cards.filter(card => !input.cardIds.includes(card.id));
  if (input.type === 'putGroup') {
    board.groups = [...(board.groups || []).filter(group => group.id !== input.group.id), input.group];
  }
  if (input.type === 'renameGroup') {
    const group = board.groups?.find(group => group.id === input.groupId);
    if (!group) throw new Error('Group no longer exists');
    group.title = input.title;
  }
  if (input.type === 'removeGroup') board.groups = board.groups?.filter(group => group.id !== input.groupId);
  if (input.type === 'removeCard' || input.type === 'removeCards') {
    board.groups = board.groups?.map(group => ({...group, cardIds: group.cardIds.filter(id => board.cards.some(card => card.id === id))}))
      .filter(group => group.cardIds.length);
  }
  board.assets = board.assets.filter(asset => 'sha256' in asset || board.cards.some(card => cardAssetIds(card).includes(asset.id)));
  return boardSchema.parse(board);
}
