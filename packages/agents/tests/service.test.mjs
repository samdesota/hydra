import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {openStore, sessions, turns} from '../server/store.mjs';
import {createService} from '../server/service.mjs';
import {createRequests} from '../server/requests.mjs';

async function fixture(t, run) {
  const directory = await mkdtemp('/tmp/hydra-agent-test-');
  const store = await openStore(directory);
  const service = await createService(store, {codex: {capabilities: {}, run}});
  t.after(async () => {await service.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  const input = () => ({sessionId: randomUUID(), id: randomUUID(), provider: 'codex', model: '', folders: [], prompt: 'Hello'});
  return {store, service, input};
}
async function settled(store, id) {
  for (let n = 0; n < 200; n++) {
    const turn = await store.get(turns, id); if (turn?.status !== 'running') return turn;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Turn did not settle.');
}
test('summary, work and payload are separate; replay is ordered and retries do not execute again', async t => {
  let runs = 0;
  const {store, service, input} = await fixture(t, async function* () {
    runs++;
    yield {type: 'resume', id: 'provider-thread'};
    yield {type: 'item', id: 'thought', kind: 'thinking', text: 'Plan privately'};
    yield {type: 'item', id: 'tool', kind: 'tool', text: 'Read file', payload: {input: '/example', result: 'LARGE'.repeat(20000)}};
    yield {type: 'item', id: 'answer', kind: 'commentary', text: 'Done'};
    yield {type: 'final', text: 'Done', itemId: 'answer'};
  });
  const request = input(); await service.create(request); await settled(store, request.id);
  await service.create(request); assert.equal(runs, 1);
  const summary = await store.listTurns(request.sessionId);
  assert.equal(summary[0].final, 'Done'); assert.equal(summary[0].toolCount, 1);
  assert.ok(!JSON.stringify(summary).includes('LARGE')); assert.ok(!JSON.stringify(summary).includes('Plan privately'));
  const timeline = await store.listWork(request.id); assert.equal(timeline.length, 3);
  assert.ok(!JSON.stringify(timeline).includes('LARGE'));
  const tool = timeline.find(row => row.kind === 'tool');
  const payload = await store.readPayload(tool.payload);
  assert.equal(payload.next, 65536); assert.ok(payload.size > payload.next);
  const events = await store.listEvents(request.sessionId, 0);
  assert.deepEqual(events.map(e => e.sequence), [1, 2, 3, 4, 5]);
  assert.equal((await store.listEvents(request.sessionId, 3)).length, 2);
  assert.ok(!JSON.stringify(events).includes('LARGE'));
  assert.equal((await store.get(sessions, request.sessionId)).resumeId, 'provider-thread');
});
test('one active turn, cancellation, and failed streams remain visible without a false final', async t => {
  const {store, service, input} = await fixture(t, async function* ({signal}) {
    yield {type: 'item', id: 'partial', kind: 'commentary', text: 'Still working'};
    await new Promise((resolve, reject) => {signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true});});
  });
  const request = input(); await service.create(request);
  await assert.rejects(service.send(request.sessionId, {id: randomUUID(), prompt: 'Second'}), /Wait/);
  service.cancel(request.sessionId);
  const result = await settled(store, request.id); assert.equal(result.status, 'cancelled'); assert.equal(result.final, '');
});
test('turn history is cursor paginated and an interrupted host resumes history without rerunning', async t => {
  const {store, service, input} = await fixture(t, async function* () {yield {type: 'final', text: 'Answer'};});
  const request = input(); await service.create(request); await settled(store, request.id);
  for (let i = 0; i < 32; i++) {const id = randomUUID(); await service.send(request.sessionId, {id, prompt: `Turn ${i}`}); await settled(store, id);}
  const latest = await store.listTurns(request.sessionId); assert.equal(latest.length, 30); assert.equal(latest[0].number, 33);
  const earlier = await store.listTurns(request.sessionId, latest.at(-1).number); assert.equal(earlier.length, 3);
  await store.transact(async tx => {
    await tx.update(turns, [request.id], {status: 'running', final: ''});
    await tx.update(sessions, [request.sessionId], {activeTurn: request.id});
  });
  const restarted = await createService(store, {}); await restarted.close();
  assert.equal((await store.get(turns, request.id)).status, 'interrupted');
  assert.equal((await store.get(sessions, request.sessionId)).activeTurn, '');
});
test('host-neutral requests separate summaries, replay and payload ownership', async t => {
  const {store, service, input} = await fixture(t, async function* () {yield {type: 'final', text: 'Hello'};});
  const request = createRequests(store, service), create = input();
  await request({path: '/sessions', body: create}); await settled(store, create.id);
  const summary = await request({path: `/sessions/${create.sessionId}`});
  assert.equal(summary.turns[0].final, 'Hello'); assert.equal(summary.session.resumeId, undefined);
  const replay = await request({path: `/sessions/${create.sessionId}/events?after=1`});
  assert.equal(replay[0].turn.final, 'Hello');
  await assert.rejects(request({path: `/sessions/${create.sessionId}/work/${randomUUID()}`}), /Turn not found/);
  await assert.rejects(request({path: `/sessions/${create.sessionId}/events?after=-1`}), /Invalid cursor/);
});
