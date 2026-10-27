import {hydb, id, text} from '@438d/hydb';
import {hyapp, createClientCommandFactory, createCommandContract} from '@438d/hyapp';
import {z} from 'zod';
import {assetSchema, boardSchema, cardSchema, emptyBoard, type Board} from './model.ts';

export const boards = hydb.table('whiteboards', {id: id().primaryKey(), document: text().notNull()});
export const receipts = hydb.table('whiteboardImports', {id: text().primaryKey(), digest: text().notNull()});
export const schema = hydb.schema({boards, receipts});
export const boardQuery = hydb.query(boards).many();
export const principal = z.object({scope: z.literal('profile')});
export const writePolicies = [boards, receipts].map(table => hydb.writePolicy(principal).allowAll(table));
export const readPolicies = [boards, receipts].map(table => hydb.readPolicy(principal).allowAll(table));
export const changeSchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('create'), id: z.uuid()}),
  z.object({type: z.literal('rename'), id: z.uuid(), title: z.string().trim().min(1).max(100)}),
  z.object({type: z.literal('putCard'), id: z.uuid(), card: cardSchema, asset: assetSchema.optional()}),
  z.object({type: z.literal('patchCard'), id: z.uuid(), cardId: z.uuid(), patch: cardSchema.omit({id: true, kind: true, assetId: true, sessionId: true}).partial()}),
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
  if (input.type === 'rename') board.title = input.title;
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
  board.assets = board.assets.filter(asset => board.cards.some(card => card.assetId === asset.id));
  return boardSchema.parse(board);
}
