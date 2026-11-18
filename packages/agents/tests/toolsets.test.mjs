import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {sessionToolsets} from '../server/toolsets.mjs';
import {openStore, turns} from '../server/store.mjs';
import {createService} from '../server/service.mjs';
const parse = result => JSON.parse(result.content[0].text);
const app = {toolset: {name: 'apps', description: 'Build apps', instructions: 'Use apps_create.', guides: async () => [{title: 'Core', source: 'test', content: 'FRAMEWORK_GUIDE_INCLUDED'}]}, tools: [{name: 'apps_create', description: 'Create', inputSchema: {type: 'object'}}], call: async () => ({created: true})};
test('toolsets expose fixed snapshots, persist choices, reject hidden calls and make reload idempotent', async () => {
  let saved = [];
  const abort = new AbortController();
  const options = {signal: abort.signal, checkpoint: async value => value === undefined ? saved : saved = value};
  const sets = await sessionToolsets([app], options);
  const before = sets.context();
  assert.deepEqual(before.tools.map(t => t.name), ['load_toolset']);
  await assert.rejects(before.call('apps_create', {}), /Unknown/);
  await assert.rejects(before.call('load_toolset', {name: 'missing'}), /Unknown/);
  await Promise.all([before.call('load_toolset', {name: 'apps'}), before.call('load_toolset', {name: 'apps'})]);
  assert.deepEqual(saved, ['apps']); assert.equal(before.restartRequested, true);
  assert.deepEqual(before.tools.map(t => t.name), ['load_toolset'], 'MCP catalog does not mutate in place');
  await assert.rejects(before.call('apps_create', {}), /End this provider turn/);
  const after = sets.context();
  assert.equal(after.restartRequested, false);
  assert.deepEqual(await after.call('apps_create', {}), {created: true});
  assert.equal(parse(await after.call('load_toolset', {name: 'apps'})).alreadyLoaded, true);
  assert.equal(sets.pending, false);
  const restored = await sessionToolsets([app], options);
  assert.ok(restored.context().tools.some(t => t.name === 'apps_create'));
  abort.abort(); await assert.rejects(after.call('apps_create', {}));
});
test('failed selection persistence never requests a handoff or exposes tools', async () => {
  const sets = await sessionToolsets([app], {signal: new AbortController().signal, checkpoint: async value => {if (value) throw new Error('disk full'); return [];}});
  await assert.rejects(sets.context().call('load_toolset', {name: 'apps'}), /disk full/);
  assert.equal(sets.pending, false); assert.equal(sets.context().tools.length, 1);
});
for (const provider of ['codex', 'anthropic', 'open']) test(`${provider}: loading stays in one user turn, resumes history and survives service restart`, async t => {
  const directory = await mkdtemp('/tmp/hydra-toolsets-'); const store = await openStore(directory);
  let service, runs = 0;
  t.after(async () => {await service?.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  const adapter = {capabilities: {}, async *run({session, integrations, prompt, system}) {
    runs++;
    if (runs === 1) {
      assert.deepEqual(integrations.tools.map(t => t.name), ['load_toolset']);
      yield {type: 'resume', id: 'preserved-session'};
      await integrations.call('load_toolset', {name: 'apps'});
      yield {type: 'item', id: 'hidden-ready', kind: 'commentary', text: 'READY'};
      yield {type: 'final', text: 'READY'};
    } else {
      assert.equal(session.resumeId, 'preserved-session');
      assert.ok(integrations.tools.some(t => t.name === 'apps_create'));
      assert.match(system, /FRAMEWORK_GUIDE_INCLUDED/); assert.doesNotMatch(prompt, /FRAMEWORK_GUIDE_INCLUDED/);
      if (runs === 2) assert.match(prompt, /Continue the original user task/);
      assert.deepEqual(await integrations.call('apps_create', {}), {created: true});
      yield {type: 'final', text: 'App installed'};
    }
  }};
  const integrations = [{manifest: {id: 'hydra.test', name: 'test', apiVersion: 1, version: '1', capabilities: []}, context: () => app}];
  const open = () => createService(store, {[provider]: adapter}, undefined, undefined, undefined, undefined, integrations);
  service = await open();
  const input = {sessionId: randomUUID(), id: randomUUID(), provider, model: provider === 'open' ? 'test' : '', folders: [], prompt: 'Build my app'};
  async function wait(id) {for (let n = 0; n < 200; n++) {const turn = await store.get(turns, id); if (turn.status !== 'running') return turn; await new Promise(r => setTimeout(r, 10));} throw new Error('Timeout');}
  await service.create(input);
  const first = await wait(input.id); assert.equal(first.status, 'completed', first.error); assert.equal(first.final, 'App installed');
  assert.equal((await store.listTurns(input.sessionId)).length, 1);
  assert.ok(!(await store.listWork(input.id)).some(item => item.text === 'READY'));
  assert.equal(runs, 2);
  await service.close(); service = await open();
  const followup = {...input, id: randomUUID(), prompt: 'Continue'};
  await service.create(followup); assert.equal((await wait(followup.id)).final, 'App installed'); assert.equal(runs, 3);
});
test('cancellation after loading prevents the automatic continuation', async t => {
  const directory = await mkdtemp('/tmp/hydra-toolset-cancel-'), store = await openStore(directory);
  let service, runs = 0;
  t.after(async () => {await service?.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  const adapter = {capabilities: {}, async *run({session, integrations}) {
    runs++; yield {type: 'resume', id: 'retained'};
    await integrations.call('load_toolset', {name: 'apps'});
    service.cancel(session.id);
    yield {type: 'final', text: 'READY'};
  }};
  service = await createService(store, {codex: adapter}, undefined, undefined, undefined, undefined, [{manifest: {id: 'hydra.test', name: 'test', apiVersion: 1, version: '1', capabilities: []}, context: () => app}]);
  const input = {sessionId: randomUUID(), id: randomUUID(), provider: 'codex', model: '', folders: [], prompt: 'Build'};
  await service.create(input);
  let turn;
  for (let n = 0; n < 200; n++) {turn = await store.get(turns, input.id); if (turn.status !== 'running') break; await new Promise(r => setTimeout(r, 10));}
  assert.equal(turn.status, 'cancelled'); assert.equal(runs, 1);
  assert.deepEqual(await store.checkpoint(input.sessionId + '-toolsets'), ['apps']);
});

test('workspace grants restart the same provider with native access and survive later turns', async t => {
  const directory = await mkdtemp('/tmp/hydra-workspace-grant-'), store = await openStore(directory);
  let service, runs = 0, granted = false, pending = false;
  t.after(async () => {await service?.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  const context = {...app, async call() {granted = true; pending = true; return {directory};},
    get restartRequested() {return pending;}, acknowledgeWorkspace() {pending = false;}, workspaceFolders: async () => granted ? [directory] : []};
  const adapter = {capabilities: {}, async *run({session, integrations, cwd}) {
    runs++; yield {type: 'resume', id: 'workspace-session'};
    if (runs === 1) await integrations.call('load_toolset', {name: 'apps'});
    else if (runs === 2) {await integrations.call('apps_create', {}); assert.equal(integrations.restartRequested, true);}
    else {assert.notEqual(cwd, directory); assert.equal(session.folders[0], cwd); assert.ok(session.folders.includes(directory)); assert.equal(session.managedWorkspace, true);}
    yield {type: 'final', text: runs < 3 ? 'READY' : 'Edited natively'};
  }};
  service = await createService(store, {codex: adapter}, undefined, undefined, undefined, undefined, [{manifest: {id: 'hydra.test', name: 'test', apiVersion: 1, version: '1', capabilities: []}, context: () => context}]);
  const input = {sessionId: randomUUID(), id: randomUUID(), provider: 'codex', model: '', folders: [], prompt: 'Create and edit'};
  await service.create(input);
  let turn;
  for (let n = 0; n < 200; n++) {turn = await store.get(turns, input.id); if (turn.status !== 'running') break; await new Promise(r => setTimeout(r, 10));}
  assert.equal(turn.status, 'completed', turn.error); assert.equal(runs, 3); assert.equal(turn.final, 'Edited natively');
});
