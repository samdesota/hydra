import {hydb, memoryStorage} from '@438d/hydb';
import {hyapp, type GatewayClientTransport, type GatewayCommandRequest} from '@438d/hyapp';
import {applyChange, boards, boardQuery, schema, principal, writePolicies, clientCommands, snapshotSchema, type Change, type Snapshot} from './schema';
import {parseBoard, type Asset, type Board} from './model';
import {boardRpc, type BoardTransport} from './bridge';
export {snapshotSchema, type Snapshot, type Change} from './schema';
export interface LegacyPersistence {
  read(): Promise<Snapshot | undefined>;
  lock<T>(operation: () => Promise<T>): Promise<T>;
  close?(): void;
}
type Row = {id: string; document: string; hash: string};
type Sync = {changed: Row[]; removed: string[]};
const emptySnapshot = (): Snapshot => ({version: 1, revision: 0, boards: []});

// One long-lived frontend HyDB replica. Confirmed rows are overlaid with pending
// commands, then reconciled after acknowledgement or rolled back on failure.
export async function openRepository(transport: BoardTransport, legacy: LegacyPersistence, pollMs = 500) {
  const rpc = boardRpc(transport);
  const database = await hydb.database({schema, storage: await memoryStorage({schema})});
  const confirmed = new Map<string, Row>(), pending = new Map<string, Change>();
  const listeners = new Set<() => void>();
  let current = new Map<string, Board>(), rendered = new Map<string, string>();
  let failure = '', initialized = false, closed = false;
  let localTail = Promise.resolve(), commandTail = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = localTail.then(operation); localTail = result.then(() => {}, () => {}); return result;
  };
  const notify = () => {for (const listener of listeners) listener();};
  const setError = (error: unknown) => {failure = error instanceof Error ? error.message : String(error); notify();};
  async function publish() {
    const projected = new Map([...confirmed].map(([id, row]) => [id, parseBoard(row.document)]));
    for (const input of pending.values()) {
      // A concurrent deletion can invalidate a pending edit. The server will
      // reject it; it must not prevent other boards from synchronizing.
      try {projected.set(input.id, applyChange(projected.get(input.id), input));} catch {}
    }
    const next = new Map([...projected].map(([id, board]) => [id, JSON.stringify(board)]));
    const changed = [...next].filter(([id, document]) => rendered.get(id) !== document);
    const removed = [...rendered.keys()].filter(id => !next.has(id));
    if (changed.length || removed.length) {
      await database.transact({principalSchema: principal, principal: {scope: 'profile'}, defaultPolicy: writePolicies}, async transaction => {
        for (const id of removed) await transaction.delete(boards, [id]);
        for (const [id, document] of changed) {
          if (rendered.has(id)) await transaction.update(boards, [id], {document});
          else await transaction.insert(boards, {id, document});
        }
      });
      rendered = next;
      current = new Map((await database.fetch(boardQuery)).map(row => [row.id, parseBoard(row.document)]));
      notify();
    }
  }
  async function sync() {
    const result = await rpc<Sync>({type: 'sync', input: Object.fromEntries([...confirmed].map(([id, row]) => [id, row.hash]))});
    for (const row of result.changed) {
      const board = parseBoard(row.document);
      if (board.id !== row.id) throw new Error('Invalid whiteboard synchronization response.');
      confirmed.set(row.id, row);
    }
    for (const id of result.removed) confirmed.delete(id);
    if (failure) {failure = ''; notify();}
    return result.changed.length > 0 || result.removed.length > 0;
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
    return serial(async () => {
      if (closed) return;
      try {if (!initialized) await initialize(); else if (await sync()) await publish();}
      catch (error) {setError(error); throw error;}
    });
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
        pending.set(request.invocationId, input); await publish();
      });
      const execute = async () => {
        try {
          const response = await rpc<{result: unknown}>({type: 'dispatch', input: request});
          await serial(async () => {
            await sync(); pending.delete(request.invocationId); await publish();
          });
          return response;
        } catch (error) {
          await serial(async () => {pending.delete(request.invocationId); await publish(); setError(error);});
          throw error;
        }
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
    async uploadFile(boardId: string, name: string, data: string) {
      const asset = await rpc<Asset>({type: 'uploadFile', input: {boardId, name, data}});
      await refresh(); return asset;
    },
    async importBoard(board: Board) {
      const id = await rpc<string>({type: 'importBoard', input: board}); await refresh(); return id;
    },
    error: () => failure,
    title: (id: string) => current.get(id)?.title,
    get: (id: string): Board | undefined => structuredClone(current.get(id)),
    snapshot: () => structuredClone([...current.values()]),
    subscribe(listener: () => void) {listeners.add(listener); return () => {listeners.delete(listener);};},
    change: (input: Change) => client.dispatch('change', input),
    refresh,
    async flush() {await localTail; await commandTail; if (failure) throw new Error(failure);},
    async close() {closed = true; clearTimeout(timer); await commandTail; await localTail; listeners.clear(); legacy.close?.(); await database.close();},
  };
}
export type Repository = Awaited<ReturnType<typeof openRepository>>;
