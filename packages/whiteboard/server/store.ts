import {hydb} from '@438d/hydb';
import {openNodeStorage} from '@438d/hydb/node';
import {hyapp} from '@438d/hyapp';
import {z} from 'zod';
import {boards, receipts, schema, boardQuery, principal, writePolicies, readPolicies, changeSchema, applyChange, snapshotSchema} from '../src/schema.ts';
import {agentMutationSchema, cardSchema, parseBoard} from '../src/model.ts';

async function digest(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
const source = 'indexeddb-v1';
const factory = hyapp.commandFactory({principal, defaultPolicy: writePolicies});
const registry = hyapp.commandRegistry({
  change: factory.define({input: changeSchema, async server({transaction}, input) {
    if (!await transaction.get(receipts, [source])) throw new Error('Whiteboard migration has not completed.');
    const row = await transaction.get(boards, [input.id]);
    const document = JSON.stringify(applyChange(row ? parseBoard(row.document) : undefined, input));
    if (row) await transaction.update(boards, [input.id], {document});
    else await transaction.insert(boards, {id: input.id, document});
  }}),
  agentChange: factory.define({
    output: z.object({id: z.uuid(), deleted: z.boolean().optional(), card: cardSchema.optional()}),
    input: z.object({boardId: z.uuid(), cardId: z.uuid(), sessionId: z.uuid(), mutation: agentMutationSchema}).strict(),
    async server({transaction}, {boardId, cardId, sessionId, mutation}) {
      if (!await transaction.get(receipts, [source])) throw new Error('Whiteboard migration has not completed.');
      const row = await transaction.get(boards, [boardId]);
      const board = row ? parseBoard(row.document) : undefined;
      const self = board?.cards.find(card => card.id === cardId);
      if (!board || self?.kind !== 'conversation' || self.sessionId !== sessionId)
        throw new Error('This conversation is no longer attached to its whiteboard.');
      let change;
      let resultId: string;
      if (mutation.type === 'create') {
        const {asset, ...fields} = mutation.input;
        resultId = crypto.randomUUID();
        const savedAsset = asset ? {...asset, id: crypto.randomUUID()} : undefined;
        change = {type: 'putCard' as const, id: boardId,
          card: {...fields, id: resultId, ...(savedAsset ? {assetId: savedAsset.id} : {})}, asset: savedAsset};
      } else {
        resultId = mutation.input.id;
        const card = board.cards.find(card => card.id === resultId);
        if (!card) throw new Error('Card not found on this whiteboard.');
        if (card.kind === 'conversation') throw new Error('Conversation cards cannot be edited by whiteboard tools.');
        if (mutation.type === 'delete') change = {type: 'removeCard' as const, id: boardId, cardId: resultId};
        else if (mutation.input.asset) {
          if (card.kind !== 'image') throw new Error('Only image cards accept assets.');
          const asset = {...mutation.input.asset, id: crypto.randomUUID()};
          change = {type: 'putCard' as const, id: boardId, card: {...card, ...mutation.input.patch, assetId: asset.id}, asset};
        } else change = {type: 'patchCard' as const, id: boardId, cardId: resultId, patch: mutation.input.patch};
      }
      const next = applyChange(board, change);
      await transaction.update(boards, [boardId], {document: JSON.stringify(next)});
      return {id: resultId, ...(mutation.type === 'delete' ? {deleted: true} : {card: next.cards.find(card => card.id === resultId)})};
    },
  }),
  importLegacy: factory.define({input: snapshotSchema, output: z.object({digest: z.string(), count: z.number()}), async server({transaction}, snapshot) {
    const fingerprint = await digest(JSON.stringify(snapshot));
    const previous = await transaction.get(receipts, [source]);
    if (previous) {
      if (previous.digest !== fingerprint) throw new Error('Legacy whiteboards changed after migration. The original data is preserved; export it from the older app before continuing.');
      return {digest: fingerprint, count: snapshot.boards.length};
    }
    for (const board of snapshot.boards) {
      const document = JSON.stringify(board), existing = await transaction.get(boards, [board.id]);
      if (existing && existing.document !== document) throw new Error('A backend whiteboard conflicts with the legacy copy. Neither copy was overwritten.');
      if (!existing) await transaction.insert(boards, {id: board.id, document});
      // Read back the imported values in the same transaction as the receipt.
      if ((await transaction.get(boards, [board.id]))?.document !== document) throw new Error('Whiteboard import verification failed.');
    }
    await transaction.insert(receipts, {id: source, digest: fingerprint});
    return {digest: fingerprint, count: snapshot.boards.length};
  }}),
});
const syncInput = z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/));

export async function openBoardStore(directory: string) {
  const database = await hydb.database({schema, storage: await openNodeStorage({schema, directory})});
  const session = hyapp.gateway({database, principal, registry, readPolicies}).forPrincipal({scope: 'profile'});
  type Row = {id: string; document: string; hash: string};
  let current = new Map<string, Row>(), generation = 0;
  const update = async (rows: {id: string; document: string}[]) => {
    const token = ++generation;
    const next = await Promise.all(rows.map(async row => current.get(row.id)?.document === row.document ? current.get(row.id)! : {...row, hash: await digest(row.document)}));
    if (token === generation) current = new Map(next.map(row => [row.id, row]));
  };
  let updating = update(await session.fetch(boardQuery)); await updating;
  const unsubscribe = session.subscribe(boardQuery, rows => {updating = update(rows);});
  return {
    database, session,
    async readBoard(id: string) {
      const row = await database.fetch(hydb.query(boards).where(row => row.id.eq(z.uuid().parse(id))).one());
      return row ? parseBoard(row.document) : undefined;
    },
    async mutateCard(binding: {boardId: string; cardId: string}, sessionId: string, mutation: unknown) {
      const result = await session.dispatch('agentChange', {boardId: binding.boardId, cardId: binding.cardId, sessionId, mutation: agentMutationSchema.parse(mutation)});
      await update(await session.fetch(boardQuery));
      return result;
    },
    async request(value: unknown) {
      const input = z.object({type: z.enum(['sync', 'dispatch', 'import', 'migration']), input: z.unknown()}).parse(value);
      if (input.type === 'migration') {
        const receipt = await database.fetch(hydb.query(receipts).where(row => row.id.eq(source)).one());
        return receipt ? {digest: receipt.digest} : null;
      }
      if (input.type === 'sync') {
        const known = syncInput.parse(input.input);
        await updating;
        return {changed: [...current.values()].filter(row => known[row.id] !== row.hash), removed: Object.keys(known).filter(id => !current.has(id))};
      }
      if (input.type === 'import') {
        const snapshot = snapshotSchema.parse(input.input);
        const result = await session.dispatch('importLegacy', snapshot);
        await update(await session.fetch(boardQuery));
        return result;
      }
      const request = z.object({invocationId: z.uuid(), command: z.literal('change'), input: changeSchema}).parse(input.input);
      // Caller IDs preserve board identity; patches change only the supplied fields.
      await session.dispatch('change', request.input);
      await update(await session.fetch(boardQuery));
      return {result: undefined};
    },
    async close() {unsubscribe(); await database.close();},
  };
}
