import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, symlink, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {createAppTools} from '../server/agent-tools.mjs';
import {prepareWorker} from '../../agents/tools/build.mjs';
import {createAppService} from '../server/service.ts';
import {parseWire, stringifyWire} from '@438d/hyapp/wire';
const kitDirectory = fileURLToPath(new URL('..', import.meta.url));
async function fixture(t, packaged = false, options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'app-workspaces-'));
  const apps = await createAppService(path.join(directory, 'profile'), undefined, options);
  t.after(async () => {await apps.close(); await rm(directory, {recursive: true, force: true});});
  if (packaged) await prepareWorker(path.join(directory, 'runtime'));
  const cards = [{id: randomUUID(), x: 0, y: 0, width: 500}];
  const builder = createAppTools({directory: path.join(directory, 'profile'), workspaceDirectory: path.join(directory, 'working'), kitDirectory: packaged ? path.join(directory, 'runtime/app-kit') : kitDirectory, apps, readBoard: async () => ({cards}), mutateCard: async (_binding, _session, mutation) => {
    if (mutation.type === 'delete') {cards.splice(cards.findIndex(card => card.id === mutation.input.id), 1); return {};}
    const card = {...mutation.input, id: randomUUID()}; cards.push(card); return {card};
  }});
  const sessionId = randomUUID(), abort = new AbortController();
  const context = builder.context(sessionId, abort.signal, {binding: {boardId: randomUUID(), cardId: cards[0].id}});
  const call = async (tool, args) => {const result = await context.call('apps_' + tool, args); return {...JSON.parse(result.content[0].text), error: result.isError ? JSON.parse(result.content[0].text).error : undefined};};
  const gateway = async (id, operation, input) => {const view = await apps.request({type: 'open', id}); try {return parseWire(await apps.request({type: 'call', capability: view.capability, operation, input: stringifyWire(input)}));} finally {await apps.request({type: 'close', capability: view.capability});}};
  return {directory, apps, cards, builder, context, call, gateway, sessionId, abort};
}
test('native edits remain private, validation is exact, previews are disposable, apply preserves data and card identity', async t => {
  const {call, context, apps, gateway, cards, builder, sessionId} = await fixture(t);
  assert.equal(context.tools.length, 9); assert.ok(context.tools.every(tool => tool.inputSchema.type === 'object'), 'MCP requires object-root tool schemas'); assert.ok(!context.tools.some(t => /apps_(read|write|install)/.test(t.name)));
  const created = await call('create', {app: 'todos', name: 'Tasks'}), args = {workspaceId: created.workspaceId};
  assert.ok(created.restartRequired); assert.deepEqual(await context.workspaceFolders(), [created.directory]);
  assert.equal(context.restartRequested, true); context.acknowledgeWorkspace(); assert.equal(context.restartRequested, false);
  const main = path.join(created.directory, 'main.tsx'), original = await readFile(main, 'utf8');
  await writeFile(main, original + '\nconst bad: number = "wrong";');
  assert.match((await call('validate', args)).error, /Typecheck failed/);
  await writeFile(main, original);
  await writeFile(path.join(created.directory, 'app.test.ts'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('app invariant', () => assert.equal(2 + 2, 4));");
  const valid = await call('validate', args); assert.ok(valid.validationId, JSON.stringify(valid)); assert.equal(valid.validation.checks.tests.status, 'passed');
  assert.deepEqual(await apps.request({type: 'list'}), [], 'validation does not install a live app');
  const candidate = {...args, validationId: valid.validationId};
  assert.equal((await call('preview', candidate)).disposable, true);
  const row = {id: randomUUID(), title: 'Preview only', body: ''};
  assert.ok(!(await call('preview', {...candidate, operation: 'dispatch', input: {command: 'saveNote', input: row}})).error);
  await writeFile(main, original + '\n// later edit');
  assert.match((await call('apply', candidate)).error, /changed after validation/);
  await writeFile(main, original);
  const installed = await call('apply', candidate); assert.equal(installed.applied, true, JSON.stringify(installed));
  assert.deepEqual(await gateway(installed.id, 'fetch', {name: 'notes'}), [], 'preview mutations are not promoted');
  assert.equal(cards.length, 2);
  await gateway(installed.id, 'dispatch', {command: 'saveNote', input: {...row, title: 'Live data'}});
  const checkout = await call('checkout', {installationId: installed.id});
  assert.equal(checkout.baseRevision, installed.revision);
  assert.equal(await readFile(path.join(checkout.directory, 'main.tsx'), 'utf8'), original);
  const updateArgs = {workspaceId: checkout.workspaceId};
  await writeFile(path.join(checkout.directory, 'main.tsx'), original + '\n// upgraded');
  const upgrade = await call('validate', updateArgs); assert.ok(upgrade.validationId, JSON.stringify(upgrade));
  assert.equal(upgrade.validation.upgradeStartup, 'passed');
  const upgradeCandidate = {...updateArgs, validationId: upgrade.validationId};
  const copy = await call('preview', {...upgradeCandidate, operation: 'fetch', input: {name: 'notes'}});
  assert.equal(copy.result[0].title, 'Live data');
  await gateway(installed.id, 'dispatch', {command: 'saveNote', input: {...row, title: 'Changed after snapshot'}});
  const updated = await call('apply', upgradeCandidate); assert.equal(updated.id, installed.id, JSON.stringify(updated));
  assert.equal(cards.length, 2); assert.equal((await gateway(installed.id, 'fetch', {name: 'notes'}))[0].title, 'Changed after snapshot');
  assert.match((await call('validate', args)).error, /changed since checkout/, 'concurrent stale copies cannot replace newer code');
  const restored = builder.context(sessionId, new AbortController().signal);
  assert.equal((await restored.workspaceFolders()).length, 2, 'workspaces survive context restart');
  const other = builder.context(randomUUID(), new AbortController().signal);
  assert.equal((await other.call('apps_status', args)).isError, true);
  assert.equal((await call('discard', updateArgs)).discarded, true);
  assert.equal((await apps.request({type: 'list'})).length, 1, 'discard never removes installed app');
});
test('source links and failing tests are rejected before publication', async t => {
  const {call} = await fixture(t);
  const copy = await call('create', {app: 'safe', name: 'Safe'}), args = {workspaceId: copy.workspaceId};
  await symlink('/tmp', path.join(copy.directory, 'escape'));
  assert.match((await call('validate', args)).error, /symlinks/);
  await rm(path.join(copy.directory, 'escape'));
  await writeFile(path.join(copy.directory, 'failure.test.mjs'), "import test from 'node:test'; test('failure', () => {throw new Error('expected failure')});");
  assert.match((await call('validate', args)).error, /App tests failed/);
  await writeFile(path.join(copy.directory, 'failure.test.mjs'), "import {writeFile} from 'node:fs/promises'; await writeFile('test-created.txt', 'unexpected source mutation');");
  assert.match((await call('validate', args)).error, /modified the frozen source/);
});
test('bundled worker validates and applies outside the repository', async t => {
  const {call, context} = await fixture(t, true);
  const guides = await context.toolset.guides();
  assert.equal(guides.length, 2);
  assert.match(guides[0].content, /SolidJS/);
  assert.match(guides[1].content, /# Schemas and typed queries/);
  const copy = await call('create', {app: 'portable', name: 'Portable'}), args = {workspaceId: copy.workspaceId};
  const valid = await call('validate', args); assert.ok(valid.validationId, JSON.stringify(valid));
  const applied = await call('apply', {...args, validationId: valid.validationId}); assert.equal(applied.applied, true, JSON.stringify(applied));
});

test('agent sets an app image only from authorized working folders', async t => {
  const {call, directory, apps} = await fixture(t);
  const copy = await call('create', {app: 'icon', name: 'Icon app'}), args = {workspaceId: copy.workspaceId};
  const valid = await call('validate', args), installed = await call('apply', {...args, validationId: valid.validationId});
  const sharp = (await import('sharp')).default;
  const bytes = await sharp({create: {width: 32, height: 32, channels: 4, background: '#3366aa'}}).png().toBuffer();
  const imageFile = path.join(copy.directory, 'icon.png'); await writeFile(imageFile, bytes);
  const result = await call('update', {installationId: installed.id, name: 'Renamed by agent', icon: {type: 'image', imageFile}});
  assert.equal(result.manifest.name, 'Renamed by agent'); assert.equal(result.icon.type, 'image');
  assert.equal((await apps.request({type: 'list'}))[0].icon.src, result.icon.src);
  const outside = path.join(directory, 'outside.png'); await writeFile(outside, bytes);
  await symlink(outside, path.join(copy.directory, 'linked.png'));
  assert.match((await call('update', {installationId: installed.id, icon: {type: 'image', imageFile: outside}})).error, /authorized folders/);
  assert.match((await call('update', {installationId: installed.id, icon: {type: 'image', imageFile: path.join(copy.directory, 'linked.png')}})).error, /authorized folders/);
});

test('an app streams Hydra AI output from a server function, typechecked and previewed by the agent', async t => {
  const requests = [];
  // Fake OpenAI-compatible endpoint standing in for Hydra's model client.
  const ai = {fetch: async (url, init) => {
    requests.push({url: String(url), body: JSON.parse(init.body)});
    const events = ['Hel', 'lo'].map(content => `data: ${JSON.stringify({choices: [{index: 0, delta: {content}}]})}\n\n`).join('') + 'data: [DONE]\n\n';
    return new Response(events, {headers: {'content-type': 'text/event-stream'}});
  }};
  const {call} = await fixture(t, false, {ai});
  const created = await call('create', {app: 'asker', name: 'Asker'}), args = {workspaceId: created.workspaceId};
  const model = path.join(created.directory, 'model.ts'), server = path.join(created.directory, 'server.ts');
  await writeFile(model, (await readFile(model, 'utf8')).replace('export const functions = defineFunctions({', `export const functions = defineFunctions({
  ask: {input: z.object({question: z.string()}), chunk: z.string(), output: z.object({parts: z.number()})},`));
  await writeFile(server, (await readFile(server, 'utf8')).replace('functions: implementFunctions(functions, {', `functions: implementFunctions(functions, {
    async *ask({ai, signal}, {question}) {
      const response = await ai.fetch('https://hydra.invalid/v1/chat/completions', {method: 'POST', signal, headers: {'content-type': 'application/json'},
        body: JSON.stringify({model: 'default', stream: true, messages: [{role: 'user', content: question}]})});
      let parts = 0;
      for (const line of (await response.text()).split('\\n')) {
        if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
        const content: string | undefined = JSON.parse(line.slice(6)).choices[0]?.delta?.content;
        if (content) {parts++; yield content;}
      }
      return {parts};
    },`));
  const valid = await call('validate', args); assert.ok(valid.validationId, JSON.stringify(valid));
  const streamed = await call('preview', {...args, validationId: valid.validationId, operation: 'stream', input: {name: 'ask', input: {question: 'Greet me'}}});
  assert.deepEqual(streamed.chunks, ['Hel', 'lo'], JSON.stringify(streamed));
  assert.deepEqual(streamed.result, {parts: 2});
  assert.equal(requests[0].body.model, 'default');
  assert.equal(requests[0].body.messages[0].content, 'Greet me');
});
