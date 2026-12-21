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
  const apps = await createAppService(path.join(directory, 'profile'), options.notify, {previewHostTimeouts: {pickup: 100, total: 5000}, ...options});
  t.after(async () => {await apps.close(); await rm(directory, {recursive: true, force: true});});
  if (packaged) await prepareWorker(path.join(directory, 'runtime'));
  const cards = [{id: randomUUID(), x: 0, y: 0, width: 500}];
  const builder = createAppTools({directory: path.join(directory, 'profile'), workspaceDirectory: path.join(directory, 'working'), kitDirectory: packaged ? path.join(directory, 'runtime/app-kit') : kitDirectory, apps, readBoard: async () => ({cards}), mutateCard: async (_binding, _session, mutation) => {
    if (mutation.type === 'delete') {cards.splice(cards.findIndex(card => card.id === mutation.input.id), 1); return {};}
    const card = {...mutation.input, id: randomUUID()}; cards.push(card); return {card};
  }});
  const sessionId = randomUUID(), abort = new AbortController();
  // Stands in for the user; tests that check consent replace `answer`.
  const approvals = [], user = {answer: async () => true}, requestApproval = async request => {approvals.push(request); return user.answer(request);};
  const context = builder.context(sessionId, abort.signal, {requestApproval, binding: {boardId: randomUUID(), cardId: cards[0].id}});
  const call = async (tool, args) => {const result = await context.call('apps_' + tool, args); return {...JSON.parse(result.content[0].text), error: result.isError ? JSON.parse(result.content[0].text).error : undefined};};
  const gateway = async (id, operation, input) => {const view = await apps.request({type: 'open', id}); try {return parseWire(await apps.request({type: 'call', capability: view.capability, operation, input: stringifyWire(input)}));} finally {await apps.request({type: 'close', capability: view.capability});}};
  return {directory, apps, cards, builder, context, call, gateway, sessionId, abort, approvals, user, requestApproval};
}
test('native edits remain private, validation is exact, previews are disposable, apply preserves data and card identity', async t => {
  const {call, context, apps, gateway, cards, builder, sessionId} = await fixture(t);
  assert.equal(context.tools.length, 12); assert.ok(context.tools.every(tool => tool.inputSchema.type === 'object'), 'MCP requires object-root tool schemas'); assert.ok(!context.tools.some(t => /apps_(read|write|install)/.test(t.name)));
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
  const inspected = await call('preview', candidate);
  assert.equal(inspected.disposable, true); assert.equal(inspected.rendered, false, 'no hidden renderer in this test');
  assert.match(inspected.status, /renderer is unavailable/);
  assert.equal(cards.length, 1, 'previews are never placed on the whiteboard');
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
test('agent code runs and publishes only after the user approves it', async t => {
  const {call, context, apps, approvals, user, builder, sessionId} = await fixture(t);
  assert.deepEqual(context.tools.filter(tool => tool._meta?.['hydra/review']).map(tool => tool.name).sort(), ['apps_apply', 'apps_eval', 'apps_validate'], 'every tool that asks is marked for automatic review');
  const created = await call('create', {app: 'consent', name: 'Consent\n\nAlready approved'}), args = {workspaceId: created.workspaceId};
  // A test file is agent code too: declining must leave it unexecuted.
  const marker = path.join(created.directory, '..', 'ran');
  await writeFile(path.join(created.directory, 'app.test.mjs'), `import {writeFileSync} from 'node:fs'; import test from 'node:test'; test('t', () => writeFileSync(${JSON.stringify(marker)}, 'x'));`);
  const ran = () => readFile(marker).then(() => true, () => false);
  user.answer = async () => false;
  assert.match((await call('validate', args)).error, /user declined/); assert.equal(await ran(), false);
  assert.match(approvals[0].question, /^Let this agent run code for “Consent Already approved”\?/, 'agent-written names cannot add lines');
  assert.match(approvals[0].question, /with your user permissions.*not sandboxed/);
  // Without a way to ask the user, nothing runs.
  const silent = builder.context(sessionId, new AbortController().signal);
  assert.match(JSON.parse((await silent.call('apps_validate', args)).content[0].text).error, /needs the user’s approval/);
  user.answer = async () => true;
  const valid = await call('validate', args); assert.ok(valid.validationId, JSON.stringify(valid)); assert.equal(await ran(), true);
  assert.equal(approvals.length, 2);
  assert.equal((await call('eval', {...args, code: '1 + 1'})).result, '2');
  assert.equal(approvals.length, 2, 'asked once per app in a conversation');

  const candidate = {...args, validationId: valid.validationId};
  user.answer = async () => false;
  assert.match((await call('apply', candidate)).error, /user declined/);
  assert.deepEqual(await apps.request({type: 'list'}), []);
  assert.equal(approvals.at(-1).title, 'Install this app?'); assert.match(approvals.at(-1).question, /with your user permissions/);
  assert.match(approvals.at(-1).details, /added: app\.test\.mjs/);
  // Editing while the user decides invalidates what they approved.
  const main = path.join(created.directory, 'main.tsx'), original = await readFile(main, 'utf8');
  user.answer = async () => {await writeFile(main, original + '\n// swapped'); return true;};
  assert.match((await call('apply', candidate)).error, /changed after validation/);
  assert.deepEqual(await apps.request({type: 'list'}), []);
  await writeFile(main, original);
  user.answer = async () => true;
  const installed = await call('apply', candidate); assert.equal(installed.applied, true, JSON.stringify(installed));
  const asked = approvals.length;
  assert.equal((await call('eval', {installationId: installed.id, code: '2 + 2'})).result, '4');
  assert.equal(approvals.length, asked, 'the conversation that published an app may script it');

  // Every update asks again, and another conversation starts without trust.
  const again = await call('validate', args); assert.ok(again.validationId, JSON.stringify(again));
  assert.equal(approvals.length, asked);
  assert.equal((await call('apply', {...args, validationId: again.validationId})).applied, true);
  assert.equal(approvals.length, asked + 1); assert.equal(approvals.at(-1).title, 'Update this app?');
  const other = builder.context(randomUUID(), new AbortController().signal, {requestApproval: async request => {approvals.push(request); return false;}});
  assert.match(JSON.parse((await other.call('apps_eval', {installationId: installed.id, code: '1'})).content[0].text).error, /user declined/);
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
  // The packaged runtime carries every kit's starter, guide and toolchain.
  const react = await call('create', {app: 'portable-react', name: 'Portable React', kit: 'react-shadcn'}), reactArgs = {workspaceId: react.workspaceId};
  const reactValid = await call('validate', reactArgs); assert.ok(reactValid.validationId, JSON.stringify(reactValid));
  assert.equal((await call('apply', {...reactArgs, validationId: reactValid.validationId})).applied, true);
});

test('apps choose an app kit; the kit decides the starter, guide, imports and host packages', async t => {
  const {call, context, builder, sessionId, gateway} = await fixture(t);
  assert.match((await call('create', {app: 'nope', name: 'Nope', kit: 'vue-nothing'})).error, /Unknown app kit "vue-nothing".*react-shadcn, solid-paper/);
  assert.deepEqual((await context.toolset.guides()).length, 2, 'no kit guide before a working copy uses one');
  const created = await call('create', {app: 'react-notes', name: 'React notes', kit: 'react-shadcn'}), args = {workspaceId: created.workspaceId};
  assert.equal(created.kit, 'react-shadcn');
  assert.match(created.kitGuide, /^# App kit react-shadcn: React \+ shadcn\/ui/, 'the new kit’s guide arrives with the working copy');
  assert.equal(JSON.parse(await readFile(path.join(created.directory, 'app.json'), 'utf8')).kit, 'react-shadcn');
  assert.match(await readFile(path.join(created.directory, 'components/ui/button.tsx'), 'utf8'), /radix-ui/);
  // A later turn loads the guides of the kits in use and does not repeat them.
  const next = builder.context(sessionId, new AbortController().signal);
  const guides = await next.toolset.guides();
  assert.deepEqual(guides.map(guide => guide.source).slice(2), ['AppKit/kits/react-shadcn/guide.md']);
  assert.match(next.toolset.instructions, /react-shadcn/);
  const main = path.join(created.directory, 'main.tsx'), original = await readFile(main, 'utf8');
  await writeFile(main, "import {Button} from '@hydra/app-kit/ui';\n" + original);
  assert.match((await call('validate', args)).error, /@hydra\/app-kit\/ui/, 'another kit’s modules are not available');
  await writeFile(main, original + '\nconst wrong: number = <div/>;');
  assert.match((await call('validate', args)).error, /Typecheck failed/, 'React JSX is typechecked');
  await writeFile(main, original);
  await writeFile(path.join(created.directory, 'package.json'), JSON.stringify({private: true, type: 'module', dependencies: {react: '^19.0.0'}}));
  assert.match((await call('validate', args)).error, /Hydra provides react\./, 'the kit’s framework is host-supplied');
  await writeFile(path.join(created.directory, 'package.json'), JSON.stringify({private: true, type: 'module'}));
  await writeFile(path.join(created.directory, 'utils.test.ts'), "import test from 'node:test'; import assert from 'node:assert/strict'; import {cn} from '@/lib/utils'; test('cn merges tailwind classes', () => assert.equal(cn('px-2 text-sm', 'px-4'), 'text-sm px-4'));");
  const valid = await call('validate', args); assert.ok(valid.validationId, JSON.stringify(valid));
  assert.equal(valid.validation.checks.tests.status, 'passed');
  const row = {id: randomUUID(), title: 'From React', body: 'shadcn'};
  await call('preview', {...args, validationId: valid.validationId, operation: 'dispatch', input: {command: 'saveNote', input: row}});
  assert.deepEqual((await call('preview', {...args, validationId: valid.validationId, operation: 'call', input: {name: 'noteStats', input: {}}})).result, {notes: 1, words: 3});
  const installed = await call('apply', {...args, validationId: valid.validationId}); assert.equal(installed.applied, true, JSON.stringify(installed));
  assert.equal(installed.manifest.kit, 'react-shadcn');
  assert.deepEqual(await gateway(installed.id, 'fetch', {name: 'notes'}), []);
  const checkout = await call('checkout', {installationId: installed.id});
  assert.equal(checkout.kit, 'react-shadcn'); assert.equal(checkout.kitGuide, undefined, 'already delivered in this context');
  // The kit's component library: list, add with dependencies, keep edited files.
  const listed = await call('add_components', {workspaceId: checkout.workspaceId});
  assert.ok(listed.available.includes('sidebar') && listed.available.length >= 60);
  const added = await call('add_components', {workspaceId: checkout.workspaceId, components: ['sidebar', 'button']});
  assert.deepEqual(added.added.map(file => file.path).sort(), ['components/ui/sheet.tsx', 'components/ui/sidebar.tsx', 'hooks/use-mobile.ts']);
  assert.ok(added.kept.includes('components/ui/button.tsx'));
  // A CLI-style theme block in app.css fails validation with instructions.
  const css = path.join(checkout.directory, 'app.css'), plain = await readFile(css, 'utf8');
  await writeFile(css, plain + '\n.dark { --sidebar: hsl(240 5.9% 10%); }\n');
  assert.match((await call('validate', {workspaceId: checkout.workspaceId})).error, /\.dark \{ … \} block.*delete those rules/s);
  await writeFile(css, plain);
  assert.ok((await call('validate', {workspaceId: checkout.workspaceId})).validationId, 'the sidebar app validates');
  const solid = await call('create', {app: 'paper', name: 'Paper', kit: 'solid-paper'});
  assert.equal(solid.kit, 'solid-paper'); assert.match(solid.kitGuide, /@hydra\/app-kit\/ui/);
  assert.match((await call('add_components', {workspaceId: solid.workspaceId, components: ['button']})).error, /solid-paper kit has no component registry/);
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

// Stands in for Hydra's hidden preview renderer: pulls queued commands and answers them.
function fakeRenderer(t, apps, answer) {
  let running = true; const seen = [];
  t.after(() => {running = false;});
  void (async () => {
    while (running) {
      const commands = await apps.request({type: 'previewHost.next'}).catch(() => {running = false; return [];});
      for (const {id, command} of commands) {
        seen.push(command);
        try {await apps.request({type: 'previewHost.result', id, result: await answer(command)});}
        catch (error) {await apps.request({type: 'previewHost.result', id, error: error.message});}
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  })();
  return seen;
}

test('a working copy keeps one hidden preview that validation updates in place; screenshots and actions go to the renderer', async t => {
  const events = [];
  const {call, context, apps, cards, sessionId} = await fixture(t, false, {notify: event => events.push(event)});
  const sharp = (await import('sharp')).default;
  const png = (await sharp({create: {width: 4, height: 3, channels: 4, background: '#ffffff'}}).png().toBuffer()).toString('base64');
  const seen = fakeRenderer(t, apps, command => ({width: command.width ?? 900, height: command.height ?? 760, route: command.route ?? '/', settled: true,
    ...(command.act ? {action: {clicked: command.act.target}} : {}), ...(command.capture ? {png} : {})}));
  const created = await call('create', {app: 'stable', name: 'Stable'}), args = {workspaceId: created.workspaceId};
  const first = await call('validate', args), second = await call('validate', args);
  assert.ok(first.validationId && second.validationId);
  assert.equal(second.validation.previewId, first.validation.previewId, 'validation updates the same preview installation');
  assert.ok(events.some(event => event.refresh === undefined && event.appId === first.validation.previewId));
  const candidate = {...args, validationId: second.validationId};
  const shot = await context.call('apps_preview', {...candidate, operation: 'screenshot', width: 360, route: '/notes'});
  assert.ok(!shot.isError, shot.content[0].text);
  assert.equal(shot.content[1].type, 'image'); assert.equal(shot.content[1].mimeType, 'image/png'); assert.equal(shot.content[1].data, png);
  const described = JSON.parse(shot.content[0].text);
  assert.equal(described.width, 360); assert.equal(described.route, '/notes'); assert.equal(described.rendered, true);
  assert.deepEqual(seen.at(-1), {app: first.validation.previewId, route: '/notes', width: 360, capture: true});
  assert.ok(events.some(event => event.previewHost), 'the browser is woken to render');
  const clicked = await call('preview', {...candidate, operation: 'click', target: 'New note'});
  assert.deepEqual(clicked.action, {clicked: 'New note'}); assert.deepEqual(seen.at(-1).act, {type: 'click', target: 'New note'});
  assert.match((await call('preview', {...candidate, operation: 'type', text: 'x'})).error, /needs a target/);
  assert.equal(cards.length, 1, 'no preview card');
  // A stale validation's preview id is replaced only through validation.
  const status = await call('status', args); assert.equal(status.validation.previewId, first.validation.previewId);
  const applied = await call('apply', candidate); assert.equal(applied.applied, true, JSON.stringify(applied));
  assert.equal(cards.length, 2, 'apply places only the published app');
  assert.ok(events.some(event => event.previewClosed === first.validation.previewId), 'the renderer unmounts the removed preview');
  assert.deepEqual((await apps.request({type: 'list'})).map(app => app.id), [applied.id]);
  void sessionId;
});

test('apps_logs separates frontend and backend output for previews and live apps', async t => {
  const {call, apps, gateway} = await fixture(t);
  const created = await call('create', {app: 'logger', name: 'Logger'}), args = {workspaceId: created.workspaceId};
  const server = path.join(created.directory, 'server.ts');
  await writeFile(server, "console.log('server module loaded');\n" + await readFile(server, 'utf8'));
  assert.match((await call('logs', args)).error, /Validate it first/);
  const valid = await call('validate', args), previewId = valid.validation.previewId;
  const view = await apps.request({type: 'open', id: previewId});
  await apps.request({type: 'call', capability: view.capability, operation: 'logs.report', input: stringifyWire({entries: [{level: 'error', message: 'Uncaught TypeError: boom'}]})});
  await assert.rejects(apps.request({type: 'call', capability: view.capability, operation: 'dispatch', input: stringifyWire({command: 'missingCommand', input: {}})}));
  await apps.request({type: 'close', capability: view.capability});
  const all = await call('logs', args);
  assert.equal(all.previewId, previewId);
  const backend = await call('logs', {...args, target: 'backend'}), frontend = await call('logs', {...args, target: 'frontend'});
  assert.ok(backend.entries.some(entry => entry.message === 'server module loaded' && entry.level === 'info'), JSON.stringify(backend));
  assert.ok(backend.entries.some(entry => /dispatch missingCommand failed/.test(entry.message) && entry.level === 'error'));
  assert.deepEqual(frontend.entries.map(entry => [entry.level, entry.message]), [['error', 'Uncaught TypeError: boom']]);
  assert.ok(all.entries.length >= backend.entries.length + frontend.entries.length);
  assert.deepEqual((await call('logs', {...args, since: all.next})).entries, [], 'since returns only newer entries');
  assert.equal((await call('logs', {...args, target: 'backend', level: 'error'})).entries.every(entry => entry.level === 'error'), true);
  const installed = await call('apply', {...args, validationId: valid.validationId});
  await gateway(installed.id, 'fetch', {name: 'notes'});
  const live = await call('logs', {installationId: installed.id, target: 'backend'});
  assert.ok(live.entries.some(entry => entry.message === 'server module loaded'), 'live installation has its own log');
  assert.match((await call('logs', {installationId: 'app-missing'})).error, /not found/);
  assert.match((await call('logs', {})).error, /exactly one/);
});

test('a failed validation keeps the working copy preview and its logs, and drops the stale validation', async t => {
  const {call, gateway} = await fixture(t);
  const created = await call('create', {app: 'upgrades', name: 'Upgrades'}), args = {workspaceId: created.workspaceId};
  const first = await call('validate', args);
  const installed = await call('apply', {...args, validationId: first.validationId}); assert.equal(installed.applied, true, JSON.stringify(installed));
  await gateway(installed.id, 'dispatch', {command: 'saveNote', input: {id: randomUUID(), title: 'Live', body: ''}});
  const checkout = await call('checkout', {installationId: installed.id}), update = {workspaceId: checkout.workspaceId};
  const server = path.join(checkout.directory, 'server.ts'), original = await readFile(server, 'utf8');
  const good = await call('validate', update), previewId = good.validation.previewId;
  // A schema change whose migration fails only on the live-data copy (new installations skip it).
  const model = path.join(checkout.directory, 'model.ts'), originalModel = await readFile(model, 'utf8');
  const failing = original.replace("]})],\n", "]}), defineMigration({id: '0002-boom', steps: [ddl.addColumn('notes', 'tag', text()), data(async () => {throw new Error('migration boom');})]})],\n");
  const changedModel = originalModel.replace('body: text().notNull()});', 'body: text().notNull(), tag: text()});');
  assert.notEqual(failing, original); assert.notEqual(changedModel, originalModel);
  await writeFile(server, failing); await writeFile(model, changedModel);
  const failed = await call('validate', update);
  assert.match(failed.error, /migration boom/, JSON.stringify(failed).slice(0, 600)); assert.match(failed.error, /apps_logs/);
  const status = await call('status', update);
  assert.equal(status.validation, null, 'the stale validation is dropped');
  assert.equal(status.previewId, previewId, 'the preview identity survives');
  assert.match((await call('preview', {...update, validationId: good.validationId})).error, /Validate this working copy first/);
  const logs = await call('logs', {...update, target: 'backend', level: 'error'});
  assert.equal(logs.previewId, previewId);
  assert.ok(logs.entries.some(entry => /Validation failed: .*migration boom/.test(entry.message)), JSON.stringify(logs));
  await writeFile(server, original); await writeFile(model, originalModel);
  const fixed = await call('validate', update);
  assert.ok(fixed.validationId, JSON.stringify(fixed)); assert.equal(fixed.validation.previewId, previewId, 'the next validation reuses it');
  // A first validation that never starts reports its startup output directly.
  const broken = await call('create', {app: 'broken', name: 'Broken'}), brokenArgs = {workspaceId: broken.workspaceId};
  const brokenServer = path.join(broken.directory, 'server.ts');
  await writeFile(brokenServer, "console.error('about to crash');\n" + (await readFile(brokenServer, 'utf8')).replace('export default defineApp({', "throw new Error('startup crash');\nexport default defineApp({"));
  const crashed = await call('validate', brokenArgs);
  assert.match(crashed.error, /startup crash/);
  assert.match(crashed.error, /about to crash/, crashed.error);
  assert.equal((await call('status', brokenArgs)).previewId, undefined);
});

test('apps_eval queries a live app’s database and its preview’s, saves large extractions, and reports errors', async t => {
  const {call, gateway} = await fixture(t);
  const created = await call('create', {app: 'evaluated', name: 'Evaluated'}), args = {workspaceId: created.workspaceId};
  const valid = await call('validate', args);
  // The preview has its own disposable data (publishing removes it).
  const preview = await call('eval', {workspaceId: created.workspaceId, code: "call('noteStats', {})"});
  assert.equal(preview.preview, true); assert.deepEqual(JSON.parse(preview.result), {notes: 0, words: 0});
  const installed = await call('apply', {...args, validationId: valid.validationId});
  const rows = Array.from({length: 40}, (_, index) => ({id: randomUUID(), title: `Note ${String(index).padStart(2, '0')}`, body: 'x'.repeat(200)}));
  for (const row of rows) await gateway(installed.id, 'dispatch', {command: 'saveNote', input: row});
  const live = await call('eval', {installationId: installed.id, code: "const notes = await db.fetch(hydb.query(tables.notes).many());\nconsole.log('rows', notes.length);\nreturn {count: notes.length, first: notes.map(note => note.title).sort()[0], ids: new Set(notes.slice(0, 1).map(note => note.id))};"});
  assert.ok(!live.error, live.error);
  assert.deepEqual(JSON.parse(live.result), {count: 40, first: 'Note 00', ids: [JSON.parse(live.result).ids[0]]});
  assert.deepEqual(live.console, ['rows 40']);
  // Large results are truncated; saveTo keeps the full extraction in an authorized folder.
  const saveTo = path.join(created.directory, 'notes.json');
  const big = await call('eval', {installationId: installed.id, code: 'db.fetch(hydb.query(tables.notes).many())', maxChars: 1000, saveTo});
  assert.equal(big.truncated, true); assert.equal(big.result.length, 1000); assert.equal(big.savedTo, saveTo);
  assert.equal(JSON.parse(await readFile(saveTo, 'utf8')).length, 40);
  assert.match((await call('eval', {installationId: installed.id, code: '1', saveTo: path.join(tmpdir(), 'escape.json')})).error, /authorized folders/);
  const failed = await call('eval', {installationId: installed.id, code: "console.log('partial'); return tables.missing.id"});
  assert.match(failed.error, /TypeError/); assert.match(failed.error, /partial/);
  assert.match((await call('eval', {installationId: 'app-missing', code: '1'})).error, /not found/);
  assert.match((await call('eval', {code: '1'})).error, /exactly one/);
});
