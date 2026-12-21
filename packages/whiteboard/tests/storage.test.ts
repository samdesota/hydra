import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {openBoardStore} from '../server/store';
import {createBoardBridge} from '../server/bridge';
import {openRepository, type LegacyPersistence, type Snapshot} from '../src/repository';
import {boardRpc, type BoardTransport} from '../src/bridge';
import {emptyBoard, type Card} from '../src/model';
import {principal, writePolicies} from '../src/schema';
import {saveBoard} from '../src/records';

const card = (): Card => ({id: crypto.randomUUID(), kind: 'markdown', content: '# Hello', x: 10, y: 20, width: 340, height: 300});
const snapshot = (): Snapshot => ({version: 1, revision: 7, boards: [{...emptyBoard(), cards: [card()]}]});
function legacy(value: Snapshot): LegacyPersistence {
  let tail = Promise.resolve();
  return {read: async () => structuredClone(value), lock(operation) {
    const result = tail.then(operation); tail = result.then(() => {}, () => {}); return result;
  }};
}
async function fixture(t: any, source = snapshot()) {
  const directory = await mkdtemp('/tmp/hydra-whiteboard-store-');
  let store = await openBoardStore(directory);
  let bridge = createBoardBridge(value => store.request(value));
  let fail = false, bytes = 0;
  const transport: BoardTransport = {async request<T>(path: string, body?: unknown) {
    if (fail && path !== '/whiteboards/release') throw new Error('Disconnected');
    const size = Buffer.byteLength(JSON.stringify({path, body})); bytes = Math.max(bytes, size);
    assert.ok(size < 512 * 1024, 'Every native request fits the bridge');
    return await bridge({path, body}) as T;
  }};
  const repositories: Awaited<ReturnType<typeof openRepository>>[] = [];
  const open = async (value = source) => {
    const result = await openRepository(transport, legacy(value), 0); repositories.push(result); return result;
  };
  t.after(async () => {await Promise.all(repositories.map(repo => repo.close())); await store.close(); await rm(directory, {recursive: true, force: true});});
  return {source, transport, backend: () => store, rpc: boardRpc(transport), open, maxBytes: () => bytes, fail: (value: boolean) => {fail = value;},
    async restart() {await store.close(); store = await openBoardStore(directory); bridge = createBoardBridge(value => store.request(value));}};
}

test('legacy boards, large images and IDs survive durable migration and worker restart; legacy is untouched', async t => {
  const value = snapshot(), board = value.boards[0];
  const asset = {id: crypto.randomUUID(), name: 'large.png', data: 'data:image/png;base64,' + 'AAAA'.repeat(300_000)};
  board.assets.push(asset); board.cards.push({...card(), kind: 'image', assetId: asset.id});
  board.cards.push({...card(), kind: 'code', content: '<h1>Hello</h1>'});
  const original = structuredClone(value), f = await fixture(t, value), repo = await f.open();
  assert.equal(repo.error(), ''); assert.deepEqual(repo.snapshot(), original.boards);
  assert.ok(f.maxBytes() > 48_000);
  await repo.change({type: 'rename', id: board.id, title: 'Backend edit'});
  await f.restart();
  const reopened = await f.open();
  assert.equal(reopened.error(), ''); assert.equal(reopened.get(board.id)?.title, 'Backend edit');
  assert.deepEqual(reopened.get(board.id)?.assets, original.boards[0].assets);
  assert.deepEqual(value, original, 'Migrating never writes the legacy source');
});

test('each PDF reader gets its own file URL, revoked once when released', async t => {
  const value = snapshot(), board = value.boards[0], sha256 = 'a'.repeat(64);
  board.assets.push({id: crypto.randomUUID(), name: 'book.pdf', mimeType: 'application/pdf', byteSize: 9, sha256});
  const f = await fixture(t, value), issued: string[] = [], released: string[] = [];
  const native = {stage: async () => {}, releaseUrl: (url: string) => {released.push(url);},
    url: async (...file: [string, string, number]) => {assert.deepEqual(file, [board.id, sha256, 9]); issued.push(`url-${issued.length}`); return issued.at(-1)!;}};
  const repo = await openRepository(f.transport, legacy(value), 0, native); t.after(() => repo.close());
  const open = () => repo.fileUrl(board.id, board.assets[0].id);
  const [first, second] = [await open(), await open()];
  assert.deepEqual([first?.url, second?.url], ['url-0', 'url-1']);
  first!.release(); first!.release();
  assert.deepEqual(released, ['url-0'], 'the other reader keeps its URL');
  assert.equal((await open())?.url, 'url-2', 'a reopened reader never receives a revoked URL');
  assert.equal(await repo.fileUrl(board.id, crypto.randomUUID()), undefined);
  // Older native builds cannot revoke.
  const older = await openRepository(f.transport, legacy(value), 0, {...native, releaseUrl: undefined}); t.after(() => older.close());
  (await older.fileUrl(board.id, board.assets[0].id))!.release();
  assert.deepEqual(released, ['url-0']);
});

test('repeat import after a lost acknowledgement cannot overwrite newer backend edits', async t => {
  const f = await fixture(t), repo = await f.open(), board = f.source.boards[0];
  await repo.change({type: 'rename', id: board.id, title: 'New title'});
  await f.rpc({type: 'import', input: f.source});
  await repo.refresh(); assert.equal(repo.get(board.id)?.title, 'New title');
  const changed = structuredClone(f.source); changed.boards[0].title = 'Old app edit'; changed.revision++;
  await assert.rejects(f.rpc({type: 'import', input: changed}), /Legacy whiteboards changed/);
  await repo.refresh(); assert.equal(repo.get(board.id)?.title, 'New title');
});

test('two frontend replicas preserve unrelated edits and consume backend changes', async t => {
  const f = await fixture(t), first = await f.open(), second = await f.open();
  const board = f.source.boards[0], id = board.cards[0].id;
  await Promise.all([
    first.change({type: 'patchCard', id: board.id, cardId: id, patch: {x: 90}}),
    second.change({type: 'patchCard', id: board.id, cardId: id, patch: {content: 'New text'}}),
  ]);
  await Promise.all([first.refresh(), second.refresh()]);
  assert.deepEqual(first.get(board.id), second.get(board.id));
  assert.equal(first.get(board.id)?.cards[0].x, 90); assert.equal(first.get(board.id)?.cards[0].content, 'New text');
  const delta = await f.rpc<any>({type: 'sync', input: undefined});
  assert.equal((await f.rpc<any>({type: 'sync', input: delta.cursor})).changed.length, 0);
});

test('failed commands roll back optimistic edits and reconnect restores synchronization', async t => {
  const f = await fixture(t), repo = await f.open(), board = f.source.boards[0];
  const titles: string[] = []; repo.subscribe(() => {titles.push(repo.title(board.id)!);});
  f.fail(true);
  await assert.rejects(repo.change({type: 'rename', id: board.id, title: 'Pending'}), /Disconnected/);
  assert.ok(titles.includes('Pending'), 'The local view updates before acknowledgement');
  assert.equal(repo.title(board.id), board.title); assert.equal(repo.error(), 'Disconnected');
  f.fail(false); await repo.refresh(); assert.equal(repo.error(), '');
  await repo.change({type: 'rename', id: board.id, title: 'Recovered'});
  await f.restart(); assert.equal((await f.open()).title(board.id), 'Recovered');
});

test('unavailable backend preserves the legacy source and supports retry without empty-board writes', async t => {
  const f = await fixture(t); f.fail(true);
  const repo = await f.open(); assert.equal(repo.error(), 'Disconnected'); assert.equal(repo.snapshot().length, 0);
  await assert.rejects(repo.change({type: 'create', id: crypto.randomUUID()}), /Disconnected/);
  f.fail(false); await repo.refresh(); assert.deepEqual(repo.snapshot(), f.source.boards);
});

test('invalid migration is atomic and interrupted uploads have no effect', async t => {
  const f = await fixture(t), invalid = structuredClone(f.source);
  invalid.boards.push({...emptyBoard(), cards: [{...card(), kind: 'image', assetId: crypto.randomUUID()}]});
  await assert.rejects(f.rpc({type: 'import', input: invalid}), /Image asset/);
  assert.deepEqual((await f.rpc<any>({type: 'sync', input: undefined})).changed, []);
  const id = crypto.randomUUID();
  await f.transport.request('/whiteboards/upload', {id, offset: 0, data: '{"type":"import"'});
  await assert.rejects(f.transport.request('/whiteboards/upload', {id, offset: 99, data: '}'}), /offset/);
  await f.transport.request('/whiteboards/release', {id});
  assert.deepEqual((await f.rpc<any>({type: 'sync', input: undefined})).changed, []);
  assert.deepEqual((await f.open()).snapshot(), f.source.boards);
});

test('migration validates duplicate board IDs and persists an empty-profile receipt', async t => {
  const f = await fixture(t, {version: 1, revision: 0, boards: []});
  const duplicate = snapshot(); duplicate.boards.push(duplicate.boards[0]);
  await assert.rejects(f.rpc({type: 'import', input: duplicate}), /Duplicate board/);
  const repo = await f.open(), id = crypto.randomUUID(); await repo.change({type: 'create', id});
  await f.restart(); assert.equal((await f.open()).get(id)?.id, id);
});

test('conflicting backend data rolls back the entire import, including earlier boards and receipt', async t => {
  const f = await fixture(t), existing = f.source.boards[0];
  const source = {version: 1 as const, revision: 9, boards: [emptyBoard(), existing]};
  const conflicting = {...existing, title: 'Already in backend'};
  await f.backend().database.transact({principalSchema: principal, principal: {scope: 'profile'}, defaultPolicy: writePolicies}, async tx => {
    await saveBoard(tx, undefined, conflicting);
  });
  await assert.rejects(f.rpc({type: 'import', input: source}), /conflicts/);
  assert.equal(await f.rpc({type: 'migration', input: null}), null);
  const result = await f.rpc<any>({type: 'sync', input: undefined});
  assert.deepEqual(result.changed.filter((record: any) => record.table === 'boards').map((record: any) => record.row.id), [conflicting.id]);
  assert.deepEqual(await f.backend().readBoard(conflicting.id), conflicting);
});

test('queued optimistic edits survive earlier acknowledgement and reach the backend in order', async t => {
  const f = await fixture(t), repo = await f.open(), id = f.source.boards[0].id;
  const first = repo.change({type: 'rename', id, title: 'First'});
  const second = repo.change({type: 'rename', id, title: 'Second'});
  await Promise.all([first, second]);
  assert.equal(repo.title(id), 'Second');
  await f.restart(); assert.equal((await f.open()).title(id), 'Second');
});

test('removing a card cleans up its asset and repeated create preserves existing content', async t => {
  const f = await fixture(t), repo = await f.open(), id = f.source.boards[0].id;
  const asset = {id: crypto.randomUUID(), name: 'test.png', data: 'data:image/png;base64,AAAA'};
  const image = {...card(), kind: 'image' as const, assetId: asset.id};
  await repo.change({type: 'putCard', id, card: image, asset});
  await repo.change({type: 'create', id}); assert.equal(repo.get(id)?.assets.length, 1);
  await repo.change({type: 'removeCard', id, cardId: image.id}); assert.deepEqual(repo.get(id)?.assets, []);
  await assert.rejects(repo.change({type: 'patchCard', id, cardId: image.id, patch: {x: 2}}), /no longer exists/);
});

test('simultaneous first windows converge on one durable import', async t => {
  const f = await fixture(t);
  const [first, second] = await Promise.all([f.open(), f.open()]);
  assert.equal(first.error(), ''); assert.equal(second.error(), '');
  assert.deepEqual(first.snapshot(), f.source.boards); assert.deepEqual(second.snapshot(), f.source.boards);
  await f.restart(); assert.deepEqual((await f.open()).snapshot(), f.source.boards);
});

test('conversation identity and viewport persist, flush waits for edits, and deletion removes only the card', async t => {
  const f = await fixture(t), repo = await f.open(), boardId = f.source.boards[0].id;
  const conversation: Card = {...card(), kind: 'conversation', sessionId: crypto.randomUUID(), width: 520, height: 480};
  await repo.change({type: 'putCard', id: boardId, card: conversation});
  const edit = repo.change({type: 'patchCard', id: boardId, cardId: conversation.id, patch: {x: 450, width: 640, content: 'Planning'}});
  await repo.flush(); await edit;
  await repo.change({type: 'patchCard', id: boardId, cardId: conversation.id, patch: {sessionId: crypto.randomUUID()} as any});
  const another = await f.open();
  assert.deepEqual(another.get(boardId)!.cards.find(c => c.id === conversation.id), {...conversation, x: 450, width: 640, content: 'Planning'});
  await repo.change({type: 'removeCard', id: boardId, cardId: conversation.id});
  assert.equal(repo.get(boardId)!.cards.some(c => c.id === conversation.id), false);
});

test('small and zero-size notes persist through patches and backend restart', async t => {
  const f = await fixture(t), repo = await f.open(), board = f.source.boards[0];
  for (const size of [{width: 100, height: 50}, {width: 0, height: 0}]) {
    await repo.change({type: 'patchCard', id: board.id, cardId: board.cards[0].id, patch: size});
    await f.restart();
    const restored = (await f.open()).get(board.id)!.cards[0];
    assert.equal(restored.width, size.width); assert.equal(restored.height, size.height);
  }
});

test('auto-size notes keep the flag until a manual resize fixes their size', async t => {
  const f = await fixture(t), repo = await f.open(), board = f.source.boards[0], cardId = board.cards[0].id;
  await repo.change({type: 'patchCard', id: board.id, cardId, patch: {autoSize: true, height: 38}});
  await repo.change({type: 'patchCard', id: board.id, cardId, patch: {content: 'Line one\n\nLine two', height: 64}});
  await f.restart();
  let restored = (await f.open()).get(board.id)!.cards[0];
  assert.equal(restored.autoSize, true); assert.equal(restored.height, 64);
  await (await f.open()).change({type: 'patchCard', id: board.id, cardId, patch: {width: 280, height: 120, autoSize: false}});
  await f.restart();
  restored = (await f.open()).get(board.id)!.cards[0];
  assert.equal(restored.autoSize, false); assert.equal(restored.height, 120);
});

test('agent CRUD is scoped, durable, synchronized and preserves unrelated user edits', async t => {
  const value = snapshot(), board = value.boards[0];
  const self = {...card(), kind: 'conversation' as const, sessionId: crypto.randomUUID()};
  board.cards.push(self);
  const f = await fixture(t, value), repo = await f.open();
  const binding = {id: self.sessionId, boardId: board.id, cardId: self.id};
  const mutate = (mutation: unknown) => f.backend().mutateCard(binding, self.sessionId, mutation);
  const created = await mutate({type: 'create', input: {kind: 'code', content: '<h1>Hello</h1>', x: 500, y: 0, width: 400, height: 300}});
  await repo.refresh();
  assert.equal(repo.get(board.id)!.cards.find(c => c.id === created.id)!.content, '<h1>Hello</h1>');
  await Promise.all([
    mutate({type: 'update', input: {id: created.id, patch: {content: '<h1>Updated</h1>'}}}),
    repo.change({type: 'patchCard', id: board.id, cardId: created.id, patch: {x: 700}}),
  ]);
  await f.restart();
  const saved = (await f.backend().readBoard(board.id))!.cards.find(c => c.id === created.id)!;
  assert.equal(saved.x, 700); assert.equal(saved.content, '<h1>Updated</h1>');
  await assert.rejects(mutate({type: 'update', input: {id: created.id, patch: {width: 1}}}), /at least/);
  await assert.rejects(mutate({type: 'delete', input: {id: self.id}}), /Conversation/);
  await assert.rejects(mutate({type: 'delete', input: {id: crypto.randomUUID()}}), /not found/);
  await assert.rejects(f.backend().mutateCard({...binding, boardId: crypto.randomUUID()}, self.sessionId, {type: 'delete', input: {id: created.id}}), /no longer attached/);
  const asset = {id: crypto.randomUUID(), name: 'tiny.png', data: 'data:image/png;base64,aGVsbG8='};
  const image = await mutate({type: 'create', input: {kind: 'image', content: 'Caption', x: 0, y: 0, width: 300, height: 200, asset}});
  await mutate({type: 'update', input: {id: image.id, patch: {content: 'New caption'}, asset: {...asset, name: 'replacement.png'}}});
  assert.equal((await f.backend().readBoard(board.id))!.assets.length, 1);
  await mutate({type: 'delete', input: {id: image.id}});
  assert.equal((await f.backend().readBoard(board.id))!.assets.length, 0);
  await mutate({type: 'delete', input: {id: created.id}});
  await repo.refresh();
  assert.equal(repo.get(board.id)!.cards.some(c => c.id === created.id), false);
  await repo.change({type: 'removeCard', id: board.id, cardId: self.id});
  await assert.rejects(mutate({type: 'delete', input: {id: board.cards[0].id}}), /no longer attached/);
});


test('bulk movement and groups persist atomically, roll back, and clean up on deletion', async t => {
  const f = await fixture(t), repo = await f.open(), original = f.source.boards[0], id = original.id;
  const extra = card(); await repo.change({type: 'putCard', id, card: extra});
  const cardIds = repo.get(id)!.cards.map(card => card.id);
  const group = {id: crypto.randomUUID(), title: 'Ideas', cardIds};
  await repo.change({type: 'putGroup', id, group});
  await repo.change({type: 'moveCards', id, cardIds, dx: -120, dy: 75});
  assert.ok(repo.get(id)!.cards.every(card => card.x === -110 && card.y === 95));
  const before = repo.get(id);
  await assert.rejects(repo.change({type: 'moveCards', id, cardIds: [...cardIds, crypto.randomUUID()], dx: 50, dy: 50}), /no longer exists/);
  assert.deepEqual(repo.get(id), before);
  f.fail(true);
  await assert.rejects(repo.change({type: 'removeCards', id, cardIds}), /Disconnected/);
  assert.deepEqual(repo.get(id), before);
  f.fail(false); await repo.refresh();
  await repo.change({type: 'renameGroup', id, groupId: group.id, title: 'Roadmap'});
  await f.restart(); const reopened = await f.open();
  assert.equal(reopened.get(id)!.groups![0].title, 'Roadmap');
  await reopened.change({type: 'removeGroup', id, groupId: group.id});
  assert.equal(reopened.get(id)!.cards.length, 2);
  await reopened.change({type: 'putGroup', id, group});
  await reopened.change({type: 'removeCard', id, cardId: cardIds[0]});
  assert.deepEqual(reopened.get(id)!.groups![0].cardIds, [cardIds[1]]);
  await reopened.change({type: 'removeCards', id, cardIds});
  assert.deepEqual(reopened.get(id)!.groups, []);
  assert.deepEqual(reopened.get(id)!.cards, []);
});

test('dropping transfers membership atomically and removing the last member preserves its card', async t => {
  const f = await fixture(t), repo = await f.open(), id = f.source.boards[0].id;
  const first = repo.get(id)!.cards[0], extra = card();
  await repo.change({type: 'putCard', id, card: extra});
  const source = {id: crypto.randomUUID(), title: 'Source', cardIds: [first.id]};
  const target = {id: crypto.randomUUID(), title: 'Target', cardIds: [extra.id]};
  await repo.change({type: 'putGroup', id, group: source});
  await repo.change({type: 'putGroup', id, group: target});
  const move = {type: 'moveCards' as const, id, cardIds: [first.id], dx: 100, dy: 50, memberships: [{cardId: first.id, groupId: target.id}]};
  const before = repo.get(id);
  f.fail(true);
  await assert.rejects(repo.change(move), /Disconnected/);
  assert.deepEqual(repo.get(id), before);
  f.fail(false); await repo.refresh();
  await repo.change(move);
  await f.restart(); const reopened = await f.open();
  assert.equal(reopened.get(id)!.cards[0].x, first.x + 100);
  assert.deepEqual(reopened.get(id)!.groups, [{...target, cardIds: [extra.id, first.id]}]);
  const cards = reopened.get(id)!.cards;
  await reopened.change({type: 'removeFromGroup', id, cardId: first.id});
  await reopened.change({type: 'removeFromGroup', id, cardId: extra.id});
  assert.deepEqual(reopened.get(id)!.groups, []);
  assert.deepEqual(reopened.get(id)!.cards, cards);
});

test('agent browser panes persist, synchronize, validate URLs and support updates and deletion', async t => {
  const value = snapshot(), board = value.boards[0];
  const self = {...card(), kind: 'conversation' as const, sessionId: crypto.randomUUID()};
  board.cards.push(self);
  const f = await fixture(t, value), repo = await f.open();
  const binding = {boardId: board.id, cardId: self.id};
  const mutate = (mutation: unknown) => f.backend().mutateCard(binding, self.sessionId, mutation);
  const input = {kind: 'browser', content: 'https://example.com/research', x: 600, y: 20, width: 640, height: 480};
  const created = await mutate({type: 'create', input});
  assert.deepEqual(created.card, {...input, id: created.id});
  await repo.refresh();
  assert.deepEqual(repo.get(board.id)!.cards.find(c => c.id === created.id), created.card);
  for (const content of ['javascript:alert(1)', 'data:text/html,test', 'not a URL']) {
    await assert.rejects(mutate({type: 'create', input: {...input, content}}), /supported URL/);
    await assert.rejects(mutate({type: 'update', input: {id: created.id, patch: {content}}}), /supported URL/);
  }
  await assert.rejects(mutate({type: 'create', input: {...input, width: 219}}), /at least/);
  await assert.rejects(mutate({type: 'update', input: {id: created.id, patch: {height: 159}}}), /at least/);
  const updated = await mutate({type: 'update', input: {id: created.id, patch: {content: 'about:blank', x: 700}}});
  await f.restart();
  assert.deepEqual((await f.backend().readBoard(board.id))!.cards.find(c => c.id === created.id), updated.card);
  await mutate({type: 'delete', input: {id: created.id}});
  await repo.refresh();
  assert.equal(repo.get(board.id)!.cards.some(c => c.id === created.id), false);
});

test('emoji changes synchronize, survive restart, reset and roll back on failure', async t => {
  const f = await fixture(t), first = await f.open(), second = await f.open();
  const id = f.source.boards[0].id;
  assert.equal(first.get(id)?.emoji, undefined);
  await first.change({type: 'setEmoji', id, emoji: '👩🏽‍🍳'});
  await second.refresh();
  assert.equal(second.get(id)?.emoji, '👩🏽‍🍳');
  await f.restart();
  assert.equal((await f.open()).get(id)?.emoji, '👩🏽‍🍳');
  f.fail(true);
  await assert.rejects(first.change({type: 'setEmoji', id, emoji: '🍕'}), /Disconnected/);
  assert.equal(first.get(id)?.emoji, '👩🏽‍🍳');
  f.fail(false);
  await first.change({type: 'setEmoji', id, emoji: ''});
  await f.restart();
  assert.equal((await f.open()).get(id)?.emoji, '');
});

test('agent mindmaps persist, synchronize, validate trees and support updates and deletion', async t => {
  const value = snapshot(), board = value.boards[0];
  const self = {...card(), kind: 'conversation' as const, sessionId: crypto.randomUUID()};
  board.cards.push(self);
  const f = await fixture(t, value), repo = await f.open();
  const binding = {boardId: board.id, cardId: self.id};
  const mutate = (mutation: unknown) => f.backend().mutateCard(binding, self.sessionId, mutation);
  const input = {kind: 'mindmap', content: JSON.stringify({nodes: [{id: 'root', label: 'Idea', parent: null}]}), x: 600, y: 20, width: 640, height: 480};
  const created = await mutate({type: 'create', input});
  assert.deepEqual(created.card, {...input, id: created.id});
  await repo.refresh();
  assert.deepEqual(repo.get(board.id)!.cards.find(c => c.id === created.id), created.card);
  for (const content of ['javascript:alert(1)', 'data:text/html,test', 'not a URL']) {
    await assert.rejects(mutate({type: 'create', input: {...input, content}}), /valid JSON tree/);
    await assert.rejects(mutate({type: 'update', input: {id: created.id, patch: {content}}}), /valid JSON tree/);
  }
  await assert.rejects(mutate({type: 'create', input: {...input, width: 219}}), /at least/);
  await assert.rejects(mutate({type: 'update', input: {id: created.id, patch: {height: 159}}}), /at least/);
  const updated = await mutate({type: 'update', input: {id: created.id, patch: {content: JSON.stringify({nodes: [{id: 'root', label: 'Changed', parent: null}, {id: 'child', label: 'Branch', parent: 'root'}]}), x: 700}}});
  await f.restart();
  assert.deepEqual((await f.backend().readBoard(board.id))!.cards.find(c => c.id === created.id), updated.card);
  await mutate({type: 'delete', input: {id: created.id}});
  await repo.refresh();
  assert.equal(repo.get(board.id)!.cards.some(c => c.id === created.id), false);
});

test('integration passages persist independently and reject invalid updates atomically', async t => {
  const f = await fixture(t), repo = await f.open(), board = f.source.boards[0];
  const payload = (chapter: number) => JSON.stringify({integrationId: 'hydra.epub', version: 1,
    data: {bookId: 'a'.repeat(64), location: {href: `EPUB/chapter${chapter}.xhtml`, element: 2, offset: 0.25}}});
  const first = {...card(), kind: 'integration' as const, content: payload(0)};
  const second = {...card(), kind: 'integration' as const, content: payload(1)};
  await repo.change({type: 'putCard', id: board.id, card: first});
  await repo.change({type: 'putCard', id: board.id, card: second});
  await repo.change({type: 'patchCard', id: board.id, cardId: first.id, patch: {content: payload(2)}});
  await assert.rejects(repo.change({type: 'patchCard', id: board.id, cardId: first.id,
    patch: {content: JSON.stringify({integrationId: 'hydra.epub', version: 1, data: {bookId: 'bad'}})}}));
  await f.restart(); const reopened = await f.open();
  assert.equal(reopened.get(board.id)?.cards.find(card => card.id === first.id)?.content, payload(2));
  assert.equal(reopened.get(board.id)?.cards.find(card => card.id === second.id)?.content, payload(1));
  const future = {...card(), kind: 'integration' as const, content: JSON.stringify({integrationId: 'future.reader', version: 3, data: {reference: 'kept'}})};
  await reopened.change({type: 'putCard', id: board.id, card: future});
  assert.equal(reopened.get(board.id)?.cards.find(card => card.id === future.id)?.content, future.content);
});

test('clipboard transfers images, Markdown assets, widgets and web panes in one durable batch', async t => {
  const {copyCards} = await import('../src/clipboard');
  const {markdownImage} = await import('../src/markdown-image');
  const f = await fixture(t), repo = await f.open(), source = f.source.boards[0];
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const asset = await repo.uploadFile(source.id, 'sweater.png', png);
  const cards: Card[] = [{...card(), content: markdownImage({assetId: asset.id, width: 60})},
    {...card(), kind: 'image', assetId: asset.id},
    {...card(), kind: 'code', content: '<img src="sweater.png">', files: [{path: 'sweater.png', assetId: asset.id}]},
    {...card(), kind: 'browser', content: 'https://example.com/', x: 500}];
  for (const value of cards) await repo.change({type: 'putCard', id: source.id, card: value});
  const copied = copyCards(repo.get(source.id)!, cards.map(card => card.id));
  const target = emptyBoard(); await repo.change({type: 'create', id: target.id});
  const updates: number[] = [];
  const unsubscribe = repo.subscribe(() => updates.push(repo.get(target.id)?.cards.length || 0));
  const ids = await repo.pasteSelection(target.id, copied, {x: 80, y: 90});
  unsubscribe();
  assert.equal(ids.length, 4); assert.ok(updates.every(count => count === 0 || count === 4));
  const pasted = repo.get(target.id)!;
  assert.equal(pasted.assets.length, 1);
  assert.notEqual(pasted.assets[0].id, asset.id);
  assert.equal(pasted.cards[0].content, markdownImage({assetId: pasted.assets[0].id, width: 60}));
  assert.equal(pasted.cards[1].assetId, pasted.assets[0].id);
  assert.equal(pasted.cards[2].files![0].assetId, pasted.assets[0].id);
  assert.equal(pasted.cards[3].x - pasted.cards[0].x, 490);
  await repo.change({type: 'removeCards', id: source.id, cardIds: cards.map(card => card.id)});
  await repo.change({type: 'removeAsset', id: source.id, assetId: asset.id});
  await f.restart(); const reopened = await f.open();
  assert.deepEqual(reopened.get(target.id), pasted);
  assert.equal(await reopened.readFile(target.id, pasted.assets[0].id), 'data:image/png;base64,' + png);
  const before = reopened.get(target.id);
  await assert.rejects(reopened.pasteSelection(target.id, copied, {x: 0, y: 0}), /File not found/);
  assert.deepEqual(reopened.get(target.id), before, 'failed asset transfer leaves no partial selection');
});

// Holds whiteboard responses after the backend has handled them, so tests can
// order a sync and a command the way a busy agent worker does.
async function gatedFixture(t: any) {
  const directory = await mkdtemp('/tmp/hydra-whiteboard-gated-');
  const store = await openBoardStore(directory);
  const bridge = createBoardBridge(value => store.request(value));
  const source = snapshot(), types = new Map<string, string>();
  const gates: {type: string; open: Promise<void>}[] = [];
  const transport: BoardTransport = {async request<T>(path: string, body?: unknown) {
    const {id, data} = (body || {}) as {id?: string; data?: string};
    if (path.endsWith('/upload') && id && data && !types.has(id)) types.set(id, /"type":"(\w+)"/.exec(data)?.[1] ?? '');
    const result = await bridge({path, body}) as T;
    if (path.endsWith('/call') && id) {
      const gate = gates.find(gate => gate.type === types.get(id));
      if (gate) {gates.splice(gates.indexOf(gate), 1); await gate.open;}
    }
    return result;
  }};
  const repo = await openRepository(transport, legacy(source), 0);
  t.after(async () => {await repo.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  const hold = (type: string) => {let release!: () => void; gates.push({type, open: new Promise<void>(resolve => {release = resolve;})}); return release;};
  return {repo, board: source.boards[0], hold};
}

test('an edit publishes its optimistic layer while a sync request is still in flight', async t => {
  const {repo, board, hold} = await gatedFixture(t);
  const id = board.cards[0].id, release = hold('sync');
  const refreshing = repo.refresh();
  await new Promise(resolve => setTimeout(resolve, 20));
  let seen: number | undefined;
  const unsubscribe = repo.subscribe(() => {seen ??= repo.get(board.id)!.cards[0].x;});
  const moving = repo.change({type: 'moveCards', id: board.id, cardIds: [id], dx: 25, dy: 0});
  try {
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(seen, 35, 'the move is visible before the held sync answers');
  } finally {release(); await Promise.all([refreshing, moving]); unsubscribe();}
  assert.equal(repo.get(board.id)!.cards[0].x, 35);
});

test('a sync that already includes an unacknowledged move does not apply it twice', async t => {
  const {repo, board, hold} = await gatedFixture(t);
  const id = board.cards[0].id, positions: number[] = [];
  const unsubscribe = repo.subscribe(() => positions.push(repo.get(board.id)!.cards[0].x));
  // The command commits on the backend, but its acknowledgement is held while a
  // poll's sync, which already contains the move, is applied.
  const release = hold('dispatch');
  const moving = repo.change({type: 'moveCards', id: board.id, cardIds: [id], dx: 25, dy: 0});
  await new Promise(resolve => setTimeout(resolve, 20));
  release();
  await Promise.all([moving, repo.refresh()]);
  unsubscribe();
  assert.ok(positions.length > 0);
  assert.deepEqual([...new Set(positions)], [35], `card positions seen: ${positions}`);
});
