import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createModuleRegistry} from '../server/modules.mjs';
import {remoteUrl} from '../server/remote-url.mjs';
import {commitAll, git, serveGit} from './git-server.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const manifest = version => ({format: 1, id: 'notes', name: 'Notes', version, frontend: 'main.tsx', server: 'server.ts'});

async function setup(t, options = {}) {
  await mkdir(path.join(root, '.logs'), {recursive: true});
  const directory = await mkdtemp(path.join(root, '.logs/remote-modules-')), repo = path.join(directory, 'repos/tools');
  await mkdir(path.join(repo, 'registry/notes'), {recursive: true});
  await git(repo, 'init', '-q', '-b', 'main');
  const publish = async version => {
    await writeFile(path.join(repo, 'registry/notes/app.json'), JSON.stringify(manifest(version)));
    return commitAll(repo, version);
  };
  await writeFile(path.join(repo, 'registry/index.json'), JSON.stringify({format: 1, modules: [{id: 'notes', path: 'notes'}]}));
  const server = await serveGit(path.join(directory, 'repos')), url = server.url(repo);
  // Stands in for the app service and the build, which modules.test.mjs covers.
  let installed = [];
  const apps = {async request(message) {
    if (message.type === 'install') installed = [{id: 'app-1', manifest: JSON.parse(await readFile(path.join(message.directory, 'app.json'), 'utf8'))}];
    if (message.type === 'remove') installed = [];
    return message.type === 'install' ? installed[0] : installed;
  }};
  const open = (extra = {}) => createModuleRegistry({directory: path.join(directory, 'apps'), apps, defaultRegistry: {repo: url, path: 'registry', branch: 'main'},
    build: async frozen => ({output: frozen}), checkInterval: 0, ...options, ...extra});
  const registry = open();
  t.after(async () => {registry.close(); await server.close(); await rm(directory, {recursive: true, force: true});});
  return {directory, repo, server, url, registry, open, publish};
}

test('modules install from a Git address, at the commit the user approved', async t => {
  const {directory, repo, registry, publish, server} = await setup(t);
  await symlink('/etc', path.join(repo, 'registry/notes/link'));
  const first = await publish('1.0.0');
  // Reading the catalog never waits for the network.
  let catalog = await registry.request('/modules');
  assert.deepEqual([catalog.modules, catalog.remote, catalog.error, server.requests.length], [[], {commit: null, checkedAt: null, refreshing: false}, undefined, 0]);
  await assert.rejects(registry.request('/modules/install', {id: 'notes', consent: true}), /approve the version/);
  assert.equal((await registry.request('/modules/refresh', {})).remote.refreshing, true);
  await registry.refresh();
  catalog = await registry.catalog();
  assert.equal(catalog.remote.commit, first); assert.equal(catalog.remote.error, undefined);
  assert.equal(catalog.modules[0].version, '1.0.0');
  const [key] = await readdir(path.join(directory, 'apps/modules/remote')), snapshots = path.join(directory, 'apps/modules/remote', key);
  assert.deepEqual((await readdir(path.join(snapshots, first, 'notes'))), ['app.json'], 'links are left out');

  // An unchanged branch is not downloaded again.
  const downloads = () => server.requests.filter(line => line.startsWith('POST') && line.endsWith('git-upload-pack')).length;
  await registry.refresh(); const before = downloads(); await registry.refresh();
  assert.equal(downloads() - before, 1, 'only the branch is looked up');

  // The branch moves while the user reads the prompt: the approved commit installs.
  const second = await publish('1.1.0'); await registry.refresh();
  await registry.install('notes', first);
  catalog = await registry.catalog();
  assert.equal(catalog.remote.commit, second);
  assert.equal(catalog.modules[0].installed.version, '1.0.0'); assert.equal(catalog.modules[0].updateAvailable, true);

  // Old copies are dropped, and one that is gone cannot be installed.
  for (let index = 2; index < 7; index++) await publish(`1.${index}.0`).then(() => registry.refresh());
  assert.equal((await readdir(snapshots)).length, 6, 'five copies and state.json');
  await registry.install('notes', first);
  assert.match((await registry.catalog()).modules[0].job.error, /no longer available/);
});

test('an unreachable registry keeps the last copy, also after a restart', async t => {
  const {registry, open, publish, server} = await setup(t);
  const commit = await publish('1.0.0'); await registry.refresh(); await server.close();
  await registry.refresh();
  let {remote, modules} = await registry.catalog();
  assert.equal(remote.commit, commit); assert.match(remote.error, /Could not reach/); assert.equal(modules[0].version, '1.0.0');
  const reopened = open(); t.after(() => reopened.close());
  ({remote, modules} = await reopened.catalog());
  assert.equal(remote.commit, commit); assert.equal(modules[0].version, '1.0.0');
  await reopened.install('notes', commit);
  assert.equal((await reopened.catalog()).modules[0].installed.version, '1.0.0');
});

test('automatic updates ask a Git address only while a module uses them', async t => {
  const {registry, publish, server, url} = await setup(t, {remoteInterval: 0});
  const commit = await publish('1.0.0'); await registry.refresh(); await registry.install('notes', commit);
  await publish('1.1.0'); const before = server.requests.length;
  await registry.checkForUpdates();
  assert.equal(server.requests.length, before);
  await registry.request('/modules/auto-update', {id: 'notes', enabled: true, consent: true});
  await registry.checkForUpdates(); await registry.checkForUpdates();
  assert.equal((await registry.catalog()).modules[0].installed.version, '1.1.0');
  // Approval covers one branch of one repository.
  const catalog = await registry.request('/modules/registry', {repo: url, path: 'registry'});
  await registry.refresh();
  assert.equal(catalog.registry.branch, undefined);
  assert.equal((await registry.catalog()).modules[0].autoUpdate, false);
});

test('a Git address is explained when it cannot be used', async t => {
  const {registry, repo, publish, server, url} = await setup(t);
  await publish('1.0.0');
  const outcome = async value => {await registry.request('/modules/registry', value); await registry.refresh(); return (await registry.catalog()).remote;};
  assert.match((await outcome({repo: url, path: 'registry', branch: 'missing'})).error, /no branch named missing/);
  assert.match((await outcome({repo: url, path: 'missing'})).error, /no folder named missing/);
  assert.match((await outcome({repo: server.origin + '/missing', path: 'registry'})).error, /not found, or it is private/);
  server.redirects.set('renamed', url); server.redirects.set('elsewhere', 'http://example.com/tools');
  assert.equal((await outcome({repo: server.origin + '/renamed', path: 'registry'})).commit, await git(repo, 'rev-parse', 'HEAD'));
  assert.match((await outcome({repo: server.origin + '/elsewhere', path: 'registry'})).error, /https:\/\//);
  for (const [value, message] of [[{repo: url, path: '../outside'}, /inside its repository/], [{repo: 'git@github.com:owner/tools.git', path: ''}, /https:\/\//],
    [{repo: 'ssh://git@github.com/owner/tools', path: ''}, /https:\/\//], [{repo: 'http://example.com/tools', path: ''}, /https:\/\//],
    [{repo: 'https://user:secret@example.com/tools', path: ''}, /password/], [{repo, path: 'registry', branch: 'main'}, /local folder/]])
    await assert.rejects(registry.request('/modules/registry', value), message);
  assert.equal(remoteUrl('https://GitHub.com/owner/tools/'), 'https://github.com/owner/tools');
});
