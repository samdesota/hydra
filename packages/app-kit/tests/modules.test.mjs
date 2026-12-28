import test from 'node:test';
import assert from 'node:assert/strict';
import {access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildApp} from '../tools/build.mjs';
import {createAppService} from '../server/service.ts';
import {createModuleRegistry, registryIndexSchema} from '../server/modules.mjs';
import {contributionRouteFor, manifestSchema} from '../src/protocol.ts';
import {appUrl, parseAppUrl} from '../src/tabs.ts';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const exists = file => access(file).then(() => true, () => false);

test('manifests declare launcher and whiteboard contributions with fresh-id routes', () => {
  const base = {format: 1, id: 'terminal', name: 'Terminal', version: '1.0.0', frontend: 'main.tsx', server: 'server.ts'};
  const manifest = manifestSchema.parse({...base, contributes: {launcher: [{id: 'new', title: 'New terminal', route: '/t/{uuid}'}], boardMenu: [{id: 'new', title: 'Terminal', route: '/t/{uuid}', width: 720, height: 440}]}});
  const route = contributionRouteFor(manifest.contributes.launcher[0].route);
  assert.match(route, /^\/t\/[0-9a-f-]{36}$/);
  assert.notEqual(route, contributionRouteFor(manifest.contributes.launcher[0].route));
  assert.equal(parseAppUrl(appUrl('app-x', route)).route, route);
  for (const contributes of [{launcher: [{id: 'x', title: 'X', route: '//evil.example'}]}, {launcher: [{id: 'x', title: 'X', route: 'relative'}]}, {toolbar: []}, {boardMenu: [{id: 'x', title: 'X', route: '/', width: 10}]}])
    assert.equal(manifestSchema.safeParse({...base, contributes}).success, false, JSON.stringify(contributes));
  // Manifests without contributions remain valid.
  assert.equal(manifestSchema.safeParse(base).success, true);
});

test('the repository registry lists the terminal module', async () => {
  const index = registryIndexSchema.parse(JSON.parse(await readFile(path.join(root, 'modules/index.json'), 'utf8')));
  const terminal = index.modules.find(entry => entry.id === 'terminal');
  assert.ok(terminal);
  const manifest = manifestSchema.parse(JSON.parse(await readFile(path.join(root, 'modules', terminal.path, 'app.json'), 'utf8')));
  assert.equal(manifest.id, 'terminal');
  assert.ok(manifest.contributes?.launcher?.length && manifest.contributes?.boardMenu?.length);
});

test('modules install from a registry folder, update in place and uninstall with their hook', async t => {
  await mkdir(path.join(root, '.logs'), {recursive: true});
  const directory = await mkdtemp(path.join(root, '.logs/modules-'));
  const repo = path.join(directory, 'repo'), source = path.join(repo, 'registry/notes');
  const marker = path.join(directory, 'uninstalled');
  let service;
  t.after(async () => {await service?.close(); await rm(directory, {recursive: true, force: true});});
  await cp(path.join(root, 'packages/app-kit/starter'), source, {recursive: true, filter: value => path.basename(value) !== '.hydra'});
  const manifest = {...JSON.parse(await readFile(path.join(source, 'app.json'), 'utf8')), id: 'notes', name: 'Notes', description: 'Test module',
    contributes: {launcher: [{id: 'new', title: 'New note', route: '/new'}]}};
  await writeFile(path.join(source, 'app.json'), JSON.stringify(manifest));
  const server = await readFile(path.join(source, 'server.ts'), 'utf8');
  await writeFile(path.join(source, 'server.ts'), server.replace('assets: {authorize:', `uninstall: async () => {const {writeFile} = await import('node:fs/promises'); await writeFile(${JSON.stringify(marker)}, 'removed');},\n  assets: {authorize:`));
  await writeFile(path.join(repo, 'registry/index.json'), JSON.stringify({format: 1, modules: [{id: 'notes', path: 'notes'}]}));

  service = await createAppService(path.join(directory, 'apps'));
  const events = [];
  // Validation (npm ci, typecheck, tests) is the app-kit's own, tested elsewhere.
  const registry = createModuleRegistry({directory: path.join(directory, 'apps'), apps: service, defaultRegistry: {repo, path: 'registry'},
    build: frozen => buildApp(frozen), notify: event => events.push(event), checkInterval: 0});

  let catalog = await registry.request('/modules');
  assert.equal(catalog.error, undefined);
  assert.deepEqual(catalog.modules.map(({id, name, version, installed}) => ({id, name, version, installed})), [{id: 'notes', name: 'Notes', version: '1.0.0', installed: undefined}]);
  assert.deepEqual(catalog.modules[0].contributes, manifest.contributes);

  await registry.install('notes');
  catalog = await registry.catalog();
  const installed = catalog.modules[0].installed;
  assert.equal(installed?.version, '1.0.0');
  assert.equal(catalog.modules[0].updateAvailable, false);
  assert.ok(events.some(event => event.modules));
  const [app] = await service.request({type: 'list'});
  assert.deepEqual(app.manifest.contributes, manifest.contributes, 'Installed apps expose their contributions to the shell');
  // Builds happen in a frozen copy; the registry checkout is never written.
  assert.equal(await exists(path.join(source, '.hydra')), false);
  assert.deepEqual(await readdir(path.join(directory, 'apps/modules/builds')), []);

  await writeFile(path.join(source, 'app.json'), JSON.stringify({...manifest, version: '1.1.0'}));
  catalog = await registry.catalog();
  assert.equal(catalog.modules[0].updateAvailable, true);
  await registry.install('notes');
  catalog = await registry.catalog();
  assert.deepEqual(catalog.modules[0].installed, {installationId: installed.installationId, version: '1.1.0'}, 'Updates keep the installation identity');

  // Automatic updates are off until the user approves them: a new version waits.
  assert.equal(catalog.modules[0].autoUpdate, false);
  await writeFile(path.join(source, 'app.json'), JSON.stringify({...manifest, version: '1.1.1'}));
  await registry.checkForUpdates();
  assert.equal((await registry.catalog()).modules[0].installed.version, '1.1.0');
  await writeFile(path.join(source, 'app.json'), JSON.stringify({...manifest, version: '1.1.0'}));
  await assert.rejects(registry.request('/modules/auto-update', {id: 'notes', enabled: true}), /user permissions/);
  await assert.rejects(registry.request('/modules/install', {id: 'notes'}), /user permissions/);
  assert.equal((await registry.catalog()).modules[0].job, undefined);
  // Approved, a new registry version installs in place.
  catalog = await registry.request('/modules/auto-update', {id: 'notes', enabled: true, consent: true});
  assert.equal(catalog.modules[0].autoUpdate, true);
  await registry.checkForUpdates();
  await writeFile(path.join(source, 'app.json'), JSON.stringify({...manifest, version: '1.2.0'}));
  await registry.checkForUpdates();
  catalog = await registry.catalog();
  assert.deepEqual(catalog.modules[0].installed, {installationId: installed.installationId, version: '1.2.0'});
  assert.deepEqual({...catalog.modules[0].autoUpdated, at: 0}, {from: '1.1.0', to: '1.2.0', at: 0});
  assert.equal(catalog.modules[0].job, undefined);

  // Turned off per module, a new version waits for the Update button.
  catalog = await registry.request('/modules/auto-update', {id: 'notes', enabled: false});
  assert.equal(catalog.modules[0].autoUpdate, false);
  await writeFile(path.join(source, 'app.json'), JSON.stringify({...manifest, version: '1.3.0'}));
  await registry.checkForUpdates();
  catalog = await registry.catalog();
  assert.equal(catalog.modules[0].installed.version, '1.2.0');
  assert.equal(catalog.modules[0].updateAvailable, true);
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'apps/modules/preferences.json'), 'utf8')), {autoUpdate: {notes: false}});

  // A failed automatic update leaves the installed version running and is not
  // retried for the same version; turning it back on retries.
  const working = await readFile(path.join(source, 'main.tsx'), 'utf8');
  await writeFile(path.join(source, 'main.tsx'), 'export const broken = ;');
  await registry.request('/modules/auto-update', {id: 'notes', enabled: true, consent: true});
  await registry.checkForUpdates();
  catalog = await registry.catalog();
  assert.equal(catalog.modules[0].installed.version, '1.2.0');
  assert.equal(catalog.modules[0].job?.state, 'failed');
  assert.deepEqual(catalog.modules[0].job.auto, {from: '1.2.0', to: '1.3.0'});
  const failedAt = catalog.modules[0].job.startedAt;
  await registry.checkForUpdates();
  assert.equal((await registry.catalog()).modules[0].job.startedAt, failedAt, 'The same failing version is not rebuilt on every check');
  await writeFile(path.join(source, 'main.tsx'), working);
  await writeFile(path.join(source, 'app.json'), JSON.stringify({...manifest, version: '1.3.1'}));
  await registry.checkForUpdates();
  catalog = await registry.catalog();
  assert.equal(catalog.modules[0].installed.version, '1.3.1', 'A newer version is tried again');

  // Approval covers one registry: the same module id from another source must ask.
  const fork = path.join(directory, 'fork');
  await cp(repo, fork, {recursive: true});
  await writeFile(path.join(fork, 'registry/notes/app.json'), JSON.stringify({...manifest, version: '9.0.0'}));
  assert.equal((await registry.request('/modules/registry', {repo, path: 'registry'})).modules[0].autoUpdate, true, 'saving the same registry keeps it');
  catalog = await registry.request('/modules/registry', {repo: fork, path: 'registry'});
  assert.equal(catalog.modules[0].autoUpdate, false);
  await registry.checkForUpdates();
  assert.equal((await registry.catalog()).modules[0].installed.version, '1.3.1');
  await registry.request('/modules/registry', {repo, path: 'registry'});

  await registry.remove('notes');
  catalog = await registry.catalog();
  assert.equal(catalog.modules[0].installed, undefined);
  assert.equal(await readFile(marker, 'utf8'), 'removed');
  assert.deepEqual(await service.request({type: 'list'}), []);
  assert.equal(await exists(path.join(directory, 'apps/instances', installed.installationId)), false);
  await assert.rejects(service.request({type: 'open', id: installed.installationId}), /not installed/);

  // Failures are reported on the module and do not block later attempts.
  await writeFile(path.join(source, 'main.tsx'), 'export const broken = ;');
  await registry.install('notes');
  catalog = await registry.catalog();
  assert.equal(catalog.modules[0].job?.state, 'failed');
  assert.match(catalog.modules[0].job.error, /Build failed/);
});

test('registry settings must name a folder inside an existing repository', async t => {
  const directory = await mkdtemp(path.join(root, '.logs/modules-settings-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const apps = {request: async () => []};
  const repo = path.join(directory, 'repo'); await mkdir(repo);
  const registry = createModuleRegistry({directory: path.join(directory, 'apps'), apps, checkInterval: 0});
  // Release builds have no default registry: an empty catalog, not an error.
  assert.deepEqual(await registry.request('/modules'), {registry: null, root: null, modules: []});
  await assert.rejects(registry.request('/modules/registry', {repo: 'relative', path: 'modules'}), /absolute/);
  await assert.rejects(registry.request('/modules/registry', {repo: path.join(repo, 'missing'), path: 'modules'}), /does not exist/);
  let catalog = await registry.request('/modules/registry', {repo, path: '../outside'});
  assert.match(catalog.error, /inside its repository/);
  catalog = await registry.request('/modules/registry', {repo, path: 'modules'});
  assert.deepEqual(catalog.registry, {repo, path: 'modules'});
  assert.match(catalog.error, /index\.json/);
  await mkdir(path.join(repo, 'modules'));
  await writeFile(path.join(repo, 'modules/index.json'), JSON.stringify({format: 1, modules: [{id: 'escape', path: '../../etc'}]}));
  assert.match((await registry.catalog()).error, /inside the registry/);
  await assert.rejects(registry.request('/modules/install', {id: 'Bad'}));
});
