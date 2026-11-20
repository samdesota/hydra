import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {hydb, id, text, storageMutation} from '@438d/hydb';
import {openNodeStorage, openStorage, data, deriveMigrationFingerprints, describeSchema} from '@438d/hydb/node';
import {boards, placements, assets, groups, receipts, schema} from '../src/schema';
import {emptyBoard, type Board, type Card} from '../src/model';
import {migrations} from '../server/migrations';
import {openBoardStore} from '../server/store';
import type {RecordSync} from '../src/records';

const card = (content = 'Note'): Card => ({id: crypto.randomUUID(), kind: 'markdown', content, x: 0, y: 0, width: 300, height: 200});
const legacyBoards = hydb.table('whiteboards', {id: id().primaryKey(), document: text().notNull()});
const legacySchema = hydb.schema({boards: legacyBoards, receipts});
async function fixture(t: any) {
  const directory = await mkdtemp('/tmp/whiteboard-normalized-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  return directory;
}
const sync = (store: Awaited<ReturnType<typeof openBoardStore>>, input?: RecordSync['cursor']) =>
  store.request({type: 'sync', input}) as Promise<RecordSync>;
const importBoards = (store: Awaited<ReturnType<typeof openBoardStore>>, boards: Board[]) =>
  store.request({type: 'import', input: {version: 1, revision: 0, boards}});

test('durable JSON schema migrates IDs, order, optional fields, groups, assets and receipts, and reopens', async t => {
  assert.deepEqual(deriveMigrationFingerprints(schema, migrations)[0].description, describeSchema(legacySchema));
  const directory = await fixture(t);
  const first = card(), second = card(), asset = {id: crypto.randomUUID(), name: 'inline.png', data: 'data:image/png;base64,AAAA'};
  const board: Board = {...emptyBoard(), emoji: '🌲', cards: [second, first, {...card(), kind: 'image', assetId: asset.id}], assets: [asset],
    groups: [{id: crypto.randomUUID(), title: 'Pair', cardIds: [first.id, second.id]}]};
  const blank = emptyBoard();
  const storage = await openNodeStorage({schema: legacySchema, directory});
  await storage.commit({expectedHead: await storage.head(), mutations: [
    storageMutation.insert(legacyBoards, {id: board.id, document: JSON.stringify(board)}),
    storageMutation.insert(legacyBoards, {id: blank.id, document: JSON.stringify(blank)}),
    storageMutation.insert(receipts, {id: 'indexeddb-v1', digest: 'original-receipt'}),
  ]});
  await storage.close();
  for (let attempt = 0; attempt < 2; attempt++) {
    const store = await openBoardStore(directory);
    try {
      assert.deepEqual(await store.readBoard(board.id), board);
      assert.deepEqual(await store.readBoard(blank.id), blank);
      assert.deepEqual(await store.request({type: 'migration', input: null}), {digest: 'original-receipt'});
      const rows = await store.database.fetch(hydb.query(boards).many());
      assert.ok(rows.every(row => row.whiteboardId === row.id && !('document' in row)));
      assert.equal((await store.database.fetch(hydb.query(placements).many())).length, 3);
      assert.equal((await store.database.fetch(hydb.query(assets).many())).length, 1);
      assert.equal((await store.database.fetch(hydb.query(groups).many())).length, 1);
    } finally {await store.close();}
  }
});

test('one large-board edit writes and synchronizes one placement; deletions retain board identity in history', async t => {
  const directory = await fixture(t), store = await openBoardStore(directory);
  const board: Board = {...emptyBoard(), cards: Array.from({length: 100}, () => card('x'.repeat(20_000)))};
  const other: Board = {...emptyBoard(), cards: [{...card('Other board'), id: board.cards[0].id}]};
  try {
    await importBoards(store, [board, other]);
    const initial = await sync(store);
    assert.equal(initial.reset, true);
    await store.session.dispatch('change', {type: 'patchCard', id: board.id, cardId: board.cards[0].id, patch: {content: 'Edited'}});
    const delta = await sync(store, initial.cursor);
    assert.equal(delta.reset, false);
    assert.equal(delta.changed.length, 1);
    assert.equal(delta.changed[0].table, 'placements');
    assert.equal(delta.changed[0].row.whiteboardId, board.id);
    assert.ok(JSON.stringify(delta).length < 1000, 'Unrelated content never crosses the bridge');
    assert.equal((await store.readCard(other.id, board.cards[0].id))?.content, 'Other board');
    await store.session.dispatch('change', {type: 'removeCard', id: board.id, cardId: board.cards[0].id});
    const removed = await sync(store, delta.cursor);
    assert.deepEqual(removed.removed, [`placements/${board.id}/${board.cards[0].id}`]);
    assert.equal(removed.changed.length, 1, 'Only board membership changes alongside the deletion');
    assert.deepEqual((await sync(store, removed.cursor)).changed, []);
  } finally {await store.close();}
  const storage = await openStorage({schema, directory, migrations});
  try {
    const head = await storage.snapshot(), last = head.sequence;
    await head.close();
    let sawUpdate = false, sawDelete = false;
    for await (const commit of storage.changes({after: 0})) {
      const contentChanges = commit.changes.filter(change => change.table !== receipts);
      for (const change of contentChanges) {
        assert.ok((change.after || change.before)?.whiteboardId, 'Every content record has a board ID, even after deletion');
        if (change.table === placements && change.before && change.after) {
          sawUpdate = true; assert.equal(contentChanges.length, 1);
        }
        if (change.table === placements && !change.after) {
          sawDelete = true; assert.equal(change.before?.whiteboardId, board.id);
        }
      }
      if (commit.sequence === last) break;
    }
    assert.ok(sawUpdate && sawDelete);
  } finally {await storage.close();}
});

test('expired cursors and backend restarts recover with a complete snapshot', async t => {
  const directory = await fixture(t); let store = await openBoardStore(directory);
  const board = {...emptyBoard(), cards: [card()]};
  try {
    await importBoards(store, [board]);
    const initial = await sync(store);
    for (let i = 0; i < 258; i++) await store.session.dispatch('change', {type: 'rename', id: board.id, title: `Title ${i}`});
    const recovered = await sync(store, initial.cursor);
    assert.equal(recovered.reset, true); assert.equal(recovered.changed.length, 2);
    assert.equal(recovered.changed.find(record => record.table === 'boards')?.row.title, 'Title 257');
    await store.close(); store = await openBoardStore(directory);
    const restarted = await sync(store, recovered.cursor);
    assert.equal(restarted.reset, true); assert.equal(restarted.changed.length, 2);
  } finally {await store.close();}
});


test('interrupted document conversion rolls back its data step and resumes on reopen', async t => {
  const directory = await fixture(t), board = {...emptyBoard(), cards: [card('Original')]};
  const storage = await openNodeStorage({schema: legacySchema, directory});
  await storage.commit({expectedHead: await storage.head(), mutations: [
    storageMutation.insert(legacyBoards, {id: board.id, document: JSON.stringify(board)}),
  ]});
  await storage.close();
  const interrupted = migrations.map(migration => ({...migration, steps: migration.steps.map(step =>
    'kind' in step ? data(async database => {await step.run(database); throw new Error('Injected conversion interruption');}) : step)}));
  await assert.rejects(openNodeStorage({schema, directory, migrations: interrupted}), /Injected conversion interruption/);
  const store = await openBoardStore(directory);
  try {
    assert.deepEqual(await store.readBoard(board.id), board);
    assert.equal((await store.database.fetch(hydb.query(placements).many())).length, 1, 'No duplicate or partial import after retry');
  } finally {await store.close();}
});
