import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {openStore, sessions, turns, sessionBoards, sessionApprovals, work, events} from '../server/store.mjs';
import {duplicateConversations} from '../server/duplicate.mjs';
import {codexAdapter} from '../adapters/codex.mjs';
import {anthropicAdapter} from '../adapters/anthropic.mjs';
import {openAdapter} from '../adapters/open.mjs';

test('each provider duplicates history without running a model turn', async () => {
  const calls = [];
  const codex = codexAdapter(() => ({request: async (method, params) => {calls.push([method, params]); return {thread: {id: 'fork'}};}, notify() {}, close() {calls.push(['close']);}}));
  assert.deepEqual(await codex.duplicate({session: {resumeId: 'original'}, checkpoint: {transport: 'http'}}), {resumeId: 'fork', checkpoint: {transport: 'http'}});
  assert.deepEqual(calls.map(c => c[0]), ['initialize', 'thread/fork', 'close']);
  assert.equal(calls[1][1].threadId, 'original');
  const claude = anthropicAdapter(() => {throw Error('No model turn');}, async id => {assert.equal(id, 'original'); return {sessionId: 'fork'};});
  assert.equal((await claude.duplicate({session: {resumeId: 'original'}})).resumeId, 'fork');
  const checkpoint = [{role: 'user', content: 'remember this'}];
  const fork = await openAdapter().duplicate({checkpoint});
  fork.checkpoint[0].content = 'independent';
  assert.equal(checkpoint[0].content, 'remember this');
  await codex.close();
});

async function fixture(t) {
  const directory = await mkdtemp('/tmp/hydra-duplicate-');
  const store = await openStore(directory);
  t.after(async () => {await store.close(); await rm(directory, {recursive: true, force: true});});
  const source = {boardId: randomUUID(), cardId: randomUUID(), sessionId: randomUUID()};
  const destination = {boardId: randomUUID(), cardId: randomUUID(), sessionId: randomUUID()};
  const session = {id: source.sessionId, hostId: 'local', provider: 'open', model: 'test', folders: [], title: 'Original', createdAt: 1, turnCount: 35, cursor: 70, activeTurn: '', resumeId: ''};
  await store.transact(async tx => {
    await tx.insert(sessions, session);
    await tx.insert(sessionBoards, {id: session.id, boardId: source.boardId, cardId: source.cardId});
    await tx.insert(sessionApprovals, {id: session.id, reviewer: 'user'});
    for (let n = 1; n <= 35; n++) {
      const turn = {id: randomUUID(), sessionId: session.id, number: n, prompt: 'Hello '+n, final: 'Answer '+n, status: 'completed', error: '', startedAt: n, endedAt: n, toolCount: 0, finalItemId: 'answer'};
      const item = {id: `${turn.id}-YW5zd2Vy`, sessionId: session.id, turnId: turn.id, itemId: 'answer', position: n*2-1, kind: 'commentary', text: turn.final, status: 'completed', payload: ''};
      await tx.insert(turns, turn); await tx.insert(work, item);
      await tx.insert(events, {id: `${session.id}-${n*2-1}`, sessionId: session.id, sequence: n*2-1, data: {type: 'work', item}});
      await tx.insert(events, {id: `${session.id}-${n*2}`, sessionId: session.id, sequence: n*2, data: {type: 'turn', turn}});
    }
  });
  await store.checkpoint(session.id, [{role: 'user', content: 'Remember me'}]);
  const context = {store, adapters: {open: openAdapter()}, running: new Map(), readBoard: async id => id === source.boardId ? {cards: [{id: source.cardId, kind: 'conversation', sessionId: source.sessionId}]} : undefined};
  return {store, source, destination, context};
}
test('copies all history beyond a page, remaps event/work IDs and binds a fresh session', async t => {
  const {store, source, destination, context} = await fixture(t);
  let committed = false;
  await duplicateConversations(context, [{source, destination}], async () => {assert.ok(await store.get(sessions, destination.sessionId)); committed = true;});
  assert.ok(committed);
  const session = await store.get(sessions, destination.sessionId);
  assert.equal(session.turnCount, 35);
  assert.equal((await store.listTurns(session.id, 6)).length, 5);
  const turn = (await store.listTurns(session.id))[0];
  assert.notEqual(turn.id, (await store.listTurns(source.sessionId))[0].id);
  assert.equal((await store.listWork(turn.id))[0].sessionId, session.id);
  const replay = await store.listEvents(session.id, 0);
  assert.equal(replay.length, 70);
  assert.equal(replay[0].data.item.sessionId, session.id);
  assert.equal(replay[1].data.turn.sessionId, session.id);
  assert.equal((await store.get(sessionBoards, session.id)).boardId, destination.boardId);
  await store.checkpoint(session.id, []);
  assert.equal((await store.checkpoint(source.sessionId)).length, 1);
});
test('commit failure rolls back sessions; active conversations and failed provider forks prevent paste', async t => {
  const {store, source, destination, context} = await fixture(t);
  await assert.rejects(duplicateConversations(context, [{source, destination}], async () => {throw Error('board failed');}), /board failed/);
  assert.equal(await store.get(sessions, destination.sessionId), null);
  assert.deepEqual(await store.checkpoint(destination.sessionId), []);
  context.running.set(source.sessionId, {});
  await assert.rejects(duplicateConversations(context, [{source, destination}], () => assert.fail('must not paste')), /Wait/);
  context.running.clear(); context.adapters.open.duplicate = async () => {throw Error('fork failed');};
  await assert.rejects(duplicateConversations(context, [{source, destination}], () => assert.fail('must not paste')), /fork failed/);
});

test('multi-conversation provider failure leaves no partial selection or sessions', async t => {
  const {store, source, destination, context} = await fixture(t);
  let forks = 0;
  context.adapters.open.duplicate = async () => {if (++forks === 2) throw Error('second fork failed'); return {checkpoint: ['first fork']};};
  const second = {...destination, cardId: randomUUID(), sessionId: randomUUID()};
  await assert.rejects(duplicateConversations(context, [{source, destination}, {source, destination: second}], () => assert.fail('must not paste')), /second fork failed/);
  assert.equal(await store.get(sessions, destination.sessionId), null);
  assert.deepEqual(await store.checkpoint(destination.sessionId), []);
});
test('unstarted conversations stay unstarted and stale source bindings are rejected', async t => {
  const {source, destination, context} = await fixture(t);
  const empty = {...source, sessionId: randomUUID()};
  context.readBoard = async () => ({cards: [{id: empty.cardId, sessionId: empty.sessionId, kind: 'conversation'}]});
  let committed = false;
  await duplicateConversations(context, [{source: empty, destination}], async () => {committed = true;});
  assert.ok(committed);
  await assert.rejects(duplicateConversations(context, [{source, destination}], () => assert.fail('must not paste')), /no longer available/);
});
