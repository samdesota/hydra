// End-to-end check of the terminal module through the module registry, without
// a browser: real validation (npm ci, typecheck, tests) and build, a real PTY
// host, and the app service the worker uses. Needs npm access for `npm ci`.
//   node packages/app-kit/tests/terminal-module.mjs
import assert from 'node:assert/strict';
import {access, mkdir, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {parseWire, stringifyWire} from '@438d/hyapp/wire';
import {createAppService} from '../server/service.ts';
import {createModuleRegistry} from '../server/modules.mjs';
import {hostAddress} from '../../../modules/terminal/host-client.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
await mkdir(path.join(root, '.logs'), {recursive: true});
const directory = await mkdtemp(path.join(root, '.logs/terminal-module-'));
const apps = path.join(directory, 'apps');
const exists = file => access(file).then(() => true, () => false);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let service = await createAppService(apps);
const registry = () => createModuleRegistry({directory: apps, kitDirectory: path.join(root, 'packages/app-kit'), apps: service, defaultRegistry: {repo: root, path: 'modules'}, checkInterval: 0});

async function view(id) {
  const opened = await service.request({type: 'open', id});
  const call = (operation, input) => service.request({type: 'call', capability: opened.capability, operation, input: stringifyWire(input ?? null)}).then(parseWire);
  let subscription = 0;
  return {
    fn: (name, input) => call('call', {name, input}),
    // Runs `attach` and collects chunks until `done(text)` or the timeout.
    async attach(input, done, timeout = 15000) {
      const id = ++subscription, chunks = [];
      await call('stream', {subscription: id, name: 'attach', input});
      const text = () => chunks.map(chunk => chunk.data || '').join('');
      const deadline = Date.now() + timeout;
      while (!done(text(), chunks)) {
        if (Date.now() > deadline) throw new Error('Timed out; received: ' + JSON.stringify(text().slice(-400)));
        const batch = await call('subscription.read', {subscription: id});
        chunks.push(...batch.chunks);
        if (batch.done) break;
        await wait(50);
      }
      await call('unsubscribe', {subscription: id});
      return {chunks, text: text()};
    },
    close: () => service.request({type: 'close', capability: opened.capability}),
  };
}

try {
  console.log('Installing the terminal module from', path.join(root, 'modules'));
  let modules = registry();
  await modules.install('terminal');
  let catalog = await modules.catalog();
  const entry = catalog.modules.find(module => module.id === 'terminal');
  assert.equal(entry.job?.error, undefined, entry.job?.error);
  const installationId = entry.installed.installationId;
  console.log('Installed', installationId);

  const terminal = randomUUID();
  let app = await view(installationId);
  const opened = await app.fn('open', {id: terminal, cols: 100, rows: 30});
  assert.equal(opened.running, true);
  const first = app.attach({id: terminal, offset: 0}, text => text.includes('module-ok-42'));
  await wait(300);
  await app.fn('input', {id: terminal, data: 'echo module-ok-$((40+2))\n'});
  const {chunks} = await first;
  assert.equal(chunks[0].type, 'snapshot');
  const offset = chunks.at(-1).next;
  await app.close();

  // Hydra quitting closes the worker's app service; the host keeps the shell.
  await service.close();
  service = await createAppService(apps); modules = registry();
  app = await view(installationId);
  let list = await app.fn('list', {});
  assert.deepEqual(list.map(item => [item.id, item.running]), [[terminal, true]], 'Terminal survives a worker restart');
  const replay = await app.attach({id: terminal, offset: 0}, text => text.includes('module-ok-42'));
  assert.equal(replay.chunks[0].type, 'snapshot');
  await app.fn('input', {id: terminal, data: 'echo resumed\n'});
  const resumed = await app.attach({id: terminal, offset}, text => text.includes('resumed'));
  assert.equal(resumed.chunks[0].offset, offset, 'Reattaching replays from the saved offset');
  await app.close();
  console.log('Survived a worker restart');

  // Updating the module (same host version) keeps terminals running.
  await modules.install('terminal');
  catalog = await modules.catalog();
  assert.equal(catalog.modules.find(module => module.id === 'terminal').job?.error, undefined);
  assert.equal(catalog.modules.find(module => module.id === 'terminal').installed.installationId, installationId);
  app = await view(installationId);
  list = await app.fn('list', {});
  assert.deepEqual(list.map(item => [item.id, item.running]), [[terminal, true]], 'Terminal survives a module update');
  await app.close();
  console.log('Survived a module update');

  // Uninstalling ends the terminals and the host.
  assert.equal(await exists(hostAddress(installationId)), true);
  await modules.remove('terminal');
  for (let attempt = 0; attempt < 40 && await exists(hostAddress(installationId)); attempt++) await wait(50);
  assert.equal(await exists(hostAddress(installationId)), false, 'Uninstall stops the host');
  assert.equal((await modules.catalog()).modules.find(module => module.id === 'terminal').installed, undefined);
  console.log('Uninstall stopped the host. Terminal module check passed.');
} finally {
  await service.close();
  await rm(directory, {recursive: true, force: true});
}
