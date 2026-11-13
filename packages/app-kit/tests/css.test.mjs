import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildApp} from '../tools/build.mjs';
import {checkApp} from '../tools/validate.mjs';
const kitDirectory = fileURLToPath(new URL('..', import.meta.url));

async function fixture(t, files) {
  const directory = await mkdtemp(path.join(tmpdir(), 'app-css-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  await cp(path.join(kitDirectory, 'starter'), directory, {recursive: true, filter: source => !source.includes(`${path.sep}.hydra`)});
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(directory, name), content);
  return directory;
}

const panel = `import {css} from '@hydra/app-kit/css';
export const panel = css({padding: '4', paddingInline: 'edge', color: 'text-muted', bg: 'wash', _regular: {gap: '6'}, minHeight: '[40vh]'});
const base = css.raw({paddingInline: 'inset', color: 'text'});
export const merged = css(base, {color: 'accent-text'});
`;

test('css() styles are extracted into the app stylesheet after the layered kit styles', async t => {
  const directory = await fixture(t, {'panel.ts': panel});
  const {output} = await buildApp(directory);
  const stylesheet = await readFile(path.join(output, 'public/main.css'), 'utf8');
  assert.match(stylesheet, /\.p_4 \{\s*padding: var\(--spacing-4\);/);
  assert.match(stylesheet, /\.px_edge \{\s*padding-inline: var\(--spacing-edge\);/);
  assert.match(stylesheet, /--spacing-edge: var\(--ds-edge\)/, 'tokens resolve to the kit variables');
  assert.match(stylesheet, /min-height: 40vh/, 'bracketed one-off values build');
  assert.match(stylesheet, /@container ds-app \(width >= 480px\)/, 'width conditions are container queries on the app');
  assert.match(stylesheet, /\.ds-app, \.ds-app > \* \{/, 'token variables follow --ds-edge where the app changes it');
  // css(a, b) merges objects (from css.raw) before generating classes: only the later colour is emitted for it.
  assert.match(stylesheet, /\.c_accent-text \{/);
  assert.match(stylesheet, /\.px_inset \{/);
  // The starter itself uses css(): its classes are extracted too.
  assert.match(stylesheet, /\.ff_serif \{/);
  // Kit styles are declared in the `ds` layer before Panda's layers, so css() wins.
  assert.ok(stylesheet.indexOf('@layer ds;') !== -1 && stylesheet.indexOf('@layer ds;') < stylesheet.indexOf('@layer reset, base, tokens, recipes, utilities;'));
});

test('validation accepts token values and rejects values outside the tokens', async t => {
  const valid = await fixture(t, {'panel.ts': panel});
  const result = await checkApp(valid, {kitDirectory});
  assert.equal(result.typecheck, 'passed');
  const invalid = await fixture(t, {'panel.ts': `import {css} from '@hydra/app-kit/css';\nexport const a = css({padding: '16px'});\nexport const b = css({color: 'red'});\n`});
  await assert.rejects(checkApp(invalid, {kitDirectory}), error => /Typecheck failed/.test(error.message) && /panel\.ts\(2,/.test(error.message) && /panel\.ts\(3,/.test(error.message));
});

test('the generated css helpers match the Panda config', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'app-css-codegen-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  await cp(path.join(kitDirectory, 'ui/css/panda.config.mjs'), path.join(directory, 'panda.config.mjs'));
  const panda = path.join(kitDirectory, '../../node_modules/@pandacss/dev/bin.js');
  await promisify(execFile)(process.execPath, [panda, 'codegen', '--config', path.join(kitDirectory, 'ui/css/panda.config.mjs'), '--cwd', directory, '--outdir', path.join(directory, 'styled-system')]);
  const list = async (root, folder = '') => (await Promise.all((await readdir(path.join(root, folder), {withFileTypes: true}))
    .map(entry => entry.isDirectory() ? list(root, path.join(folder, entry.name)) : [path.join(folder, entry.name)]))).flat().sort();
  const committed = path.join(kitDirectory, 'ui/css/styled-system'), fresh = path.join(directory, 'styled-system');
  assert.deepEqual(await list(fresh), await list(committed));
  for (const file of await list(fresh)) assert.equal(await readFile(path.join(committed, file), 'utf8'), await readFile(path.join(fresh, file), 'utf8'), `${file} is stale: run npm run css:codegen --workspace=@hydra/app-kit`);
});
