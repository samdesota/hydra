import {hydb, id, text, memoryStorage, storageMutation} from '@438d/hydb';
import {hyapp} from '@438d/hyapp';
import {z} from 'zod';
import {assetSchema, boardSchema, cardSchema, emptyBoard, parseBoard, type Board} from './model';

const boards = hydb.table('whiteboards', {id: id().primaryKey(), document: text().notNull()});
const schema = hydb.schema({boards});
const query = hydb.query(boards).many();
const principal = z.object({scope: z.literal('profile')});
const factory = hyapp.commandFactory({principal, defaultPolicy: [hydb.writePolicy(principal).allowAll(boards)]});
const changeSchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('create'), id: z.uuid()}),
  z.object({type: z.literal('rename'), id: z.uuid(), title: z.string().trim().min(1).max(100)}),
  z.object({type: z.literal('putCard'), id: z.uuid(), card: cardSchema, asset: assetSchema.optional()}),
  z.object({type: z.literal('patchCard'), id: z.uuid(), cardId: z.uuid(), patch: cardSchema.omit({id: true, kind: true, assetId: true}).partial()}),
  z.object({type: z.literal('removeCard'), id: z.uuid(), cardId: z.uuid()}),
]);
export type Change = z.infer<typeof changeSchema>;
const registry = hyapp.commandRegistry({change: factory.define({input: changeSchema, async server({transaction}, input) {
  const row = await transaction.get(boards, [input.id]);
  if (input.type === 'create') {
    if (!row) await transaction.insert(boards, {id: input.id, document: JSON.stringify(emptyBoard(input.id))});
    return;
  }
  if (!row) throw new Error('Whiteboard not found');
  const board = parseBoard(row.document);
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
  await transaction.update(boards, [board.id], {document: JSON.stringify(boardSchema.parse(board))});
}})});
export const snapshotSchema = z.object({version: z.literal(1), revision: z.number().int().nonnegative(), boards: z.array(boardSchema)});
export type Snapshot = z.infer<typeof snapshotSchema>;
export interface Persistence {
  read(): Promise<Snapshot | undefined>;
  write(snapshot: Snapshot): Promise<void>;
  lock<T>(operation: () => Promise<T>): Promise<T>;
  close?(): void;
}
async function materialize(snapshot: Snapshot) {
  const storage = await memoryStorage({schema});
  if (snapshot.boards.length) await storage.commit({expectedVersion: 0,
    mutations: snapshot.boards.map(board => storageMutation.insert(boards, {id: board.id, document: JSON.stringify(board)}))});
  const database = await hydb.database({schema, storage});
  const session = hyapp.gateway({database, principal, registry,
    readPolicies: [hydb.readPolicy(principal).allowAll(boards)]}).forPrincipal({scope: 'profile'});
  return {database, session};
}
// Match Hydra's HyDB/HyApp model: commands operate on the latest locked snapshot,
// and changes become visible only after the persistence adapter commits durably.
export async function openRepository(persistence: Persistence, notify = () => {}) {
  let current = snapshotSchema.parse(await persistence.read() || {version: 1, revision: 0, boards: []});
  const listeners = new Set<() => void>();
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>) => {
    const result = tail.then(operation); tail = result.catch(() => {}); return result;
  };
  const emit = () => { for (const listener of listeners) listener(); };
  return {
    title: (id: string) => current.boards.find(board => board.id === id)?.title,
    get: (id: string): Board | undefined => structuredClone(current.boards.find(board => board.id === id)),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    change: (input: Change) => serial(() => persistence.lock(async () => {
      const previous = snapshotSchema.parse(await persistence.read() || current);
      const view = await materialize(previous);
      try {
        await view.session.dispatch('change', input);
        const next: Snapshot = {version: 1, revision: previous.revision + 1,
          boards: (await view.database.fetch(query)).map(row => parseBoard(row.document))};
        await persistence.write(next);
        current = next; emit(); notify();
      } finally { await view.database.close(); }
    })),
    refresh: () => serial(async () => {
      const next = await persistence.read();
      if (next && next.revision > current.revision) { current = snapshotSchema.parse(next); emit(); }
    }),
    close: async () => { await tail; listeners.clear(); persistence.close?.(); },
  };
}
export type Repository = Awaited<ReturnType<typeof openRepository>>;
