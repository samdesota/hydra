import {pasteSelection, type DuplicateConversations} from './clipboard.ts';
import path from 'node:path';
import {readdir, rm, stat} from 'node:fs/promises';
import {fileStore} from './file-store.ts';
import {importSource} from './file-import.ts';
import {formatBytes, MAX_BOARD_BYTES, fileRangeSchema, storedFileSchema, type StoredFile} from '../src/files.ts';
import {hydb} from '@438d/hydb';
import {openMigratedStorage} from '../../app-kit/server/storage.ts';
import {hyapp} from '@438d/hyapp';
import {z} from 'zod';
import {loadBoard, saveBoard} from '../src/records.ts';
import {migrations} from './migrations.ts';
import {openLiveRecords} from './live-records.ts';
import {changeBoard} from './change.ts';
import {boards, placements, receipts, schema, principal, writePolicies, readPolicies, changeSchema, applyChange, snapshotSchema} from '../src/schema.ts';
import {agentMutationSchema, cardSchema, boardSchema} from '../src/model.ts';
import {addMarkdownImage} from '../src/markdown-image.ts';
import {pdfPositionContent} from '../src/pdf-position.ts';

async function digest(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
const source = 'indexeddb-v1';
const factory = hyapp.commandFactory({principal, defaultPolicy: writePolicies});
const registry = hyapp.commandRegistry({
  change: factory.define({input: changeSchema, async server({transaction}, input) {
    if (!await transaction.get(receipts, [source])) throw new Error('Whiteboard migration has not completed.');
    await changeBoard(transaction, input);
  }}),
  restore: factory.define({input: boardSchema, async server({transaction}, board) {
    if (!await transaction.get(receipts, [source])) throw new Error('Whiteboard migration has not completed.');
    if (await transaction.get(boards, [board.id])) throw new Error('Board already exists');
    await saveBoard(transaction, undefined, board);
  }}),
  agentChange: factory.define({
    output: z.object({id: z.uuid(), deleted: z.boolean().optional(), card: cardSchema.optional()}),
    input: z.object({boardId: z.uuid(), cardId: z.uuid(), sessionId: z.uuid(), mutation: agentMutationSchema}).strict(),
    async server({transaction}, {boardId, cardId, sessionId, mutation}) {
      if (!await transaction.get(receipts, [source])) throw new Error('Whiteboard migration has not completed.');
      const self = (await transaction.get(placements, [boardId, cardId]))?.data;
      if (self?.kind !== 'conversation' || self.sessionId !== sessionId)
        throw new Error('This conversation is no longer attached to its whiteboard.');
      if (mutation.type === 'update' && !mutation.input.asset && !mutation.input.assetId && mutation.input.patch.files === undefined) {
        const card = (await transaction.get(placements, [boardId, mutation.input.id]))?.data;
        if (!card) throw new Error('Card not found on this whiteboard.');
        if (card.kind === 'conversation') throw new Error('Conversation cards cannot be edited by whiteboard tools.');
        const saved = await changeBoard(transaction, {type: 'patchCard', id: boardId, cardId: card.id, patch: mutation.input.patch});
        return {id: card.id, card: saved};
      }
      const board = await loadBoard(transaction, boardId);
      if (!board) throw new Error('Whiteboard not found');
      let change;
      let resultId: string;
      if (mutation.type === 'putFile') {
        resultId = mutation.input.id;
        const total = board.assets.reduce((sum, asset) => sum + ('byteSize' in asset ? asset.byteSize : Math.ceil(asset.data.length * .75)), 0);
        if (total + mutation.input.byteSize > MAX_BOARD_BYTES) throw new Error(`Whiteboard file quota exceeded (${formatBytes(MAX_BOARD_BYTES)})`);
        change = {type: 'putAsset' as const, id: boardId, asset: mutation.input};
      } else if (mutation.type === 'removeFile') {
        resultId = mutation.input.id;
        change = {type: 'removeAsset' as const, id: boardId, assetId: resultId};
      } else if (mutation.type === 'addMarkdownImage') {
        const {cardId: target, assetId, alt, widthPercent, position} = mutation.input;
        const card = board.cards.find(card => card.id === target), asset = board.assets.find(asset => asset.id === assetId);
        if (card?.kind !== 'markdown') throw new Error('Markdown card not found on this whiteboard.');
        if (!asset || ('mimeType' in asset && !asset.mimeType.startsWith('image/'))) throw new Error('Image file not found on this whiteboard.');
        resultId = target;
        change = {type: 'patchCard' as const, id: boardId, cardId: target,
          patch: {content: addMarkdownImage(card.content, {assetId, alt: alt ?? asset.name.replace(/\.[^.]+$/, ''), width: widthPercent}, position)}};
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
          if (card.kind !== 'image' && card.kind !== 'pdf' && card.kind !== 'link') throw new Error('Only image, PDF and link cards accept assets.');
          if (card.kind === 'pdf' && mutation.input.asset) throw new Error('PDF cards require an imported PDF assetId.');
          const asset = mutation.input.asset ? {...mutation.input.asset, id: crypto.randomUUID()} : undefined;
          const assetId = asset?.id || mutation.input.assetId;
          // A different document starts at its first page unless the caller supplies a position.
          const reset = card.kind === 'pdf' && assetId !== card.assetId && mutation.input.patch.content === undefined ? {content: pdfPositionContent({page: 1, offset: 0})} : {};
          change = {type: 'putCard' as const, id: boardId, card: {...card, ...reset, ...mutation.input.patch, assetId}, asset};
        } else change = {type: 'patchCard' as const, id: boardId, cardId: resultId, patch: mutation.input.patch};
      }
      const next = applyChange(board, change);
      await saveBoard(transaction, board, next);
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
      const document = JSON.stringify(board), existing = await loadBoard(transaction, board.id);
      if (existing && JSON.stringify(existing) !== document) throw new Error('A backend whiteboard conflicts with the legacy copy. Neither copy was overwritten.');
      if (!existing) await saveBoard(transaction, undefined, board);
      if (JSON.stringify(await loadBoard(transaction, board.id)) !== document) throw new Error('Whiteboard import verification failed.');
    }
    await transaction.insert(receipts, {id: source, digest: fingerprint});
    return {digest: fingerprint, count: snapshot.boards.length};
  }}),
});
const syncInput = z.object({epoch: z.uuid(), sequence: z.number().int().nonnegative()}).optional();

export async function openBoardStore(directory: string, duplicateConversations?: DuplicateConversations) {
  const files = fileStore(path.join(directory, 'files')), staging = path.join(directory, 'staging');
  // Staged uploads are consumed immediately; anything older was abandoned.
  for (const entry of await readdir(staging).catch(() => [] as string[]))
    if (Date.now() - (await stat(path.join(staging, entry)).catch(() => undefined))?.mtimeMs! > 86_400_000) await rm(path.join(staging, entry), {force: true});
  // LMDB with a bounded history window. A legacy file database here is
  // migrated on first open and its hydb.data is kept for rollback.
  const storage = await openMigratedStorage({name: 'whiteboards', schema, directory, migrations, gcIntervalMs: 10 * 60_000,
    onGarbageCollection: ({error}) => {if (error) console.error('[whiteboard] Storage garbage collection failed:', error);},
    onLegacyMigration: report => console.log(`[whiteboard] Migrated ${report.import.commits} commits to LMDB`)});
  const database = await hydb.database({schema, storage});
  const session = hyapp.gateway({database, principal, registry, readPolicies}).forPrincipal({scope: 'profile'});
  const live = await openLiveRecords(storage);
  await files.prune(new Map(live.summaries().map(row => [row.id,
    new Set(live.readBoard(row.id)!.assets.flatMap(asset => 'sha256' in asset ? [asset.sha256] : []))])));
  async function readBoard(id: string) {
    await live.ready();
    return structuredClone(live.readBoard(z.uuid().parse(id)));
  }
  async function readCard(boardId: string, cardId: string) {
    await live.ready();
    return structuredClone(live.readCard(z.uuid().parse(boardId), z.uuid().parse(cardId)));
  }
  async function readFile(boardId: string, assetId: string) {
    await live.ready();
    const asset = live.readAsset(z.uuid().parse(boardId), z.uuid().parse(assetId));
    if (!asset) throw new Error('File not found on this whiteboard');
    return asset.data || files.read(boardId, storedFileSchema.parse(asset));
  }
  // Stored (non-inline) files only: lets local consumers copy bytes without base64.
  async function filePath(boardId: string, assetId: string) {
    await live.ready();
    const asset = live.readAsset(z.uuid().parse(boardId), z.uuid().parse(assetId));
    if (!asset) throw new Error('File not found on this whiteboard');
    return asset.data ? undefined : files.path(boardId, storedFileSchema.parse(asset));
  }
  async function readFileRange(boardId: string, assetId: string, offset: number, length: number) {
    await live.ready();
    const asset = live.readAsset(z.uuid().parse(boardId), z.uuid().parse(assetId));
    if (!asset) throw new Error('File not found on this whiteboard');
    if (asset.data) return Buffer.from(asset.data.slice(asset.data.indexOf(',') + 1), 'base64').subarray(offset, offset + length);
    return files.readRange(boardId, storedFileSchema.parse(asset), offset, length);
  }
  async function mutateCard(binding: {boardId: string; cardId: string}, sessionId: string, mutation: unknown) {
    const result = await session.dispatch('agentChange', {boardId: binding.boardId, cardId: binding.cardId, sessionId, mutation: agentMutationSchema.parse(mutation)});
    await live.ready();
    return result;
  }
  // Serialize file lifecycle operations so deletion cannot race with a new import
  // of the same hash. Imported-but-unattached files remain explicitly removable.
  let fileTail = Promise.resolve(), activeImports = 0;
  function serializeFile<T>(operation: () => Promise<T>): Promise<T> {
    const result = fileTail.then(operation); fileTail = result.then(() => {}, () => {}); return result;
  }
  return {
    database, session, readFile, readFileRange, filePath, readCard,
    async readCards(boardId: string, cardIds: string[]) {
      await live.ready(); z.uuid().parse(boardId);
      return cardIds.map(id => structuredClone(live.readCard(boardId, z.uuid().parse(id))));
    },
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
      const input = z.object({type: z.enum(['sync', 'dispatch', 'import', 'migration', 'file', 'uploadFile', 'importBoard', 'pasteSelection', 'fileRange', 'uploadStaged']), input: z.unknown().optional()}).parse(value);
      if (input.type === 'pasteSelection') return serializeFile(async () => {
        const ids = await pasteSelection(input.input, {files, readBoard, readFile, duplicateConversations, commit: change => session.dispatch('change', change)});
        await live.ready(); return ids;
      });
      if (input.type === 'file') {
        const {boardId, assetId} = z.object({boardId: z.uuid(), assetId: z.uuid()}).parse(input.input);
        return readFile(boardId, assetId);
      }
      if (input.type === 'fileRange') {
        const {boardId, assetId, offset, length} = fileRangeSchema.parse(input.input);
        return (await readFileRange(boardId, assetId, offset, length)).toString('base64');
      }
      // Small files arrive as base64; large ones are staged as raw bytes by the browser first.
      async function addUpload(boardId: string, byteSize: number, store: (boardId: string) => Promise<StoredFile>) {
        const board = await readBoard(boardId);
        if (!board) throw new Error('Whiteboard not found');
        if (board.assets.reduce((sum, asset) => sum + ('byteSize' in asset ? asset.byteSize : Math.ceil(asset.data.length * .75)), byteSize) > MAX_BOARD_BYTES) throw new Error(`Whiteboard file quota exceeded (${formatBytes(MAX_BOARD_BYTES)})`);
        const asset = await store(board.id);
        try {await session.dispatch('change', {type: 'putAsset', id: board.id, asset});}
        catch (error) {
          if (!(await readBoard(board.id))?.assets.some(value => 'sha256' in value && value.sha256 === asset.sha256)) await files.remove(board.id, asset.sha256);
          throw error;
        }
        await live.ready(); return asset;
      }
      if (input.type === 'uploadFile') return serializeFile(async () => {
        const value = z.object({boardId: z.uuid(), name: z.string().min(1).max(300), data: z.string().max(28_000_000)}).parse(input.input);
        const bytes = Buffer.from(value.data, 'base64');
        return addUpload(value.boardId, bytes.length, boardId => files.put(boardId, bytes, value.name));
      });
      if (input.type === 'uploadStaged') return serializeFile(async () => {
        const value = z.object({boardId: z.uuid(), name: z.string().min(1).max(300), uploadId: z.uuid(), byteSize: z.number().int().positive()}).strict().parse(input.input);
        const staged = path.join(staging, value.uploadId);
        try {
          const size = (await stat(staged)).size;
          if (size !== value.byteSize) throw new Error('The upload was incomplete. Please try again.');
          return await addUpload(value.boardId, size, boardId => files.adopt(boardId, staged, value.name));
        } finally {await rm(staged, {force: true});}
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
            if (total > MAX_BOARD_BYTES) throw new Error(`Whiteboard file quota exceeded (${formatBytes(MAX_BOARD_BYTES)})`);
            const saved = await files.put(board.id, bytes, asset.name);
            if (match[1] !== saved.mimeType || 'sha256' in asset && (asset.sha256 !== saved.sha256 || asset.byteSize !== saved.byteSize)) throw new Error('Portable file failed integrity check');
            board.assets[index] = {...saved, id: asset.id};
          }
          await session.dispatch('restore', board); await live.ready(); return board.id;
        } catch (error) {if (!await readBoard(board.id)) await files.discardBoard(board.id); throw error;}
      });
      if (input.type === 'migration') {
        const receipt = await database.fetch(hydb.query(receipts).where(row => row.id.eq(source)).one());
        return receipt ? {digest: receipt.digest} : null;
      }
      if (input.type === 'sync') {
        const cursor = syncInput.parse(input.input);
        await live.ready();
        return live.sync(cursor);
      }
      if (input.type === 'import') {
        const snapshot = snapshotSchema.parse(input.input);
        const result = await session.dispatch('importLegacy', snapshot);
        await live.ready();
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
      await live.ready();
      return {result: undefined};
    },
    async close() {await fileTail; await live.close(); await database.close();},
  };
}
