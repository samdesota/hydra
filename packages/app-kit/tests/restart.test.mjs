import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringifyWire} from '@438d/hyapp/wire';
import {buildApp} from '../tools/build.mjs';
import {hostModulesDirectory, hostPackages} from '../tools/dependencies.mjs';
import {createAppService} from '../server/service.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
for (const layout of ['symlink', 'directory']) test(`cold restart repairs stale host dependencies (${layout})`, async t => {
  await mkdir(path.join(root, '.logs'), {recursive: true});
  const directory = await mkdtemp(path.join(root, '.logs/app-restart-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const source = path.join(directory, 'source');
  await cp(path.join(root, 'packages/app-kit/starter'), source, {recursive: true, filter: value => !['.hydra', 'node_modules'].includes(path.basename(value))});
  const {output} = await buildApp(source);
  const profile = path.join(directory, 'profile');
  const service = await createAppService(profile);
  const row = {id: '77bfe482-5f53-464c-8313-60d515a94a48', title: 'Saved before restart', body: 'Keep this data'};
  let installed;
  try {
    installed = await service.request({type: 'install', consent: true, directory: output});
    const view = await service.request({type: 'open', id: installed.id});
    await service.request({type: 'call', capability: view.capability, operation: 'dispatch', input: stringifyWire({command: 'saveNote', input: row})});
  } finally {await service.close();}
  // Model an installation still linked to a previous packaged worker's dependencies.
  const oldModules = path.join(directory, 'old-runtime/node_modules');
  await mkdir(oldModules, {recursive: true});
  for (const name of hostPackages) {
    const target = path.join(oldModules, name);
    await mkdir(path.dirname(target), {recursive: true});
    if (name.startsWith('@438d/')) await cp(path.join(hostModulesDirectory(), name), target, {recursive: true});
    else await symlink(path.join(hostModulesDirectory(), name), target);
  }
  const modules = path.join(profile, 'packages', installed.revision, 'node_modules');
  await rm(modules, {recursive: true, force: true});
  if (layout === 'symlink') await symlink(oldModules, modules);
  else {
    await mkdir(modules);
    for (const name of hostPackages) {
      await mkdir(path.dirname(path.join(modules, name)), {recursive: true});
      await symlink(path.join(oldModules, name), path.join(modules, name));
    }
    await writeFile(path.join(modules, 'native-addon-sentinel'), 'preserve installed dependencies');
  }
  const script = `
    import assert from 'node:assert/strict';
    import {createAppService} from ${JSON.stringify(new URL('../server/service.ts', import.meta.url).href)};
    import {parseWire, stringifyWire} from '@438d/hyapp/wire';
    const service = await createAppService(${JSON.stringify(profile)});
    try {
      const view = await service.request({type: 'open', id: ${JSON.stringify(installed.id)}});
      const read = () => service.request({type: 'call', capability: view.capability, operation: 'fetch', input: stringifyWire({name: 'notes'})});
      assert.deepEqual(parseWire(await read()), [${JSON.stringify(row)}]);
      await service.request({type: 'call', capability: view.capability, operation: 'dispatch', input: stringifyWire({command: 'saveNote', input: {...${JSON.stringify(row)}, body: 'After restart'}})});
      assert.equal(parseWire(await read())[0].body, 'After restart');
    } finally {await service.close();}
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {cwd: root});
  if (layout === 'directory') assert.equal(await readFile(path.join(modules, 'native-addon-sentinel'), 'utf8'), 'preserve installed dependencies');
  assert.ok(await readFile(path.join(oldModules, '@438d/hydb/package.json'), 'utf8'), 'old runtime remains intact');
});
