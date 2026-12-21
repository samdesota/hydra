import type {BoardClipboard} from './clipboard';
import {hydb, memoryStorage} from '@438d/hydb';
import {hyapp, type GatewayClientTransport, type GatewayCommandRequest} from '@438d/hyapp';
import {applyChange, contentTables, schema, principal, writePolicies, clientCommands, snapshotSchema, type Change, type Snapshot} from './schema';
import {type Asset, type Board} from './model';
import {boardRpc, type BoardTransport} from './bridge';
import {STAGE_PIECE_BYTES, type FileUrl, type NativeFiles} from './files';
import {assembleBoard, boardRecords, recordKey, saveBoard, type ContentRecord, type RecordSync, type SyncCursor} from './records';
export {snapshotSchema, type Snapshot, type Change} from './schema';
export interface LegacyPersistence {
  read(): Promise<Snapshot | undefined>;
  lock<T>(operation: () => Promise<T>): Promise<T>;
  close?(): void;
}
const emptySnapshot = (): Snapshot => ({version: 1, revision: 0, boards: []});

// One long-lived frontend HyDB replica. Confirmed rows are overlaid with pending
// commands, then reconciled after acknowledgement or rolled back on failure.
// Sync requests run outside the local lock, so an edit's optimistic layer never
// waits for a backend round-trip. While a board has commands in flight, its
// pending layer applies to the board as confirmed when the first was sent: a
// sync may already include a sent command, and applying it twice would be
// wrong for relative edits such as moves.
export async function openRepository(transport: BoardTransport, legacy: LegacyPersistence, pollMs = 500, native?: NativeFiles) {
  const rpc = boardRpc(transport);
  const database = await hydb.database({schema, storage: await memoryStorage({schema})});
  const confirmed = new Map<string, ContentRecord>(), confirmedBoards = new Map<string, Board>(), pending = new Map<string, Change>();
  // Board ID → confirmed board when its earliest in-flight command was sent.
  const bases = new Map<string, Board | undefined>();
  const listeners = new Set<() => void>();
  let current = new Map<string, Board>();
  let cursor: SyncCursor | undefined;
  const dirty = new Set<string>();
  let failure = '', initialized = false, closed = false;
  let localTail = Promise.resolve(), commandTail = Promise.resolve(), syncTail = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = localTail.then(operation); localTail = result.then(() => {}, () => {}); return result;
  };
  const notify = () => {for (const listener of listeners) listener();};
  const setError = (error: unknown) => {failure = error instanceof Error ? error.message : String(error); notify();};
  async function publish() {
    const affected = new Set([...dirty, ...[...pending.values()].map(input => input.id)]);
    const projected = new Map(current);
    for (const id of affected) {
      const board = bases.has(id) ? bases.get(id) : confirmedBoards.get(id);
      if (board) projected.set(id, board); else projected.delete(id);
    }
    for (const input of pending.values()) {
      // The backend rejects edits invalidated by a concurrent deletion.
      try {projected.set(input.id, applyChange(projected.get(input.id), input));} catch {}
    }
    const changed = [...affected].filter(id => JSON.stringify(current.get(id)) !== JSON.stringify(projected.get(id)));
    if (changed.length) {
      await database.transact({principalSchema: principal, principal: {scope: 'profile'}, defaultPolicy: writePolicies}, async transaction => {
        for (const id of changed) {
          const before = current.get(id), after = projected.get(id);
          if (after) await saveBoard(transaction, before, after);
          else if (before) for (const record of boardRecords(before).reverse()) {
            await transaction.delete(contentTables[record.table], record.table === 'boards' ? [id] : [id, record.row.id]);
          }
        }
      });
      current = projected;
      notify();
    }
    dirty.clear();
  }
  async function sync() {return applySync(await rpc<RecordSync>({type: 'sync', input: cursor}));}
  // Fetches outside the local lock, then applies in request order inside it.
  // `then` runs in the same locked step, after the result is applied.
  function syncInOrder(then?: () => void) {
    const run = syncTail.then(async () => {
      const result = await rpc<RecordSync>({type: 'sync', input: cursor});
      return serial(async () => {
        if (closed) return;
        const changed = applySync(result);
        then?.();
        if (changed || then) await publish();
      });
    });
    syncTail = run.then(() => {}, () => {});
    return run;
  }
  // Removes a settled command; its board leaves the frozen base once none remain.
  function settle(invocationId: string, boardId: string) {
    pending.delete(invocationId); dirty.add(boardId);
    if (![...pending.values()].some(input => input.id === boardId)) bases.delete(boardId);
  }
  function applySync(result: RecordSync) {
    const updates = new Map(result.changed.map(record => [recordKey(record), record]));
    const removed = new Set(result.removed);
    const getRecord = (key: string) => removed.has(key) ? undefined : updates.get(key) || (result.reset ? undefined : confirmed.get(key));
    const affected = new Set<string>(result.reset ? confirmedBoards.keys() : []);
    for (const row of result.changed) {
      affected.add(row.row.whiteboardId);
    }
    for (const key of result.removed) {
      const old = confirmed.get(key);
      if (old) affected.add(old.row.whiteboardId);
    }
    // Validate complete committed boards before advancing the cursor. A malformed
    // or incomplete response can be retried without poisoning the local replica.
    const assembled = new Map<string, Board>();
    for (const id of affected) {
      const record = getRecord(`boards/${id}/${id}`);
      if (record?.table === 'boards') assembled.set(id, assembleBoard(record.row, (table, childId) => {
        const child = getRecord(`${table}/${id}/${childId}`);
        return child && child.table !== 'boards' ? child.row.data : undefined;
      }));
    }
    if (result.reset) confirmed.clear();
    for (const [key, row] of updates) confirmed.set(key, row);
    for (const key of removed) confirmed.delete(key);
    for (const id of affected) {
      if (assembled.has(id)) confirmedBoards.set(id, assembled.get(id)!); else confirmedBoards.delete(id);
      dirty.add(id);
    }
    cursor = result.cursor;
    if (failure) {failure = ''; notify();}
    return affected.size > 0;
  }
  async function initialize() {
    await legacy.lock(async () => {
      const snapshot = snapshotSchema.parse(await legacy.read() || emptySnapshot());
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(snapshot)));
      const expected = [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
      const receipt = await rpc<{digest: string} | null>({type: 'migration', input: null});
      if (receipt && receipt.digest !== expected) throw new Error('Legacy whiteboards changed after migration. The original data is preserved; export it from the older app before continuing.');
      const result = receipt ? {...receipt, count: snapshot.boards.length} : await rpc<{digest: string; count: number}>({type: 'import', input: snapshot});
      if (result.digest !== expected || result.count !== snapshot.boards.length) throw new Error('Whiteboard migration verification failed. Original data has been preserved.');
    });
    await sync(); await publish(); initialized = true;
  }
  async function refresh() {
    try {
      if (!initialized) await serial(async () => {if (!closed && !initialized) await initialize();});
      else if (!closed) await syncInOrder();
    } catch (error) {setError(error); throw error;}
  }
  const gatewayTransport: GatewayClientTransport = {
    fetch: query => database.fetch(query),
    subscribe: (query, listener) => database.subscribe(query, listener),
    async dispatch(request: GatewayCommandRequest) {
      if (closed) throw new Error('Whiteboard repository is closed.');
      if (!initialized) await refresh();
      const input = request.input as Change;
      await serial(async () => {
        applyChange(current.get(input.id), input); // Validate before publishing an optimistic layer.
        if (!bases.has(input.id)) bases.set(input.id, confirmedBoards.get(input.id));
        pending.set(request.invocationId, input); await publish();
      });
      const execute = async () => {
        let response: {result: unknown};
        try {response = await rpc<{result: unknown}>({type: 'dispatch', input: request});}
        catch (error) {
          await serial(async () => {settle(request.invocationId, input.id); await publish(); setError(error);});
          throw error;
        }
        // The acknowledgement and the sync that includes it publish together.
        try {await syncInOrder(() => settle(request.invocationId, input.id));}
        catch (error) {await serial(async () => {settle(request.invocationId, input.id); await publish(); setError(error);});}
        return response;
      };
      const result = commandTail.then(execute);
      commandTail = result.then(() => {}, () => {});
      return result;
    },
  };
  const client = hyapp.gatewayClient({registry: clientCommands, transport: gatewayTransport});
  async function poll() {
    try {await refresh();} catch {}
    if (!closed) timer = setTimeout(poll, pollMs);
  }
  await refresh().catch(() => {});
  if (pollMs > 0) timer = setTimeout(poll, pollMs);
  return {
    client,
    readFile: (boardId: string, assetId: string) => rpc<string>({type: 'file', input: {boardId, assetId}}),
    async readFileRange(boardId: string, assetId: string, offset: number, length: number) {
      return decodeBase64(await rpc<string>({type: 'fileRange', input: {boardId, assetId, offset, length}}));
    },
    native: !!native,
    // Stored files only: the browser reads them from disk by content address.
    // Every call issues a separate URL, so releasing one never affects another reader.
    async fileUrl(boardId: string, assetId: string): Promise<FileUrl | undefined> {
      const asset = current.get(boardId)?.assets.find(value => value.id === assetId);
      if (!native || !asset || !('sha256' in asset)) return undefined;
      const url = await native.url(boardId, asset.sha256, asset.byteSize);
      let released = false;
      return {url, release() {if (!released) {released = true; native.releaseUrl?.(url);}}};
    },
    // Streams raw bytes to the browser's staging area, then imports the staged file.
    async uploadBlob(boardId: string, name: string, file: Blob) {
      if (!native) throw new Error('Native file uploads are unavailable');
      const uploadId = crypto.randomUUID();
      for (let offset = 0; offset < file.size; offset += STAGE_PIECE_BYTES)
        await native.stage(uploadId, offset, await file.slice(offset, offset + STAGE_PIECE_BYTES).arrayBuffer());
      const asset = await rpc<Asset>({type: 'uploadStaged', input: {boardId, name, uploadId, byteSize: file.size}});
      await refresh(); return asset;
    },
    async uploadFile(boardId: string, name: string, data: string) {
      const asset = await rpc<Asset>({type: 'uploadFile', input: {boardId, name, data}});
      await refresh(); return asset;
    },
    async pasteSelection(boardId: string, clipboard: BoardClipboard, position: {x: number; y: number}) {
      const ids = await rpc<string[]>({type: 'pasteSelection', input: {boardId, clipboard, position}});
      await refresh(); return ids;
    },
    async importBoard(board: Board) {
      const id = await rpc<string>({type: 'importBoard', input: board}); await refresh(); return id;
    },
    error: () => failure,
    title: (id: string) => current.get(id)?.title,
    summary(id: string) {
      const board = current.get(id);
      return board && {id, title: board.title, emoji: board.emoji};
    },
    appCards: () => [...current.values()].flatMap(board => board.cards.filter(card => card.kind === 'app').map(card => ({id: card.id, url: card.content}))),
    // Cards that own an embedded native tab: web pages and conversations (chrome://hydra-agent).
    browserCardIds: () => [...current.values()].flatMap(board => board.cards.filter(card => card.kind === 'browser' || (card.kind === 'conversation' && card.sessionId)).map(card => card.id)),
    get: (id: string): Board | undefined => structuredClone(current.get(id)),
    snapshot: () => structuredClone([...current.values()]),
    subscribe(listener: () => void) {listeners.add(listener); return () => {listeners.delete(listener);};},
    change: (input: Change) => client.dispatch('change', input),
    refresh,
    async flush() {await commandTail; await syncTail; await localTail; if (failure) throw new Error(failure);},
    async close() {closed = true; clearTimeout(timer); await commandTail; await syncTail; await localTail; listeners.clear(); legacy.close?.(); await database.close();},
  };
}
export type Repository = Awaited<ReturnType<typeof openRepository>>;
function decodeBase64(value: string) {
  const fromBase64 = (Uint8Array as unknown as {fromBase64?: (value: string) => Uint8Array}).fromBase64;
  if (fromBase64) return fromBase64(value);
  const binary = atob(value), bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
