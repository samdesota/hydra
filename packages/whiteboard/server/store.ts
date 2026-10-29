import path from 'node:path';
import {fileStore} from './file-store.ts';
import {importSource} from './file-import.ts';
import {MAX_BOARD_BYTES, storedFileSchema} from '../src/files.ts';
import {hydb} from '@438d/hydb';
import {openNodeStorage} from '@438d/hydb/node';
import {hyapp} from '@438d/hyapp';
import {z} from 'zod';
import {boards, receipts, schema, boardQuery, principal, writePolicies, readPolicies, changeSchema, applyChange, snapshotSchema} from '../src/schema.ts';
import {agentMutationSchema, cardSchema, boardSchema, parseBoard} from '../src/model.ts';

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
  restore: factory.define({input: boardSchema, async server({transaction}, board) {
    if (!await transaction.get(receipts, [source])) throw new Error('Whiteboard migration has not completed.');
    if (await transaction.get(boards, [board.id])) throw new Error('Board already exists');
    await transaction.insert(boards, {id: board.id, document: JSON.stringify(board)});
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
      if (mutation.type === 'putFile') {
        resultId = mutation.input.id;
        const total = board.assets.reduce((sum, asset) => sum + ('byteSize' in asset ? asset.byteSize : Math.ceil(asset.data.length * .75)), 0);
        if (total + mutation.input.byteSize > MAX_BOARD_BYTES) throw new Error('Whiteboard file quota exceeded (100 MiB)');
        change = {type: 'putAsset' as const, id: boardId, asset: mutation.input};
      } else if (mutation.type === 'removeFile') {
        resultId = mutation.input.id;
        change = {type: 'removeAsset' as const, id: boardId, assetId: resultId};
      } else if (mutation.type === 'create') {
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
        else if (mutation.input.asset || mutation.input.assetId) {
          if (card.kind !== 'image') throw new Error('Only image cards accept assets.');
          const asset = mutation.input.asset ? {...mutation.input.asset, id: crypto.randomUUID()} : undefined;
          change = {type: 'putCard' as const, id: boardId, card: {...card, ...mutation.input.patch, assetId: asset?.id || mutation.input.assetId}, asset};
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
  const files = fileStore(path.join(directory, 'files'));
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
  await files.prune(new Map([...current.values()].map(row => [row.id, new Set(parseBoard(row.document).assets.flatMap(asset => 'sha256' in asset ? [asset.sha256] : []))])));
  const unsubscribe = session.subscribe(boardQuery, rows => {updating = update(rows);});
  async function readBoard(id: string) {
    const row = await database.fetch(hydb.query(boards).where(row => row.id.eq(z.uuid().parse(id))).one());
    return row ? parseBoard(row.document) : undefined;
  }
  async function readFile(boardId: string, assetId: string) {
    const asset = (await readBoard(boardId))?.assets.find(asset => asset.id === assetId);
    if (!asset) throw new Error('File not found on this whiteboard');
    return asset.data || files.read(boardId, storedFileSchema.parse(asset));
  }
  async function mutateCard(binding: {boardId: string; cardId: string}, sessionId: string, mutation: unknown) {
    const result = await session.dispatch('agentChange', {boardId: binding.boardId, cardId: binding.cardId, sessionId, mutation: agentMutationSchema.parse(mutation)});
    await update(await session.fetch(boardQuery));
    return result;
  }
  // Serialize file lifecycle operations so deletion cannot race with a new import
  // of the same hash. Imported-but-unattached files remain explicitly removable.
  let fileTail = Promise.resolve(), activeImports = 0;
  function serializeFile<T>(operation: () => Promise<T>): Promise<T> {
    const result = fileTail.then(operation); fileTail = result.then(() => {}, () => {}); return result;
  }
  return {
    database, session, readFile,
    async importFile(binding: {boardId: string; cardId: string}, sessionId: string, input: unknown, folders: string[], signal?: AbortSignal) {
      if (activeImports >= 4) throw new Error('Too many file imports; retry when an import finishes');
      activeImports++;
      try {
        const {bytes, name} = await importSource(input, folders, signal);
        return await serializeFile(async () => {
          const asset = await files.put(binding.boardId, bytes, name);
          try {signal?.throwIfAborted(); await mutateCard(binding, sessionId, {type: 'putFile', input: asset});}
          catch (error) {
            if (!(await readBoard(binding.boardId))?.assets.some(value => 'sha256' in value && value.sha256 === asset.sha256)) await files.remove(binding.boardId, asset.sha256);
            throw error;
          }
          return asset;
        });
      } finally {activeImports--;}
    },
    async removeFile(binding: {boardId: string; cardId: string}, sessionId: string, assetId: string) {
      return serializeFile(async () => {
        const asset = (await readBoard(binding.boardId))?.assets.find(value => value.id === assetId);
        if (!asset) throw new Error('File not found on this whiteboard');
        await mutateCard(binding, sessionId, {type: 'removeFile', input: {id: assetId}});
        if ('sha256' in asset && !(await readBoard(binding.boardId))?.assets.some(value => 'sha256' in value && value.sha256 === asset.sha256)) await files.remove(binding.boardId, asset.sha256);
      });
    },
    readBoard, mutateCard,
    async request(value: unknown) {
      const input = z.object({type: z.enum(['sync', 'dispatch', 'import', 'migration', 'file', 'uploadFile', 'importBoard']), input: z.unknown()}).parse(value);
      if (input.type === 'file') {
        const {boardId, assetId} = z.object({boardId: z.uuid(), assetId: z.uuid()}).parse(input.input);
        return readFile(boardId, assetId);
      }
      if (input.type === 'uploadFile') return serializeFile(async () => {
        const value = z.object({boardId: z.uuid(), name: z.string().min(1).max(300), data: z.string().max(28_000_000)}).parse(input.input);
        const board = await readBoard(value.boardId);
        if (!board) throw new Error('Whiteboard not found');
        const bytes = Buffer.from(value.data, 'base64');
        if (board.assets.reduce((sum, asset) => sum + ('byteSize' in asset ? asset.byteSize : Math.ceil(asset.data.length * .75)), bytes.length) > MAX_BOARD_BYTES) throw new Error('Whiteboard file quota exceeded (100 MiB)');
        const asset = await files.put(board.id, bytes, value.name);
        try {await session.dispatch('change', {type: 'putAsset', id: board.id, asset});}
        catch (error) {
          if (!(await readBoard(board.id))?.assets.some(value => 'sha256' in value && value.sha256 === asset.sha256)) await files.remove(board.id, asset.sha256);
          throw error;
        }
        await update(await session.fetch(boardQuery)); return asset;
      });
      if (input.type === 'importBoard') return serializeFile(async () => {
        const board = boardSchema.parse(input.input); board.id = crypto.randomUUID();
        board.cards = board.cards.map(({sessionId: _sessionId, ...card}) => card);
        try {
          let total = 0;
          for (let index = 0; index < board.assets.length; index++) {
            const asset = board.assets[index];
            if (!asset.data) throw new Error('Portable boards must include all file bytes');
            const match = /^data:([^;]+);base64,([A-Za-z0-9+/]+=*)$/.exec(asset.data);
            if (!match) throw new Error('Invalid portable file');
            const bytes = Buffer.from(match[2], 'base64'); total += bytes.length;
            if (total > MAX_BOARD_BYTES) throw new Error('Whiteboard file quota exceeded (100 MiB)');
            const saved = await files.put(board.id, bytes, asset.name);
            if (match[1] !== saved.mimeType || 'sha256' in asset && (asset.sha256 !== saved.sha256 || asset.byteSize !== saved.byteSize)) throw new Error('Portable file failed integrity check');
            board.assets[index] = {...saved, id: asset.id};
          }
          await session.dispatch('restore', board); await update(await session.fetch(boardQuery)); return board.id;
        } catch (error) {if (!await readBoard(board.id)) await files.discardBoard(board.id); throw error;}
      });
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
      if ('asset' in request.input && request.input.asset && 'sha256' in request.input.asset) {
        const requestedAsset = request.input.asset;
        const saved = (await readBoard(request.input.id))?.assets.find(asset => asset.id === requestedAsset.id);
        if (!saved || JSON.stringify(saved) !== JSON.stringify(request.input.asset)) throw new Error('Import files before referencing them');
      }
      // Caller IDs preserve board identity; patches change only the supplied fields.
      await session.dispatch('change', request.input);
      await update(await session.fetch(boardQuery));
      return {result: undefined};
    },
    async close() {await fileTail; unsubscribe(); await database.close();},
  };
}
