import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {stringifyWire, parseWire} from '@438d/hyapp/wire';
import {buildApp} from '../tools/build.mjs';
import {APP_CONTRACT} from '../src/contract.ts';
import {createAppService} from '../server/service.ts';
import {createBoardBridge} from '../../whiteboard/server/bridge.ts';
import {boardRpc} from '../../whiteboard/src/bridge.ts';
import {appUrl, appIdFromUrl} from '../src/tabs.ts';
const root = fileURLToPath(new URL('../../../', import.meta.url));
test('installed packages use bound revocable capabilities over the private chunked pipe', async t => {
  await mkdir(path.join(root, '.logs'), {recursive: true});
  const directory = await mkdtemp(path.join(root, '.logs/app-service-'));
  let service;
  t.after(async () => {await service?.close(); await rm(directory, {recursive: true, force: true});});
  const {output} = await buildApp(path.join(root, 'packages/app-kit/starter'));
  service = await createAppService(directory);
  const bridge = createBoardBridge(input => service.request(input), '/apps');
  const rpc = boardRpc({request: (route, body) => bridge({path: route, body})}, '/apps');
  for (const extra of [{}, {consent: false}, {preview: true}]) await assert.rejects(rpc({type: 'install', directory: output, ...extra}), /user permissions/);
  assert.deepEqual(await rpc({type: 'list'}), [], 'nothing installs without consent');
  const a = await rpc({type: 'install', consent: true, directory: output});
  const b = await rpc({type: 'install', consent: true, directory: output});
  assert.equal(appIdFromUrl(appUrl(a.id)), a.id);
  assert.equal(appIdFromUrl('http://127.0.0.1:4310'), undefined);
  const first = await rpc({type: 'open', id: a.id}), second = await rpc({type: 'open', id: b.id});
  assert.ok(first.code.length > 512 * 1024, 'Large bundle crosses native message limit through chunks');
  assert.ok(first.bootstrap.length < 300000, 'Bootstrap fits the isolated document URL');
  const call = async (view, operation, input) => parseWire(await rpc({type: 'call', capability: view.capability, operation, input: stringifyWire(input ?? null)}));
  const row = {id: randomUUID(), title: 'Private to A', body: 'Stored via a gateway'};
  await call(first, 'dispatch', {command: 'saveNote', input: row});
  assert.deepEqual(await call(first, 'fetch', {name: 'notes', id: b.id}), [row], 'Renderer cannot substitute installation identity');
  assert.deepEqual(await call(second, 'fetch', {name: 'notes'}), []);
  await assert.rejects(call(first, 'install', {directory: output}), /Unknown app operation/);
  await assert.rejects(call(first, 'list'), /Unknown app operation/);
  await assert.rejects(call({...first, capability: randomUUID()}, 'fetch', {name: 'notes'}), /expired/);
  const data = Buffer.alloc(800000, 7).toString('base64');
  const asset = await call(first, 'assets.upload', {data, name: '../large.bin', mimeType: 'application/octet-stream'});
  assert.equal((await call(first, 'assets.read', {id: asset.id})).data, data);
  await assert.rejects(call(second, 'assets.read', {id: asset.id}), /not found/);
  await rpc({type: 'close', capability: first.capability});
  await assert.rejects(call(first, 'fetch', {name: 'notes'}), /expired/);
  const reopened = await rpc({type: 'open', id: a.id});
  await rpc({type: 'install', consent: true, id: a.id, directory: output});
  await assert.rejects(call(reopened, 'fetch', {name: 'notes'}), /expired/);
  assert.deepEqual(await call(await rpc({type: 'open', id: a.id}), 'fetch', {name: 'notes'}), [row]);
  await service.close(); service = await createAppService(directory);
  assert.equal((await rpc({type: 'list'})).length, 2);
  assert.deepEqual(await call(await rpc({type: 'open', id: a.id}), 'fetch', {name: 'notes'}), [row]);
});

test('subscriptions push cross-view changes, coalesce idle notifications and revoke on close/update', async t => {
  await mkdir(path.join(root, '.logs'), {recursive: true});
  const directory = await mkdtemp(path.join(root, '.logs/app-push-'));
  const events = [];
  const service = await createAppService(directory, event => {if (event.capability) events.push(event);});
  t.after(async () => {await service.close(); await rm(directory, {recursive: true, force: true});});
  const {output} = await buildApp(path.join(root, 'packages/app-kit/starter'));
  const app = await service.request({type: 'install', consent: true, directory: output});
  const reader = await service.request({type: 'open', id: app.id});
  const writer = await service.request({type: 'open', id: app.id});
  const call = async (view, operation, input) => parseWire(await service.request({type: 'call', capability: view.capability, operation, input: stringifyWire(input)}));
  const waitFor = async condition => {
    for (let i = 0; i < 100 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(condition(), 'gateway notification delivered');
  };
  await assert.rejects(call(reader, 'subscribe', {subscription: 1, name: 'missing'}), /Unknown app read/);
  await call(reader, 'subscribe', {subscription: 1, name: 'notes'});
  await waitFor(() => events.length === 1);
  assert.deepEqual(events.pop(), {capability: reader.capability, subscription: 1});
  assert.deepEqual(await call(reader, 'subscription.read', {subscription: 1}), []);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(events.length, 0, 'idle subscriptions do not poll');
  const row = {id: randomUUID(), title: 'From another view', body: ''};
  await call(writer, 'dispatch', {command: 'saveNote', input: row});
  await waitFor(() => events.length === 1);
  assert.deepEqual(await call(reader, 'subscription.read', {subscription: 1}), [row]);
  await assert.rejects(call(writer, 'subscription.read', {subscription: 1}), /closed/);
  await call(reader, 'unsubscribe', {subscription: 1});
  events.length = 0;
  await call(writer, 'dispatch', {command: 'saveNote', input: {...row, title: 'After unsubscribe'}});
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(events.length, 0);
  await call(reader, 'subscribe', {subscription: 2, name: 'notes'});
  await waitFor(() => events.length === 1);
  await service.request({type: 'close', capability: reader.capability});
  events.length = 0;
  await call(writer, 'dispatch', {command: 'deleteNote', input: {id: row.id}});
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(events.length, 0, 'closing a view unsubscribes its queries');
  await call(writer, 'subscribe', {subscription: 3, name: 'notes'});
  await waitFor(() => events.length === 1);
  await service.request({type: 'install', consent: true, id: app.id, directory: output});
  await assert.rejects(call(writer, 'subscription.read', {subscription: 3}), /expired/);
});

test('failed publication restores the registry and pre-migration data, and journals recover on restart', async t => {
  const {cp, writeFile, access} = await import('node:fs/promises');
  const directory = await mkdtemp(path.join(root, '.logs/app-rollback-'));
  let service = await createAppService(directory);
  t.after(async () => {await service.close(); await rm(directory, {recursive: true, force: true});});
  const built = await buildApp(path.join(root, 'packages/app-kit/starter'));
  const app = await service.request({type: 'install', consent: true, directory: built.output});
  const instance = path.join(directory, 'instances', app.id);
  await writeFile(path.join(instance, 'sentinel'), 'before migration');
  const broken = path.join(directory, 'broken'); await cp(built.output, broken, {recursive: true});
  // Simulate a migration that partially changes persistent state then fails.
  await writeFile(path.join(broken, 'server.mjs'), `import {writeFile} from 'node:fs/promises'; await writeFile(${JSON.stringify(path.join(instance, 'sentinel'))}, 'partial migration'); throw new Error('migration failed');`);
  await assert.rejects(service.request({type: 'install', consent: true, id: app.id, expectedRevision: app.revision, directory: broken}), /migration failed/);
  assert.equal(await readFile(path.join(instance, 'sentinel'), 'utf8'), 'before migration');
  assert.equal((await service.request({type: 'list'}))[0].revision, app.revision);
  await service.request({type: 'open', id: app.id});
  await service.close();
  // Simulate process death after taking the backup but before registry commit.
  const revision = randomUUID(), transactions = path.join(directory, 'transactions');
  await cp(instance, path.join(transactions, revision), {recursive: true});
  await writeFile(path.join(transactions, revision + '.json'), JSON.stringify({id: app.id, revision, hadData: true}));
  await writeFile(path.join(instance, 'sentinel'), 'crashed migration');
  await writeFile(path.join(instance, 'host.lock'), 'dead host');
  service = await createAppService(directory);
  assert.equal(await readFile(path.join(instance, 'sentinel'), 'utf8'), 'before migration');
  await assert.rejects(access(path.join(instance, 'host.lock')));
  assert.equal((await service.request({type: 'list'}))[0].revision, app.revision);
  await service.request({type: 'open', id: app.id});
});

test('streaming functions deliver batches by notify-then-read without holding the request queue', async t => {
  const {cp, writeFile} = await import('node:fs/promises');
  const {streamLimits} = await import('../server/service.ts');
  const directory = await mkdtemp(path.join(root, '.logs/app-stream-'));
  const events = [], aiRequests = [];
  // A fake AI endpoint: the service passes it to every function as ctx.ai.
  const ai = {fetch: async (url, init) => {aiRequests.push({url: String(url), body: JSON.parse(init.body)}); return Response.json({choices: [{message: {content: 'Hydra AI reply'}}]});}};
  const service = await createAppService(directory, event => {if (event.capability) events.push(event);}, {ai});
  t.after(async () => {await service.close(); await rm(directory, {recursive: true, force: true});});
  // Build a private copy: other test files build the shared starter concurrently.
  const kit = path.join(root, 'packages/app-kit'), source = path.join(directory, 'source');
  await cp(path.join(kit, 'starter'), source, {recursive: true, filter: file => !/[\\/](\.hydra|node_modules)$/.test(file)});
  const built = await buildApp(source);
  // Replace the bundle's server with the starter plus streaming functions.
  await writeFile(path.join(built.output, 'server.mjs'), `
import {z} from 'zod';
import definition from ${JSON.stringify(path.join(kit, 'starter/server.ts'))};
import {implementFunctions} from ${JSON.stringify(path.join(kit, 'server/definition.ts'))};
const state = globalThis.streamTest = {aborted: 0, release: undefined};
export default {...definition, functions: implementFunctions({
  count: {input: z.object({n: z.number().int()}), chunk: z.object({i: z.number()}), output: z.object({total: z.number()})},
  wait: {input: z.object({}), chunk: z.string()},
  fail: {input: z.object({}), chunk: z.string()},
  flood: {input: z.object({}), chunk: z.string()},
  ask: {input: z.object({question: z.string()}), chunk: z.string()},
  plain: {input: z.object({}), output: z.string()},
}, {
  async *count(_context, {n}) {for (let i = 0; i < n; i++) {await new Promise(resolve => setTimeout(resolve, 2)); yield {i};} return {total: n};},
  async *wait({signal}) {
    yield 'started';
    await new Promise(resolve => {state.release = resolve; signal.addEventListener('abort', () => {state.aborted++; resolve();}, {once: true});});
    signal.throwIfAborted(); yield 'released';
  },
  async *fail() {yield 'before'; throw new Error('Handler failed');},
  async *flood() {for (let i = 0; i < 1000; i++) {yield 'x'.repeat(100); await new Promise(resolve => setImmediate(resolve));}},
  async *ask({ai}, {question}) {
    const response = await ai.fetch('https://hydra.invalid/v1/chat/completions', {method: 'POST', body: JSON.stringify({model: 'default', messages: [{role: 'user', content: question}]})});
    yield (await response.json()).choices[0].message.content;
  },
  plain() {return 'ok';},
})};`);
  const app = await service.request({type: 'install', consent: true, directory: built.output});
  const view = await service.request({type: 'open', id: app.id});
  const call = async (operation, input, target = view) => parseWire(await service.request({type: 'call', capability: target.capability, operation, input: stringifyWire(input)}));
  const waitFor = async (condition, message = 'condition') => {
    for (let i = 0; i < 400 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(condition(), message);
  };
  // Drain a stream the way the shell does: read once per notification.
  const collect = async subscription => {
    const chunks = [];
    for (;;) {
      await waitFor(() => events.some(event => event.subscription === subscription), 'stream notification');
      events.splice(0, events.length, ...events.filter(event => event.subscription !== subscription));
      const batch = await call('subscription.read', {subscription});
      chunks.push(...batch.chunks);
      if (batch.done) return {...batch, chunks};
    }
  };

  assert.equal(await call('stream', {subscription: 1, name: 'count', input: {n: 3}}), null);
  assert.deepEqual(await collect(1), {chunks: [{i: 0}, {i: 1}, {i: 2}], done: true, result: {total: 3}});
  await assert.rejects(call('subscription.read', {subscription: 1}), /closed/, 'finished streams release their subscription');

  // A running stream does not block other requests on the same service.
  await call('stream', {subscription: 2, name: 'wait', input: {}});
  await waitFor(() => globalThis.streamTest?.release, 'handler running');
  const row = {id: randomUUID(), title: 'While streaming', body: ''};
  await call('dispatch', {command: 'saveNote', input: row});
  assert.deepEqual(await call('fetch', {name: 'notes'}), [row]);
  assert.equal(await call('call', {name: 'plain', input: {}}), 'ok');
  globalThis.streamTest.release();
  assert.deepEqual((await collect(2)).chunks, ['started', 'released']);

  // Unsubscribing and closing the view both abort the handler.
  await call('stream', {subscription: 3, name: 'wait', input: {}});
  await waitFor(() => events.some(event => event.subscription === 3));
  await call('unsubscribe', {subscription: 3});
  await waitFor(() => globalThis.streamTest.aborted === 1, 'unsubscribe aborts');
  const other = await service.request({type: 'open', id: app.id});
  await call('stream', {subscription: 1, name: 'wait', input: {}}, other);
  await waitFor(() => events.some(event => event.capability === other.capability));
  await service.request({type: 'close', capability: other.capability});
  await waitFor(() => globalThis.streamTest.aborted === 2, 'closing the view aborts');

  // Validation happens before anything runs; handler errors end the stream.
  await assert.rejects(call('stream', {subscription: 4, name: 'missing', input: {}}), /Unknown app function/);
  await assert.rejects(call('stream', {subscription: 4, name: 'plain', input: {}}), /not a streaming function/);
  await assert.rejects(call('stream', {subscription: 4, name: 'count', input: {n: 'x'}}), /Invalid input for count/);
  await assert.rejects(call('call', {name: 'count', input: {n: 1}}), /is a streaming function/);
  await call('stream', {subscription: 4, name: 'fail', input: {}});
  assert.deepEqual(await collect(4), {chunks: ['before'], done: true, error: 'Handler failed'});

  // Functions reach Hydra's AI endpoint through ctx.ai.
  await call('stream', {subscription: 5, name: 'ask', input: {question: 'Hello?'}});
  assert.deepEqual((await collect(5)).chunks, ['Hydra AI reply']);
  assert.equal(aiRequests[0].body.messages[0].content, 'Hello?');

  // Limits: concurrent streams per view, and unread output.
  for (let i = 10; i < 10 + streamLimits.perView; i++) await call('stream', {subscription: i, name: 'wait', input: {}});
  await assert.rejects(call('stream', {subscription: 99, name: 'wait', input: {}}), /Too many running streams/);
  for (let i = 10; i < 10 + streamLimits.perView; i++) await call('unsubscribe', {subscription: i});
  const previous = streamLimits.bufferBytes; streamLimits.bufferBytes = 2000;
  try {
    await call('stream', {subscription: 6, name: 'flood', input: {}});
    await new Promise(resolve => setTimeout(resolve, 100));
    const batch = await call('subscription.read', {subscription: 6});
    assert.equal(batch.done, true);
    assert.match(batch.error, /not being read/);
    assert.ok(batch.chunks.length < 25);
  } finally {streamLimits.bufferBytes = previous;}
});

test('apps run Hydra’s current bootstrap; packages from before versioning are stamped on first launch', async t => {
  await mkdir(path.join(root, '.logs'), {recursive: true});
  const directory = await mkdtemp(path.join(root, '.logs/app-bootstrap-'));
  const services = [];
  t.after(async () => {for (const service of services) await service.close(); await rm(directory, {recursive: true, force: true});});
  const {output} = await buildApp(path.join(root, 'packages/app-kit/starter'));
  assert.deepEqual(JSON.parse(await readFile(path.join(output, 'runtime.json'), 'utf8')), {contract: APP_CONTRACT}, 'new bundles record their contract');
  // Bundles as earlier Hydra versions built them: their own bootstrap, no runtime.json.
  const variant = async (name, runtime) => {
    const copy = path.join(directory, name); await cp(output, copy, {recursive: true});
    await writeFile(path.join(copy, 'bootstrap.js'), `/* ${name} package bootstrap */`);
    if (runtime) await writeFile(path.join(copy, 'runtime.json'), JSON.stringify(runtime)); else await rm(path.join(copy, 'runtime.json'));
    return copy;
  };
  const legacy = await variant('legacy'), current = await variant('current', {contract: APP_CONTRACT}), other = await variant('other', {contract: APP_CONTRACT + 1});
  let failing = false;
  const service = await createAppService(path.join(directory, 'profile'), () => {}, {bootstrap: async () => {if (failing) throw new Error('kit/bootstrap.js missing'); return '/* host bootstrap */';}});
  services.push(service);
  const install = async bundle => (await service.request({type: 'install', consent: true, directory: bundle})).id;
  const opened = async id => {const view = await service.request({type: 'open', id}); await service.request({type: 'close', capability: view.capability}); return view.bootstrap;};
  const legacyId = await install(legacy), currentId = await install(current), otherId = await install(other);
  assert.equal(await opened(legacyId), '/* host bootstrap */', 'a legacy app is upgraded on launch');
  assert.equal(await opened(currentId), '/* host bootstrap */');
  assert.equal(await opened(otherId), '/* other package bootstrap */', 'a package with another contract keeps its own');
  const runtimes = await Promise.all((await readdir(path.join(directory, 'profile/packages'))).map(async revision => JSON.parse(await readFile(path.join(directory, 'profile/packages', revision, 'runtime.json'), 'utf8')).contract));
  assert.deepEqual(runtimes.sort(), [APP_CONTRACT, APP_CONTRACT, APP_CONTRACT + 1], 'the legacy package was stamped with contract 1');
  const notes = service.logs(legacyId, {target: 'frontend'}).entries;
  assert.equal(notes.length, 1); assert.match(notes[0].message, /published before Hydra versioned its app bootstrap/);
  assert.equal(await opened(legacyId), '/* host bootstrap */'); assert.equal(service.logs(legacyId, {target: 'frontend'}).entries.length, 1, 'stamped once');
  failing = true;
  assert.equal(await opened(currentId), '/* current package bootstrap */', 'falls back to the package copy if Hydra’s is unavailable');
  assert.match(service.logs(currentId, {level: 'error'}).entries[0].message, /bootstrap is unavailable/);
  // Without a host bootstrap (older workers, tests), apps run their own copy.
  await service.close(); services.length = 0;
  const plain = await createAppService(path.join(directory, 'profile')); services.push(plain);
  const view = await plain.request({type: 'open', id: legacyId});
  assert.equal(view.bootstrap, '/* legacy package bootstrap */');
});
