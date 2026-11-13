import {cloneCards, pasteSelectionSchema} from '../src/clipboard.ts';
import {formatBytes, MAX_BOARD_BYTES, type StoredFile} from '../src/files.ts';
import type {Board} from '../src/model.ts';
import type {Change} from '../src/schema.ts';
import type {fileStore} from './file-store.ts';

export type ConversationCopy = {source: {boardId: string; cardId: string; sessionId: string}; destination: {boardId: string; cardId: string; sessionId: string}};
export type DuplicateConversations = (copies: ConversationCopy[], commit: () => Promise<unknown>) => Promise<unknown>;

export async function pasteSelection(input: unknown, context: {
  files: ReturnType<typeof fileStore>;
  readBoard(id: string): Promise<Board | undefined>;
  readFile(boardId: string, assetId: string): Promise<string>;
  duplicateConversations?: DuplicateConversations;
  commit(change: Change): Promise<unknown>;
}) {
  const {boardId, clipboard, position} = pasteSelectionSchema.parse(input);
  const destination = await context.readBoard(boardId);
  if (!destination) throw new Error('Whiteboard not found');
  const selection = cloneCards(clipboard, position);
  const written: StoredFile[] = [];
  let total = destination.assets.reduce((sum, asset) => sum + ('byteSize' in asset ? asset.byteSize : Math.ceil(asset.data.length * .75)), 0);
  try {
    for (let index = 0; index < selection.assets.length; index++) {
      const original = clipboard.board.assets[index];
      const data = original.data || await context.readFile(clipboard.board.id, original.id);
      const match = /^data:([^;]+);base64,([A-Za-z0-9+/]+=*)$/.exec(data);
      if (!match) throw new Error('Invalid clipboard file');
      const bytes = Buffer.from(match[2], 'base64');
      total += bytes.length;
      if (total > MAX_BOARD_BYTES) throw new Error(`Whiteboard file quota exceeded (${formatBytes(MAX_BOARD_BYTES)})`);
      const saved = await context.files.put(boardId, bytes, original.name);
      written.push(saved);
      if (saved.mimeType !== match[1] || 'sha256' in original && (saved.sha256 !== original.sha256 || saved.byteSize !== original.byteSize)) throw new Error('Clipboard file failed integrity check');
      selection.assets[index] = {...saved, id: selection.assets[index].id};
    }
    // One transaction publishes every card, group and asset, or none of them.
    const copies = clipboard.board.cards.flatMap((card, index) => card.kind === 'conversation' && card.sessionId ? [{
      source: {boardId: clipboard.board.id, cardId: card.id, sessionId: card.sessionId},
      destination: {boardId, cardId: selection.cards[index].id, sessionId: selection.cards[index].sessionId!},
    }] : []);
    const commit = () => context.commit({type: 'insertSelection', id: boardId, selection});
    if (copies.length) {
      if (!context.duplicateConversations) throw new Error('Conversation duplication is unavailable.');
      await context.duplicateConversations(copies, commit);
    } else await commit();
    return selection.cards.map(card => card.id);
  } catch (error) {
    const current = await context.readBoard(boardId);
    for (const asset of written) if (!current?.assets.some(value => 'sha256' in value && value.sha256 === asset.sha256)) await context.files.remove(boardId, asset.sha256);
    throw error;
  }
}
