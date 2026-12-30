import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {openStore, sessions, turns, work} from '../server/store.mjs';
import {createService, agentsFallback} from '../server/service.mjs';
import {createRequests} from '../server/requests.mjs';

async function fixture(t, run, integrations = []) {
  const directory = await mkdtemp('/tmp/hydra-agent-test-');
  const store = await openStore(directory);
  const service = await createService(store, {codex: {capabilities: {}, run}}, undefined, undefined, undefined, undefined, integrations);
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
test('cancellation preserves recorded progress without a false final', async t => {
  const ready = Promise.withResolvers();
  const {store, service, input} = await fixture(t, async function* ({signal}) {
    yield {type: 'item', id: 'partial', kind: 'commentary', text: 'Still working'};
    yield {type: 'item', id: 'tool', kind: 'tool', text: 'Read file', payload: {result: 'Recorded output'}};
    yield {type: 'item', id: 'summary', kind: 'thinking', text: 'Checking the result'};
    yield {type: 'item', id: 'answer', kind: 'answer', text: 'Partial response'};
    ready.resolve();
    await new Promise((resolve, reject) => {signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true});});
  });
  const request = input(); await service.create(request);
  await assert.rejects(service.send(request.sessionId, {id: randomUUID(), prompt: 'Second'}), /Wait/);
  await ready.promise;
  const before = await store.listWork(request.id);
  service.cancel(request.sessionId);
  const result = await settled(store, request.id); assert.equal(result.status, 'cancelled'); assert.equal(result.final, '');
  assert.equal(before.length, 4);
  assert.deepEqual(await store.listWork(request.id), before);
  const tool = before.find(item => item.kind === 'tool');
  assert.ok((await store.readPayload(tool.payload)).size > 0);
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

async function pendingApproval(store, turnId) {
  for (let n = 0; n < 200; n++) {
    const row = (await store.listWork(turnId)).find(row => row.kind === 'approval' && row.status === 'pending');
    if (row) return row;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Approval did not arrive.');
}
test('approval decisions are validated, scoped, replayable, single-use and gate ten edits', async t => {
  const cards = Array.from({length: 10}, (_, i) => `${i + 1}. Card`);
  const {store, service, input} = await fixture(t, async function* ({signal}) {
    let answer;
    const decided = new Promise((resolve, reject) => {answer = resolve; signal.addEventListener('abort', () => reject(signal.reason), {once: true});});
    yield {type: 'approval', id: 'approval-0', kind: 'approval', text: 'Edit cards', status: 'pending', payload: {
      title: 'Edit cards', details: 'Remove numbering', questions: [{id: 'decision', question: 'Update ten cards?', options: [{label: 'Approve'}, {label: 'Deny'}]}],
    }, respond: answers => answer(answers.decision)};
    if (await decided === 'Approve') cards.fill('Card');
    yield {type: 'final', text: 'Done'};
  });
  const request = input(); await service.create(request);
  const row = await pendingApproval(store, request.id);
  assert.equal(cards[0], '1. Card');
  assert.ok((await store.listEvents(request.sessionId, 0)).some(e => e.data.item?.id === row.id));
  const routes = createRequests(store, service);
  await assert.rejects(service.approve('wrong-session', row.id, {answers: {decision: 'Approve'}}), /no longer active/);
  await assert.rejects(service.approve(request.sessionId, row.id, {answers: {decision: 'Anything'}}), /offered options/);
  await routes({path: `/sessions/${request.sessionId}/approvals/${row.id}`, body: {answers: {decision: 'Deny'}}});
  await settled(store, request.id); assert.equal(cards[9], '10. Card');
  await assert.rejects(service.approve(request.sessionId, row.id, {answers: {decision: 'Approve'}}), /no longer active/);
  const next = {id: randomUUID(), prompt: 'Try again'}; await service.send(request.sessionId, next);
  const second = await pendingApproval(store, next.id);
  await service.approve(request.sessionId, second.id, {answers: {decision: 'Approve'}});
  await settled(store, next.id); assert.deepEqual(cards, Array(10).fill('Card'));
});
test('stopping a pending approval expires it and rejects delayed responses', async t => {
  const {store, service, input} = await fixture(t, async function* ({signal}) {
    yield {type: 'approval', id: 'pending', kind: 'approval', text: 'Approve?', status: 'pending', payload: {questions: [{id: 'q', options: [{label: 'Approve'}]}]}, respond() {assert.fail('must not respond');}};
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
  });
  const request = input(); await service.create(request);
  const row = await pendingApproval(store, request.id); service.cancel(request.sessionId);
  assert.equal((await settled(store, request.id)).status, 'cancelled');
  assert.equal((await store.listWork(request.id))[0].status, 'expired');
  await assert.rejects(service.approve(request.sessionId, row.id, {answers: {q: 'Approve'}}), /no longer active/);
});

test('worker startup expires persisted approvals and marks their turn interrupted', async t => {
  const directory = await mkdtemp('/tmp/hydra-agent-restart-'), store = await openStore(directory);
  const {work} = await import('../server/store.mjs');
  const id = randomUUID(), turnId = randomUUID(), key = randomUUID();
  await store.transact(async tx => {
    await tx.insert(sessions, {id, hostId: 'local', provider: 'codex', model: '', folders: [], title: 'Test', createdAt: 0, turnCount: 1, cursor: 0, activeTurn: turnId, resumeId: 'saved-thread'});
    await tx.insert(turns, {id: turnId, sessionId: id, number: 1, prompt: 'Edit', final: '', status: 'running', error: '', startedAt: 0, endedAt: 0, toolCount: 0, finalItemId: ''});
    await tx.insert(work, {id: key, sessionId: id, turnId, itemId: 'approval', position: 1, kind: 'approval', text: 'Allow?', status: 'pending', payload: ''});
    await tx.insert(work, {id: key + '-review', sessionId: id, turnId, itemId: 'review', position: 2, kind: 'auto-review', text: 'Automatic review · Reviewing', status: 'inProgress', payload: ''});
  });
  const service = await createService(store, {});
  t.after(async () => {await service.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  assert.equal((await store.get(turns, turnId)).status, 'interrupted');
  assert.equal((await store.get(work, key)).status, 'expired');
  assert.equal((await store.get(work, key + '-review')).status, 'aborted');
  assert.equal((await store.get(sessions, id)).resumeId, 'saved-thread');
  await assert.rejects(service.approve(id, key, {answers: {decision: 'Approve'}}), /no longer active/);
});

test('approval mode persists, reaches the adapter and changes only between turns', async t => {
  const seen = [], ready = Promise.withResolvers();
  const {store, service, input} = await fixture(t, async function* ({session, signal}) {
    seen.push(session.approvalsReviewer);
    if (seen.length === 2) {ready.resolve(); await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true})); signal.throwIfAborted();}
    yield {type: 'final', text: 'Done'};
  });
  const request = input(), api = createRequests(store, service);
  await service.create({...request, approvalsReviewer: 'auto_review'}); await settled(store, request.id);
  assert.deepEqual(seen, ['auto_review']);
  assert.equal((await api({path: `/sessions/${request.sessionId}`})).session.approvalsReviewer, 'auto_review');
  await api({path: `/sessions/${request.sessionId}/approval-mode`, body: {approvalsReviewer: 'user'}});
  assert.equal((await api({path: '/sessions'}))[0].approvalsReviewer, 'user');
  await assert.rejects(service.configureApprovals(request.sessionId, {approvalsReviewer: 'never'}));
  const next = {id: randomUUID(), prompt: 'Again'}; await service.send(request.sessionId, next); await ready.promise;
  assert.deepEqual(seen, ['auto_review', 'user']);
  await assert.rejects(service.configureApprovals(request.sessionId, {approvalsReviewer: 'auto_review'}), /Wait/);
  service.cancel(request.sessionId); await settled(store, next.id);
});
test('the model changes between turns and reaches the adapter', async t => {
  const seen = [], ready = Promise.withResolvers();
  const {store, service, input} = await fixture(t, async function* ({session, signal}) {
    seen.push(session.model);
    if (seen.length === 2) {ready.resolve(); await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true})); signal.throwIfAborted();}
    yield {type: 'final', text: 'Done'};
  });
  const request = {...input(), model: 'first'}, api = createRequests(store, service);
  await service.create(request); await settled(store, request.id);
  await api({path: `/sessions/${request.sessionId}/model`, body: {model: 'second'}});
  assert.equal((await api({path: `/sessions/${request.sessionId}`})).session.model, 'second');
  await assert.rejects(service.configureModel(request.sessionId, {model: ''}));
  const next = {id: randomUUID(), prompt: 'Again'}; await service.send(request.sessionId, next); await ready.promise;
  assert.deepEqual(seen, ['first', 'second']);
  await assert.rejects(service.configureModel(request.sessionId, {model: 'third'}), /Wait/);
  service.cancel(request.sessionId); await settled(store, next.id);
});
test('the effort is set at creation, changes between turns and reaches the adapter', async t => {
  const seen = [], ready = Promise.withResolvers();
  const {store, service, input} = await fixture(t, async function* ({session, signal}) {
    seen.push(session.effort);
    if (seen.length === 3) {ready.resolve(); await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true})); signal.throwIfAborted();}
    yield {type: 'final', text: 'Done'};
  });
  const request = {...input(), effort: 'high'}, api = createRequests(store, service);
  await service.create(request); await settled(store, request.id);
  assert.equal((await api({path: `/sessions/${request.sessionId}`})).session.effort, 'high');
  await api({path: `/sessions/${request.sessionId}/effort`, body: {effort: 'low'}});
  assert.equal((await api({path: `/sessions/${request.sessionId}`})).session.effort, 'low');
  const second = {id: randomUUID(), prompt: 'Again'}; await service.send(request.sessionId, second); await settled(store, second.id);
  // Empty returns to the provider's default.
  await api({path: `/sessions/${request.sessionId}/effort`, body: {effort: ''}});
  await assert.rejects(service.configureEffort(request.sessionId, {effort: 'High; drop'}));
  const third = {id: randomUUID(), prompt: 'Once more'}; await service.send(request.sessionId, third); await ready.promise;
  assert.deepEqual(seen, ['high', 'low', '']);
  await assert.rejects(service.configureEffort(request.sessionId, {effort: 'medium'}), /Wait/);
  service.cancel(request.sessionId); await settled(store, third.id);
  const plain = input(); await service.create(plain); await settled(store, plain.id);
  assert.equal((await api({path: `/sessions/${plain.sessionId}`})).session.effort, '');
});
test('last used agent model is the model of the last started agent, not later changes', async t => {
  const {store, service, input} = await fixture(t, async function* () {yield {type: 'final', text: 'Done'};});
  const api = createRequests(store, service);
  assert.deepEqual((await api({path: '/model-settings'})).agents, {default: null, last: null});
  const first = {...input(), model: 'first'};
  await api({path: '/sessions', body: first}); await settled(store, first.id);
  assert.deepEqual((await api({path: '/model-settings'})).agents.last, {provider: 'codex', model: 'first'});
  await api({path: `/sessions/${first.sessionId}/model`, body: {model: 'second'}});
  await api({path: `/sessions/${first.sessionId}/turns`, body: {id: randomUUID(), prompt: 'Again'}});
  assert.deepEqual((await api({path: '/model-settings'})).agents.last, {provider: 'codex', model: 'first'});
  const pinned = await api({path: '/agent-model-settings', body: {default: {provider: 'codex', model: 'pinned'}}});
  assert.deepEqual(pinned.agents.default, {provider: 'codex', model: 'pinned'});
  const next = {...input(), model: 'third'};
  await api({path: '/sessions', body: next}); await settled(store, next.id);
  assert.deepEqual((await api({path: '/model-settings'})).agents, {default: {provider: 'codex', model: 'pinned'}, last: {provider: 'codex', model: 'third'}});
  // Conversation pages read the same preference through the /providers route they are allowed to reach.
  assert.deepEqual(await api({path: '/providers/preference'}), {default: {provider: 'codex', model: 'pinned'}, last: {provider: 'codex', model: 'third'}, effort: ''});
  // A pinned default can carry an effort; an empty effort is not stored.
  assert.deepEqual((await api({path: '/agent-model-settings', body: {default: {provider: 'codex', model: 'pinned', effort: 'high'}}})).agents.default, {provider: 'codex', model: 'pinned', effort: 'high'});
  assert.deepEqual((await api({path: '/agent-model-settings', body: {default: {provider: 'codex', model: 'pinned', effort: ''}}})).agents.default, {provider: 'codex', model: 'pinned'});
  await assert.rejects(api({path: '/agent-model-settings', body: {default: {provider: 'codex', model: 'pinned', effort: 'High!'}}}));
  assert.equal((await api({path: '/agent-model-settings', body: {default: null}})).agents.default, null);
  // The last picked effort is shared by every composer; empty clears it.
  // Writing the preference saves only the effort; the model fields are unchanged.
  assert.equal((await api({path: '/providers/preference', body: {effort: 'high'}})).effort, 'high');
  assert.deepEqual(await api({path: '/providers/preference'}), {default: null, last: {provider: 'codex', model: 'third'}, effort: 'high'});
  await assert.rejects(api({path: '/providers/preference', body: {effort: 'HIGH!'}}));
  await assert.rejects(api({path: '/providers/preference', body: {default: null}}));
  assert.equal((await api({path: '/providers/preference', body: {effort: ''}})).effort, '');
  assert.equal('effort' in (await api({path: '/model-settings'})).agents, false);
});
test('automatic review history persists terminal outcomes and aborts unfinished reviews on stop', async t => {
  const ready = Promise.withResolvers();
  const {store, service, input} = await fixture(t, async function* ({signal}) {
    for (const status of ['approved', 'denied', 'timedOut', 'inProgress']) yield {type: 'item', id: status, kind: 'auto-review', status,
      text: `Automatic review · ${status}`, payload: {action: {command: 'example'}, review: {status, rationale: 'Saved policy rationale'}}};
    ready.resolve(); await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true})); signal.throwIfAborted();
  });
  const request = input(); await service.create(request); await ready.promise;
  const pending = (await store.listWork(request.id)).find(item => item.status === 'inProgress');
  await assert.rejects(service.approve(request.sessionId, pending.id, {answers: {decision: 'Approve'}}), /no longer active/);
  service.cancel(request.sessionId); await settled(store, request.id);
  const items = await store.listWork(request.id);
  assert.deepEqual(items.map(i => i.status), ['approved', 'denied', 'timedOut', 'aborted']);
  const payload = await store.readPayload(items[1].payload);
  assert.equal(JSON.parse(Buffer.from(payload.base64, 'base64')).review.rationale, 'Saved policy rationale');
});

test('Hydra guidance is a system prompt and managed workspaces read no AGENTS.md', async t => {
  const seen = [];
  const {store, service, input} = await fixture(t, async function* (context) {seen.push(context); yield {type: 'final', text: 'Done'};});
  const {writeFile} = await import('node:fs/promises');
  const {join} = await import('node:path');
  await writeFile(join(store.directory, 'AGENTS.md'), 'WRONG: run the Hydra browser test binary');
  const first = input(); await service.create(first); await settled(store, first.id);
  assert.equal(seen[0].session.managedWorkspace, true);
  assert.equal(seen[0].prompt, 'Hello');
  assert.match(seen[0].system, /inside Hydra[\s\S]*web search[\s\S]*managed Hydra workspace/);
  await writeFile(join(seen[0].cwd, 'AGENTS.md'), 'Workspace file is not Hydra guidance');
  const next = {id: randomUUID(), prompt: 'Continue'};
  await service.send(first.sessionId, next); await settled(store, next.id);
  assert.ok(![seen[1].prompt, seen[1].system].some(text => text.includes('Workspace file')));
  const attached = {...input(), folders: [store.directory]};
  await service.create(attached); await settled(store, attached.id);
  assert.equal(seen[2].session.managedWorkspace, false);
  assert.equal(seen[2].prompt, 'Hello');
  assert.ok(!seen[2].system.includes('WRONG') && !seen[2].system.includes('managed Hydra workspace'), 'Codex loads AGENTS.md natively');
});

test('Claude gets a folder\'s AGENTS.md only when it has no CLAUDE.md', async t => {
  const {mkdtemp, writeFile, mkdir, rm} = await import('node:fs/promises');
  const folder = await mkdtemp('/tmp/hydra-agents-fallback-'); t.after(() => rm(folder, {recursive: true, force: true}));
  assert.equal(await agentsFallback(folder), '');
  await writeFile(folder + '/AGENTS.md', 'Use tabs');
  assert.match(await agentsFallback(folder), /AGENTS\.md:\nUse tabs$/);
  await mkdir(folder + '/.claude'); await writeFile(folder + '/.claude/CLAUDE.md', 'Native');
  assert.equal(await agentsFallback(folder), '');
});

test('activity includes older active sessions and clears after completion, cancellation and failure', async t => {
  const gates = new Map();
  const {store, service, input} = await fixture(t, async function* ({signal, session}) {
    await new Promise((resolve, reject) => {
      gates.set(session.id, {resolve, reject});
      signal.addEventListener('abort', () => reject(new Error('cancelled')), {once: true});
    });
    yield {type: 'final', text: 'Done'};
  });
  const requests = createRequests(store, service);
  const running = [input(), input(), input()];
  for (const request of running) await service.create(request);
  // The launcher history is capped at 100; activity must not share that cap.
  const template = await store.get(sessions, running[0].sessionId);
  await store.transact(async tx => {
    for (let i = 0; i < 101; i++) await tx.insert(sessions, {...template, id: randomUUID(), activeTurn: '', createdAt: Date.now() + i + 1});
  });
  assert.deepEqual(new Set((await requests({path: '/activity'})).active), new Set(running.map(r => r.sessionId)));
  gates.get(running[0].sessionId).resolve();
  service.cancel(running[1].sessionId);
  gates.get(running[2].sessionId).reject(new Error('fixture failure'));
  for (const request of running) await settled(store, request.id);
  assert.deepEqual(await requests({path: '/activity'}), {active: [], completed: {[running[0].sessionId]: 1}});
});
// Hydra's own approvals (app installs and updates) wait inside a tool call.
function approvalFixture(t) {
  const outcomes = [];
  const integration = {manifest: {id: 'hydra.test-approval', version: '1.0.0', apiVersion: 1, name: 'Test', capabilities: []}, context: (_id, _signal, {requestApproval}) => ({
    tools: [{name: 'publish', description: '', inputSchema: {type: 'object'}}],
    call: () => requestApproval({title: 'Install this app?', question: 'Install?', details: 'Files', approve: {label: 'Install', description: ''}, deny: {label: 'Cancel', description: ''}})
      .then(value => {outcomes.push(value); return value;}, error => {outcomes.push(error.message); throw error;}),
  })};
  return fixture(t, async function* ({integrations}) {
    yield {type: 'final', text: String(await integrations.call('publish', {}))};
  }, [integration]).then(value => ({...value, outcomes}));
}
async function hostApproval(store, turnId) {
  for (let n = 0; n < 200; n++) {
    const row = (await store.listWork(turnId)).find(item => item.kind === 'approval'); if (row) return row;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('No approval appeared.');
}
test('host approvals wait for the user, outside bulk approval', async t => {
  const {store, service, input, outcomes} = await approvalFixture(t);
  for (const [label, expected] of [['Install', true], ['Cancel', false]]) {
    const request = input(); await service.create(request);
    const row = await hostApproval(store, request.id);
    assert.equal(row.status, 'pending'); assert.equal(outcomes.length, expected ? 0 : 1);
    const payload = JSON.parse(Buffer.from((await store.readPayload(row.payload)).base64, 'base64'));
    assert.equal(payload.bulk, undefined); assert.deepEqual(payload.questions[0].options.map(option => option.label), ['Install', 'Cancel']);
    await assert.rejects(service.approve(request.sessionId, row.id, {answers: {decision: 'Yes'}}), /offered options/);
    await service.approve(request.sessionId, row.id, {answers: {decision: label}});
    assert.equal((await settled(store, request.id)).final, String(expected)); assert.equal(outcomes.at(-1), expected);
    assert.equal((await store.get(work, row.id)).status, 'answered');
  }
});
test('stopping the turn rejects a waiting host approval', async t => {
  const {store, service, input, outcomes} = await approvalFixture(t), request = input();
  await service.create(request); const row = await hostApproval(store, request.id);
  service.cancel(request.sessionId);
  assert.equal((await settled(store, request.id)).status, 'cancelled');
  assert.deepEqual(outcomes, ['Stopped before the user answered.']);
  assert.equal((await store.get(work, row.id)).status, 'expired');
  await assert.rejects(service.approve(request.sessionId, row.id, {answers: {decision: 'Install'}}), /no longer active/);
});
test('with automatic review the provider has already decided, so Hydra does not ask again', async t => {
  const {store, service, input, outcomes} = await approvalFixture(t), request = {...input(), approvalsReviewer: 'auto_review'};
  await service.create(request);
  assert.equal((await settled(store, request.id)).final, 'true'); assert.deepEqual(outcomes, [true]);
  assert.ok(!(await store.listWork(request.id)).some(item => item.kind === 'approval'));
});

// An agent that pauses while background work runs, then ends when told to.
function pausing({followUps = [], finish = Promise.withResolvers(), approval} = {}) {
  return {followUps, finish, async *run({signal}) {
    const stopped = new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true})); stopped.catch(() => {});
    let sent = Promise.withResolvers(), ended = false;
    const followUp = value => {if (ended) return false; followUps.push(value); sent.resolve(value); return true;};
    yield {type: 'item', id: 'sub-tool', kind: 'tool', text: 'Agent', status: 'running'};
    yield {type: 'item', id: 'launched', kind: 'answer', text: 'Launched.'};
    yield {type: 'waiting', text: 'Launched.', itemId: 'launched', followUp};
    if (approval) yield {type: 'approval', id: 'ask', kind: 'approval', status: 'pending', text: 'Run?', payload: {questions: [{id: 'd', question: 'Run?', options: [{label: 'Yes'}]}]}, respond: async () => {}};
    while (true) {
      const next = await Promise.race([sent.promise, finish.promise, stopped]);
      if (!next) break;
      sent = Promise.withResolvers(); const {prompt} = await next.message;
      yield {type: 'item', id: 'sub-tool', kind: 'tool', text: 'Agent', status: 'completed'};
      yield {type: 'item', id: `reply-${followUps.length}`, kind: 'answer', text: `Re: ${prompt}`};
      yield {type: 'waiting', text: `Re: ${prompt}`, itemId: `reply-${followUps.length}`, followUp};
    }
    ended = true; yield {type: 'final', text: 'All done.', itemId: ''};
  }};
}
const until = async (what, check) => {for (let n = 0; n < 300; n++) {if (await check()) return; await new Promise(resolve => setTimeout(resolve, 5));} throw new Error('Timed out: ' + what);};
test('a message sent during background work starts the next turn in the same run', async t => {
  let runs = 0; const agent = pausing();
  const {store, service, input} = await fixture(t, options => {runs++; return agent.run(options);});
  const requests = createRequests(store, service), request = input(); await service.create(request);
  await until('waiting', () => service.waiting(request.sessionId));
  // Reopening the conversation shows the same state.
  assert.equal((await requests({path: `/sessions/${request.sessionId}`})).session.waiting, true);
  assert.equal((await requests({path: '/activity'})).active.length, 1);
  const next = {id: randomUUID(), prompt: 'And 6*7?', attachments: []};
  const turn = await service.send(request.sessionId, next); assert.equal(turn.number, 2);
  // A retry with the same ID does not send it twice.
  assert.equal((await service.send(request.sessionId, next)).id, next.id); assert.equal(agent.followUps.length, 1);
  const first = await store.get(turns, request.id);
  assert.deepEqual([first.status, first.final, first.finalItemId], ['completed', 'Launched.', 'launched']);
  await until('waiting again', () => service.waiting(request.sessionId));
  // New work joins the new turn; the subagent's call stays where it started.
  assert.deepEqual((await store.listWork(request.id)).map(w => [w.itemId, w.status]), [['sub-tool', 'completed'], ['launched', 'completed']]);
  assert.deepEqual((await store.listWork(next.id)).map(w => w.text), ['Re: And 6*7?']);
  agent.finish.resolve();
  assert.equal((await settled(store, next.id)).final, 'All done.');
  assert.equal(runs, 1); assert.equal(service.waiting(request.sessionId), false);
  assert.equal((await store.get(sessions, request.sessionId)).activeTurn, '');
});
test('a message that arrives as the agent finishes starts a new run', async t => {
  let runs = 0, finished;
  const {store, service, input} = await fixture(t, async function* () {
    if (++runs > 1) {yield {type: 'final', text: 'Second run.', itemId: ''}; return;}
    yield {type: 'waiting', text: 'Launched.', itemId: '', followUp: () => {finished.resolve(); return false;}};
    finished = Promise.withResolvers(); await finished.promise;
    yield {type: 'final', text: 'First run.', itemId: ''};
  });
  const request = input(); await service.create(request); await until('waiting', () => service.waiting(request.sessionId) && finished);
  const next = randomUUID(); await service.send(request.sessionId, {id: next, prompt: 'Next'});
  assert.equal((await settled(store, next)).final, 'Second run.');
  assert.equal((await store.get(turns, request.id)).final, 'First run.');
});
test('stopping during background work ends the turn; a pending approval must be answered first', async t => {
  const agent = pausing({approval: true});
  const {store, service, input} = await fixture(t, agent.run);
  const request = input(); await service.create(request);
  await until('approval', async () => (await store.listWork(request.id)).some(w => w.kind === 'approval'));
  await assert.rejects(service.send(request.sessionId, {id: randomUUID(), prompt: 'Next'}), /Answer the pending request/);
  assert.equal(agent.followUps.length, 0);
  service.cancel(request.sessionId);
  assert.equal((await settled(store, request.id)).status, 'cancelled'); assert.equal(service.waiting(request.sessionId), false);
});
test('a follow-up carries its attachments', async t => {
  const agent = pausing(), {store, service, input} = await fixture(t, agent.run);
  const request = input(); await service.create(request); await until('waiting', () => service.waiting(request.sessionId));
  const file = {id: randomUUID(), name: 'notes.txt', mimeType: 'text/plain'};
  await store.stageAttachment(file.id, 0, Buffer.from('hi').toString('base64'));
  const turn = await service.send(request.sessionId, {id: randomUUID(), prompt: 'Read', attachments: [file]});
  assert.equal(turn.attachments[0].name, 'notes.txt');
  const sent = await agent.followUps[0].message;
  assert.equal(sent.attachments[0].path, store.attachmentPath(file)); assert.match(sent.prompt, /^Read\n\nThe user attached/);
});
