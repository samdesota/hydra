// Whiteboards saved at every released migration, upgraded straight to current.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {backups, historicalStores} from '../../app-kit/tests/historical-store.ts';
import {emptyBoard, type Board, type Card} from '../src/model';
import {schema} from '../src/schema';
import {migrations} from '../server/migrations';
import {openBoardStore} from '../server/store';

// Append a line for each new migration. Never change one: it is what users have.
const released = [
  [null, 'c684711264bac4dfeb5dc777d3f07e00e3f8a3b5f06ed81296d92146ebc19ba2'],
  ['0001-whiteboard-placements', '4dc24becb42a48670a70978f4991d4e820e3e74674452aac3c5f5b1f0e949b64'],
];
const stores = historicalStores(schema, migrations);
const card = (content: string): Card => ({id: crypto.randomUUID(), kind: 'markdown', content, x: 1, y: 2, width: 300, height: 200});
const first = card('First'), second = card('Second'), image = {id: crypto.randomUUID(), name: 'inline.png', data: 'data:image/png;base64,AAAA'};
const full: Board = {...emptyBoard(), title: 'Saved', emoji: '🌲', cards: [second, first, {...card(''), kind: 'image', assetId: image.id}], assets: [image],
  groups: [{id: crypto.randomUUID(), title: 'Pair', cardIds: [first.id, second.id]}]};
const boards = [full, emptyBoard()];
const items = (list: (board: Board) => {id: string}[]) => boards.flatMap(board => list(board).map(data => ({whiteboardId: board.id, id: data.id, data})));
// Holds the columns of every version; each historical store takes the ones it had.
const rows = {
  whiteboards: boards.map(board => ({id: board.id, document: JSON.stringify(board), whiteboardId: board.id, title: board.title, emoji: board.emoji ?? null,
    cardIds: board.cards.map(item => item.id), assetIds: board.assets.map(item => item.id), groupIds: board.groups?.map(item => item.id) ?? null})),
  whiteboardPlacements: items(board => board.cards), whiteboardAssets: items(board => board.assets), whiteboardGroups: items(board => board.groups ?? []),
  whiteboardImports: [{id: 'indexeddb-v1', digest: 'receipt'}],
};

test('released whiteboard migrations are unchanged', () => {
  assert.deepEqual(stores.map(store => [store.id, store.fingerprint]), released);
  assert.deepEqual(Object.keys(rows).sort(), [...stores.at(-1)!.tables].sort(), 'Every table has fixture rows');
});
for (const old of stores) for (const engine of ['file', 'lmdb'] as const) test(`upgrades ${engine} whiteboards from ${old.id ?? 'the first release'}`, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'whiteboard-history-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  await old.create(directory, engine, rows);
  for (let open = 0; open < 2; open++) {
    const store = await openBoardStore(directory);
    try {
      for (const board of boards) assert.deepEqual(await store.readBoard(board.id), board);
      assert.deepEqual(await store.request({type: 'migration', input: null}), {digest: 'receipt'});
    } finally {await store.close();}
  }
  assert.deepEqual(await backups(directory), engine === 'lmdb' ? ['lmdb.backup'] : []);
});
