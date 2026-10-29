import type {InferRow, Transaction} from '@438d/hydb';
import {boards, placements, assets, groups, contentTables} from './schema.ts';
import {boardSchema, type Board} from './model.ts';

export type BoardRow = InferRow<typeof boards>;
export type ContentRecord = {
  [K in keyof typeof contentTables]: {table: K; row: InferRow<(typeof contentTables)[K]>}
}[keyof typeof contentTables];
// Optional model fields must be absent rather than undefined in persisted JSON.
export const jsonData = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export type SyncCursor = {epoch: string; sequence: number};
export type RecordSync = {cursor: SyncCursor; reset: boolean; changed: ContentRecord[]; removed: string[]};
export const recordKey = (record: ContentRecord) => `${record.table}/${record.row.whiteboardId}/${record.row.id}`;
export const metadata = (board: Board): BoardRow => ({
  id: board.id, whiteboardId: board.id, title: board.title, emoji: board.emoji ?? null,
  cardIds: board.cards.map(card => card.id), assetIds: board.assets.map(asset => asset.id),
  groupIds: board.groups?.map(group => group.id) ?? null,
});
export function boardRecords(board: Board): ContentRecord[] {
  return [{table: 'boards', row: metadata(board)},
    ...board.cards.map(data => ({table: 'placements' as const, row: {whiteboardId: board.id, id: data.id, data: jsonData(data)}})),
    ...board.assets.map(data => ({table: 'assets' as const, row: {whiteboardId: board.id, id: data.id, data: jsonData(data)}})),
    ...(board.groups || []).map(data => ({table: 'groups' as const, row: {whiteboardId: board.id, id: data.id, data: jsonData(data)}}))];
}
export function assembleBoard(row: BoardRow, get: (table: 'placements' | 'assets' | 'groups', id: string) => unknown): Board {
  return boardSchema.parse({version: 1, id: row.id, title: row.title, ...(row.emoji === null ? {} : {emoji: row.emoji}),
    cards: row.cardIds.map(id => get('placements', id)), assets: row.assetIds.map(id => get('assets', id)),
    ...(row.groupIds === null ? {} : {groups: row.groupIds.map(id => get('groups', id))})});
}
export async function loadBoard(transaction: Transaction, id: string) {
  const row = await transaction.get(boards, [id]);
  if (!row) return undefined;
  const values = new Map<string, unknown>();
  for (const [table, ids] of [['placements', row.cardIds], ['assets', row.assetIds], ['groups', row.groupIds || []]] as const) {
    for (const childId of ids) values.set(`${table}/${childId}`, (await transaction.get(contentTables[table], [id, childId]))?.data);
  }
  return assembleBoard(row, (table, childId) => values.get(`${table}/${childId}`));
}
// Diff rows inside the same transaction: a content/geometry edit writes one
// placement, while related membership and asset changes remain atomic.
export async function saveBoard(transaction: Transaction, before: Board | undefined, after: Board) {
  const previous = new Map((before ? boardRecords(before) : []).map(record => [recordKey(record), record]));
  const next = boardRecords(after);
  for (const record of next) {
    const key = recordKey(record), old = previous.get(key);
    previous.delete(key);
    if (old && JSON.stringify(old.row) === JSON.stringify(record.row)) continue;
    // Dispatch the union explicitly to retain the table's typed JSON payload.
    if (record.table === 'boards') {
      const {id: _id, ...patch} = record.row;
      if (old) await transaction.update(boards, [record.row.id], patch);
      else await transaction.insert(boards, record.row);
    } else if (record.table === 'placements') {
      if (old) await transaction.update(placements, [after.id, record.row.id], {data: record.row.data});
      else await transaction.insert(placements, record.row);
    } else if (record.table === 'assets') {
      if (old) await transaction.update(assets, [after.id, record.row.id], {data: record.row.data});
      else await transaction.insert(assets, record.row);
    } else {
      if (old) await transaction.update(groups, [after.id, record.row.id], {data: record.row.data});
      else await transaction.insert(groups, record.row);
    }
  }
  for (const record of previous.values()) await transaction.delete(contentTables[record.table],
    record.table === 'boards' ? [record.row.id] : [after.id, record.row.id]);
}
