import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir, mkdir, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {readAppGuides} from '../server/guides.mjs';
import {sessionToolsets} from '../../agents/server/toolsets.mjs';
const kit = fileURLToPath(new URL('..', import.meta.url));

test('app guides contain the installed HyDB version and every packaged reference verbatim', async () => {
  const guides = await readAppGuides(kit);
  assert.equal(guides.length, 2); assert.match(guides[0].content, /## Available kits/); assert.match(guides[0].content, /apps_checkout/);
  assert.match(guides[0].content, /`react-shadcn` \(default\)/); assert.match(guides[0].content, /`solid-paper`/);
  assert.doesNotMatch(guides[0].content, /## UI kit|createGatewayQuery/, 'the core guide is framework-neutral; UI libraries live in kit guides');
  const pkgRoot = fileURLToPath(new URL('../../../node_modules/@438d/hydb/', import.meta.url));
  const pkg = JSON.parse(await readFile(path.join(pkgRoot, 'package.json'), 'utf8'));
  assert.equal(guides[1].source, `@438d/hydb@${pkg.version}/skills/hydb`);
  const source = path.join(pkgRoot, 'skills/hydb');
  assert.ok(guides[1].content.includes(await readFile(path.join(source, 'SKILL.md'), 'utf8')));
  for (const file of await readdir(path.join(source, 'references'))) {
    assert.ok(guides[1].content.includes(await readFile(path.join(source, 'references', file), 'utf8')), file);
  }
  // Kit guides are included for the kits in use, after the core and HyDB guides.
  const react = await readAppGuides(kit, {kits: ['react-shadcn']});
  assert.deepEqual(react.map(guide => guide.source).slice(2), ['AppKit/kits/react-shadcn/guide.md']);
  assert.match(react[2].content, /^Kit instructions: .*useGatewayQuery/); assert.match(react[2].content, /shadcn/);
  const all = await readAppGuides(kit, {kits: 'all'});
  assert.deepEqual(all.slice(2).map(guide => guide.title), ['App kit react-shadcn: React + shadcn/ui', 'App kit solid-paper: SolidJS + Hydra paper UI']);
  assert.match(all[3].content, /@hydra\/app-kit\/ui/);
});

test('guides load only with their toolset, persist through resume, and follow dependency upgrades', async t => {
  const directory = await mkdtemp('/tmp/hydra-guide-upgrade-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  const kit = path.join(directory, 'kit'), pkg = path.join(kit, 'node_modules/@438d/hydb');
  await mkdir(path.join(kit, 'guides'), {recursive: true}); await writeFile(path.join(kit, 'guides/core.md'), 'Framework guide');
  await mkdir(path.join(kit, 'kits/solid-paper'), {recursive: true}); await writeFile(path.join(kit, 'kits/solid-paper/guide.md'), 'Paper guide');
  await writeFile(path.join(kit, 'kits/solid-paper/kit.json'), JSON.stringify({id: 'solid-paper', title: 'Paper', description: 'Test kit', framework: 'solid', starter: 'starter', guide: 'kits/solid-paper/guide.md', css: 'panda', instructions: 'Use paper.'}));
  await mkdir(path.join(pkg, 'skills/hydb/references'), {recursive: true});
  await writeFile(path.join(pkg, 'index.js'), '');
  async function version(number) {
    await writeFile(path.join(pkg, 'package.json'), JSON.stringify({name: '@438d/hydb', version: number, main: 'index.js'}));
    await writeFile(path.join(pkg, 'skills/hydb/SKILL.md'), 'HyDB guide ' + number);
    await writeFile(path.join(pkg, 'skills/hydb/references/query.md'), 'Query example ' + number);
  }
  await version('1.0.0'); let saved = [], reads = 0;
  const context = {toolset: {name: 'apps', description: 'Build apps', guides: () => {reads++; return readAppGuides(kit);}}, tools: [], call: async () => {}};
  const options = {checkpoint: async value => value === undefined ? saved : saved = value, signal: new AbortController().signal};
  const first = await sessionToolsets([context], options);
  assert.equal(reads, 0); assert.doesNotMatch(first.overview, /Framework guide/);
  await first.context().call('load_toolset', {name: 'apps'});
  assert.match(first.overview, /Framework guide/); assert.match(first.overview, /HyDB guide 1\.0\.0/); assert.match(first.overview, /`solid-paper`: Paper\. Test kit/); assert.match(first.overview, /Query example 1\.0\.0/);
  assert.deepEqual(saved, ['apps']);
  first.context(); assert.match(first.overview, /HyDB guide 1\.0\.0/, 'survives provider restart');
  await version('2.0.0');
  const nextTurn = await sessionToolsets([context], options);
  assert.match(nextTurn.overview, /@438d\/hydb@2\.0\.0/); assert.match(nextTurn.overview, /Query example 2\.0\.0/); assert.doesNotMatch(nextTurn.overview, /1\.0\.0/);
  await rm(path.join(pkg, 'skills/hydb/SKILL.md'));
  await assert.rejects(sessionToolsets([context], options), /ENOENT/, 'missing installed guide is not silently replaced with stale text');
  saved = [];
  const failed = await sessionToolsets([context], options);
  await assert.rejects(failed.context().call('load_toolset', {name: 'apps'}), /ENOENT/);
  assert.deepEqual(saved, []); assert.equal(failed.pending, false);
});
