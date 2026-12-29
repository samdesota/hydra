import test from 'node:test';
import assert from 'node:assert/strict';
import {access, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {createAppTools} from '../server/agent-tools.mjs';
import {createAppService} from '../server/service.ts';
import {runNpm} from '../server/npm.mjs';
import {execFileSync} from 'node:child_process';
const kitDirectory = fileURLToPath(new URL('..', import.meta.url));
const exists = target => access(target).then(() => true, () => false);

// Local tarballs keep the test offline. "native" packages use an install script
// instead of a compiler so the test is deterministic.
const packages = {
  'plain-lib': {files: {'index.js': "export const shout = value => value.toUpperCase() + '!';"}},
  'native-dep': {files: {'index.js': "export const helper = () => 'dep';"}},
  'native-lib': {dependencies: {'native-dep': '1.0.0'}, scripts: {install: 'node build.cjs'}, files: {
    'build.cjs': "require('node:fs').writeFileSync(__dirname + '/generated.json', JSON.stringify({built: true}));",
    'index.js': "import {readFileSync} from 'node:fs'; import {helper} from 'native-dep';\nexport const nativeValue = () => (JSON.parse(readFileSync(new URL('./generated.json', import.meta.url))).built ? 'built' : 'unbuilt') + '+' + helper();",
  }},
  'dev-native': {scripts: {install: 'node build.cjs'}, files: {
    'build.cjs': "require('node:fs').writeFileSync(__dirname + '/generated.json', '{\"built\":true}');",
    'index.js': "import {readFileSync} from 'node:fs'; export const built = () => JSON.parse(readFileSync(new URL('./generated.json', import.meta.url))).built;",
  }},
  'dev-plain': {files: {'index.js': "export const label = 'dev-plain';"}},
  'compiled-lib': {files: {'index.js': "export const compiled = true;", 'build/Release/addon.node': 'not really a binary'}},
};
const types = {
  'plain-lib': 'export declare const shout: (value: string) => string;',
  'native-dep': 'export declare const helper: () => string;',
  'native-lib': 'export declare const nativeValue: () => string;',
  'dev-native': 'export declare const built: () => boolean;',
  'dev-plain': 'export declare const label: string;',
  'compiled-lib': 'export declare const compiled: boolean;',
};
async function pack(folder) {
  const vendor = path.join(folder, 'vendor'), work = await mkdtemp(path.join(tmpdir(), 'app-npm-packages-'));
  await mkdir(vendor, {recursive: true});
  try {
    for (const [name, spec] of Object.entries(packages)) {
      const dir = path.join(work, name);
      for (const [file, text] of Object.entries({...spec.files, 'index.d.ts': types[name]})) {await mkdir(path.dirname(path.join(dir, file)), {recursive: true}); await writeFile(path.join(dir, file), text);}
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({name, version: '1.0.0', type: 'module', exports: {types: './index.d.ts', default: './index.js'}, ...(spec.dependencies ? {dependencies: spec.dependencies} : {}), ...(spec.scripts ? {scripts: spec.scripts} : {})}));
      await runNpm(['pack', '--pack-destination', vendor, '--loglevel=error'], {cwd: dir});
    }
  } finally {await rm(work, {recursive: true, force: true});}
}
const npm = (folder, ...args) => runNpm(['install', '--offline', '--no-audit', '--no-fund', '--loglevel=error', ...args], {cwd: folder});

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'app-npm-'));
  const apps = await createAppService(path.join(directory, 'profile'));
  t.after(async () => {await apps.close(); await rm(directory, {recursive: true, force: true});});
  const builder = createAppTools({directory: path.join(directory, 'profile'), workspaceDirectory: path.join(directory, 'working'), kitDirectory, apps, readBoard: async () => ({cards: []})});
  const context = builder.context(randomUUID(), new AbortController().signal, {requestApproval: async () => true});
  const call = async (tool, args) => {const result = await context.call('apps_' + tool, args); const value = JSON.parse(result.content[0].text); return result.isError ? {error: value.error} : value;};
  return {directory, apps, call};
}
async function addFunction(folder, body) {
  const model = path.join(folder, 'model.ts'), server = path.join(folder, 'server.ts');
  await writeFile(model, (await readFile(model, 'utf8')).replace('noteStats: {', "packageCheck: {input: z.object({}).strict(), output: z.object({value: z.string()})},\n  noteStats: {"));
  await writeFile(server, (await readFile(server, 'utf8')).replace('async noteStats(', `async packageCheck() {return {value: ${body}};},\n    async noteStats(`));
}
const prepend = async (file, text) => writeFile(file, text + '\n' + await readFile(file, 'utf8'));

test('npm packages are locked, bundled or installed natively, and survive checkout and update', async t => {
  const {directory, apps, call} = await fixture(t);
  const created = await call('create', {app: 'packages', name: 'Packages'}), args = {workspaceId: created.workspaceId}, folder = created.directory;
  assert.match(created.npm, /npm-cli\.js/, 'agents learn how to run Hydra\'s npm');
  assert.equal(await readFile(path.join(folder, '.npmrc'), 'utf8'), 'ignore-scripts=true\n');
  await pack(folder);
  const tgz = name => `./vendor/${name}-1.0.0.tgz`;
  await npm(folder, tgz('plain-lib'), tgz('native-dep'), tgz('native-lib'));
  await npm(folder, '--save-dev', tgz('dev-native'), tgz('dev-plain'));
  assert.equal(await exists(path.join(folder, 'node_modules/native-lib/generated.json')), false, 'the working copy never runs install scripts');

  // Frontend and server use a plain package; the server uses a native one and a dev-labelled one.
  await prepend(path.join(folder, 'main.tsx'), "import {shout} from 'plain-lib';\nconsole.log(shout('frontend-marker'));");
  await prepend(path.join(folder, 'server.ts'), "import {shout} from 'plain-lib';\nimport {nativeValue} from 'native-lib';\nimport {label} from 'dev-plain';");
  await addFunction(folder, "shout(nativeValue() + ':' + label)");
  // A native dev package used only by tests is built for the tests, never installed.
  await writeFile(path.join(folder, 'native.test.ts'), "import test from 'node:test'; import assert from 'node:assert/strict'; import {built} from 'dev-native'; test('dev native built', () => assert.equal(built(), true));");

  // Older versions of Hydra quarantined files its processes wrote; Gatekeeper then
  // blocks ad-hoc signed addons. Validation clears the flag from npm packages.
  const quarantined = path.join(folder, 'node_modules/native-lib/index.js');
  const quarantine = file => execFileSync('/usr/bin/xattr', [file]).toString().includes('com.apple.quarantine');
  if (process.platform === 'darwin') {execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;6af64746;Hydra;', quarantined]); assert.equal(quarantine(quarantined), true);}

  // node_modules is ignored by working-copy status and the frozen source.
  const status = await call('status', args);
  assert.ok(!status.changes.some(change => change.path.startsWith('node_modules/')), JSON.stringify(status.changes));
  assert.ok(status.changes.some(change => change.path === 'package-lock.json'));

  const valid = await call('validate', args); assert.ok(valid.validationId, JSON.stringify(valid));
  const deps = valid.validation.checks.dependencies;
  assert.deepEqual(deps.packages, ['dev-native', 'dev-plain', 'native-dep', 'native-lib', 'plain-lib']);
  assert.deepEqual(deps.native, ['native-lib'], 'only native packages the server imports are installed natively');
  assert.deepEqual(deps.rebuilt, ['dev-native', 'native-lib']);
  assert.equal(deps.warnings.length, 1); assert.match(deps.warnings[0], /dev-plain is a devDependency/);
  assert.equal(valid.validation.checks.tests.status, 'passed');
  if (process.platform === 'darwin') assert.equal(quarantine(quarantined), false, 'validation clears quarantine from the working copy packages');

  const preview = await call('preview', {...args, validationId: valid.validationId, operation: 'call', input: {name: 'packageCheck', input: {}}});
  assert.equal(preview.result.value, 'BUILT+DEP:DEV-PLAIN!', JSON.stringify(preview));
  const installed = await call('apply', {...args, validationId: valid.validationId}); assert.equal(installed.applied, true, JSON.stringify(installed));

  const revision = path.join(directory, 'profile/packages', installed.revision);
  const server = await readFile(path.join(revision, 'server.mjs'), 'utf8');
  assert.match(server, /from "native-lib"/); assert.doesNotMatch(server, /from "plain-lib"|from "dev-plain"/);
  assert.match(await readFile(path.join(revision, 'public/main.js'), 'utf8'), /frontend-marker/);
  assert.deepEqual((await readdir(path.join(revision, 'node_modules'))).filter(name => !name.startsWith('@')).sort(), ['native-dep', 'native-lib', 'solid-js', 'zod']);
  assert.equal(JSON.parse(await readFile(path.join(revision, 'native.json'), 'utf8')).modules, process.versions.modules);
  if (process.platform === 'darwin') assert.equal(quarantine(path.join(revision, 'node_modules/native-lib/index.js')), false);
  assert.equal(await exists(path.join(revision, 'source/node_modules')), false);
  assert.ok(await exists(path.join(revision, 'source/package-lock.json')));

  // Checkout restores package.json/lockfile; Hydra installs packages itself on validation.
  const checkout = await call('checkout', {installationId: installed.id});
  assert.equal(await exists(path.join(checkout.directory, 'node_modules')), false);
  assert.deepEqual(JSON.parse(await readFile(path.join(checkout.directory, 'package.json'), 'utf8')).dependencies, JSON.parse(await readFile(path.join(folder, 'package.json'), 'utf8')).dependencies);
  const upgrade = await call('validate', {workspaceId: checkout.workspaceId}); assert.ok(upgrade.validationId, JSON.stringify(upgrade));
  const updated = await call('apply', {workspaceId: checkout.workspaceId, validationId: upgrade.validationId}); assert.equal(updated.id, installed.id, JSON.stringify(updated));

  // A Node ABI change rebuilds native packages in the installed revision.
  const updatedRevision = path.join(directory, 'profile/packages', updated.revision), record = path.join(updatedRevision, 'native.json');
  await apps.close();
  await writeFile(record, JSON.stringify({...JSON.parse(await readFile(record, 'utf8')), modules: '1'}));
  await rm(path.join(updatedRevision, 'node_modules/native-lib/generated.json'));
  const reopened = await createAppService(path.join(directory, 'profile'));
  try {
    const view = await reopened.request({type: 'open', id: installed.id});
    await reopened.request({type: 'close', capability: view.capability});
    assert.equal(JSON.parse(await readFile(record, 'utf8')).modules, process.versions.modules);
    assert.ok(await exists(path.join(updatedRevision, 'node_modules/native-lib/generated.json')));
  } finally {await reopened.close();}
});

test('stale lockfiles, host packages and native frontend imports fail validation', async t => {
  const {call} = await fixture(t);
  const created = await call('create', {app: 'broken', name: 'Broken'}), args = {workspaceId: created.workspaceId}, folder = created.directory;
  await pack(folder);
  await npm(folder, './vendor/plain-lib-1.0.0.tgz', './vendor/compiled-lib-1.0.0.tgz');
  const manifest = path.join(folder, 'package.json'), original = await readFile(manifest, 'utf8');

  const pkg = JSON.parse(original); pkg.dependencies['dev-plain'] = 'file:vendor/dev-plain-1.0.0.tgz';
  await writeFile(manifest, JSON.stringify(pkg));
  assert.match((await call('validate', args)).error, /package-lock\.json matches/);

  await writeFile(manifest, JSON.stringify({...JSON.parse(original), dependencies: {...JSON.parse(original).dependencies, react: '^19.0.0'}}));
  assert.match((await call('validate', args)).error, /Hydra provides react/);
  await writeFile(manifest, original);

  await prepend(path.join(folder, 'main.tsx'), "import {compiled} from 'compiled-lib';\nconsole.log(compiled);");
  assert.match((await call('validate', args)).error, /compiled-lib contains native code and can only be imported by server code/);
});
