import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyBoard, boardIdFromUrl, boardUrl, parseBoard, serializeBoard, previewUrl, type Card} from '../src/model';
import {openRepository, type Persistence, type Snapshot} from '../src/repository';
function persistence() {
  let snapshot: Snapshot | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  let fail = false;
  const storage: Persistence = {
    read: async () => structuredClone(snapshot),
    write: async next => {if (fail) throw new Error('Disk full'); snapshot = structuredClone(next);},
    lock: operation => {const next = tail.then(operation); tail = next.catch(() => {}); return next;},
  };
  return {storage, fail: () => {fail = true;}};
}
const markdown = (): Card => ({id: crypto.randomUUID(), kind: 'markdown', content: '# Hello', x: 10, y: 20, width: 340, height: 300});
test('portable board roundtrip includes images and code, and rejects broken assets', () => {
  const board = emptyBoard();
  const asset = {id: crypto.randomUUID(), name: 'image.png', data: 'data:image/png;base64,AAAA'};
  board.assets.push(asset);
  board.cards.push(markdown(), {...markdown(), kind: 'code', content: '<button>Hello</button>'}, {...markdown(), kind: 'image', assetId: asset.id});
  assert.deepEqual(parseBoard(serializeBoard(board)), board);
  assert.equal(boardIdFromUrl(boardUrl(board.id)), board.id);
  assert.equal(boardIdFromUrl('https://example.com'), undefined);
  assert.equal(boardIdFromUrl('hydra-whiteboard://invalid'), undefined);
  assert.throws(() => serializeBoard({...board, assets: []}), /Image asset/);
  assert.throws(() => serializeBoard({...board, cards: [board.cards[0], board.cards[0]]}), /Duplicate/);
  assert.throws(() => serializeBoard({...board, assets: [{...asset, data: 'data:image/svg+xml;base64,AAAA'}]}));
});
test('HyDB commands preserve concurrent card edits, persistence and asset lifecycle', async () => {
  const {storage} = persistence();
  const first = await openRepository(storage), second = await openRepository(storage);
  const board = emptyBoard(), card = markdown(), another = markdown();
  await first.change({type: 'create', id: board.id});
  await Promise.all([first.change({type: 'putCard', id: board.id, card}), second.change({type: 'putCard', id: board.id, card: another})]);
  await Promise.all([first.change({type: 'patchCard', id: board.id, cardId: card.id, patch: {x: -60, y: 120}}),
    second.change({type: 'patchCard', id: board.id, cardId: card.id, patch: {content: 'Revised'}})]);
  await first.refresh();
  assert.equal(first.get(board.id)?.cards.length, 2);
  assert.deepEqual(first.get(board.id)?.cards.find(row => row.id === card.id), {...card, x: -60, y: 120, content: 'Revised'});
  const asset = {id: crypto.randomUUID(), name: 'test.png', data: 'data:image/png;base64,AAAA'};
  const image = {...markdown(), kind: 'image' as const, assetId: asset.id};
  await first.change({type: 'putCard', id: board.id, card: image, asset});
  await first.change({type: 'rename', id: board.id, title: 'Ideas'});
  const reopened = await openRepository(storage);
  assert.equal(reopened.get(board.id)?.title, 'Ideas');
  assert.deepEqual(reopened.get(board.id)?.assets, [asset]);
  await reopened.change({type: 'removeCard', id: board.id, cardId: image.id});
  assert.deepEqual(reopened.get(board.id)?.assets, []);
  await assert.rejects(() => reopened.change({type: 'patchCard', id: board.id, cardId: image.id, patch: {x: 20}}), /no longer exists/);
  await Promise.all([first.close(), second.close(), reopened.close()]);
});
test('failed durable writes do not publish or notify', async () => {
  const {storage, fail} = persistence(); let notifications = 0;
  const repository = await openRepository(storage, () => notifications++);
  const board = emptyBoard(); await repository.change({type: 'create', id: board.id});
  fail(); await assert.rejects(() => repository.change({type: 'putCard', id: board.id, card: markdown()}), /Disk full/);
  assert.deepEqual(repository.get(board.id), board); assert.equal(notifications, 1);
  await repository.close();
});
test('code preview policy precedes user content and disables networking and child frames', () => {
  const code = '<script>parent.document.body.textContent="bad"</script>';
  const url = previewUrl(code);
  assert.ok(url.startsWith('data:text/html;charset=utf-8,'));
  const document = decodeURIComponent(url.split(',').slice(1).join(','));
  assert.ok(document.indexOf('Content-Security-Policy') < document.indexOf(code));
  for (const policy of ["connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'"]) assert.ok(document.includes(policy));
});
