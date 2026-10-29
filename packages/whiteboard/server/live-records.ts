import {type StorageDatabase, type CommitBatch} from '@438d/hydb';
import {contentTables} from '../src/schema.ts';
import {assembleBoard, recordKey, type ContentRecord, type BoardRow, type SyncCursor, type RecordSync} from '../src/records.ts';
import type {Board, Card, Asset} from '../src/model.ts';

const names = new Map<CommitBatch['changes'][number]['table'], keyof typeof contentTables>(Object.entries(contentTables).map(([name, table]) => [table, name as keyof typeof contentTables]));

// One snapshot followed by the durable commit stream avoids fetch/subscribe gaps.
// Apply a complete commit before waking readers so related rows never tear.
export async function openLiveRecords(storage: StorageDatabase) {
  const snapshot = await storage.snapshot(), records = new Map<string, ContentRecord>();
  let sequence = snapshot.sequence;
  try {
    for (const [table, value] of Object.entries(contentTables)) {
      for await (const batch of snapshot.scan({type: 'table', table: value})) {
        for (const row of batch) {
          const record = {table, row} as ContentRecord;
          records.set(recordKey(record), record);
        }
      }
    }
  } finally {await snapshot.close();}
  const epoch = crypto.randomUUID(), controller = new AbortController();
  const journal: {sequence: number; keys: string[]}[] = [];
  const boards = new Map<string, Board>();
  const dirty = new Set<string>();
  let failure: unknown;
  const waiters = new Set<() => void>();
  const notify = () => {for (const done of waiters) done(); waiters.clear();};
  function apply(change: CommitBatch['changes'][number]) {
    const table = names.get(change.table);
    if (!table) return undefined;
    const row = change.after || change.before;
    if (!row) return undefined;
    const record = {table, row} as ContentRecord, key = recordKey(record);
    if (change.after) records.set(key, record); else records.delete(key);
    dirty.add(record.row.whiteboardId);
    return key;
  }
  const watching = (async () => {
    try {
      for await (const commit of storage.changes({after: sequence, signal: controller.signal})) {
        const keys = commit.changes.map(apply).filter((key): key is string => Boolean(key));
        sequence = commit.sequence;
        journal.push({sequence, keys});
        if (journal.length > 256) journal.shift();
        notify();
      }
    } catch (error) {if (!controller.signal.aborted) failure = error;}
    finally {notify();}
  })();
  async function ready() {
    // Await a known durable head, not a timer or a best-effort subscription tick.
    const head = await storage.snapshot();
    const target = head.sequence; await head.close();
    while (sequence < target) {
      if (failure) throw failure;
      if (controller.signal.aborted) throw new Error('Whiteboard store is closed');
      await new Promise<void>(resolve => waiters.add(resolve));
    }
    if (failure) throw failure;
  }
  function readBoard(id: string) {
    const record = records.get(`boards/${id}/${id}`);
    if (!record || record.table !== 'boards') return undefined;
    if (!boards.has(id) || dirty.has(id)) {
      boards.set(id, assembleBoard(record.row, (table, childId) => {
        const child = records.get(`${table}/${id}/${childId}`);
        return child && child.table !== 'boards' ? child.row.data : undefined;
      }));
      dirty.delete(id);
    }
    return boards.get(id)!;
  }
  return {
    ready,
    summaries: (): BoardRow[] => [...records.values()].flatMap(record => record.table === 'boards' ? [record.row] : []),
    readBoard,
    readCard(boardId: string, cardId: string): Card | undefined {
      const record = records.get(`placements/${boardId}/${cardId}`);
      return record?.table === 'placements' ? record.row.data : undefined;
    },
    readAsset(boardId: string, assetId: string): Asset | undefined {
      const record = records.get(`assets/${boardId}/${assetId}`);
      return record?.table === 'assets' ? record.row.data : undefined;
    },
    sync(cursor?: SyncCursor): RecordSync {
      const reset = !cursor || cursor.epoch !== epoch || cursor.sequence > sequence || cursor.sequence < (journal[0]?.sequence ?? sequence) - 1;
      const keys = reset ? [...records.keys()] : [...new Set(journal.filter(entry => entry.sequence > cursor.sequence).flatMap(entry => entry.keys))];
      return {cursor: {epoch, sequence}, reset,
        changed: keys.flatMap(key => records.has(key) ? [records.get(key)!] : []),
        removed: reset ? [] : keys.filter(key => !records.has(key))};
    },
    async close() {controller.abort(); await watching;},
  };
}
