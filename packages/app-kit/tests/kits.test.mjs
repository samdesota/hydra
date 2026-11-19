import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createElement} from 'react';
import {renderToString} from 'react-dom/server';
import {Route, Routes, useLocation} from 'react-router';
import {DEFAULT_KIT, LEGACY_KIT, listKits, loadKit} from '../tools/kits.mjs';
import {addComponents, listComponents} from '../tools/registry.mjs';
import {themeOverrides} from '../tools/tailwind.mjs';
import {installDependencies} from '../tools/dependencies.mjs';
import {checkApp} from '../tools/validate.mjs';
import {buildApp} from '../tools/build.mjs';
import {HydraRouter} from '../src/react-router.ts';
import {openApp} from '../server/host.ts';
import {connectApp} from '../src/client.ts';

const exec = promisify(execFile);
const kitDirectory = fileURLToPath(new URL('..', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const cli = path.join(kitDirectory, 'tools/cli.mjs');
async function scratch(t) {
  await mkdir(path.join(root, '.logs'), {recursive: true});
  const directory = await mkdtemp(path.join(root, '.logs/app-kits-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  return directory;
}

test('kits are described by kit.json; react-shadcn is the default for new apps', async () => {
  const kits = await listKits(kitDirectory);
  assert.deepEqual(kits.map(kit => kit.id), [DEFAULT_KIT, LEGACY_KIT]);
  const react = kits[0];
  assert.equal(react.compiler.jsx, 'automatic'); assert.equal(react.css, 'tailwind');
  for (const name of ['react', 'react-dom', 'react-router', 'radix-ui', 'tailwindcss', 'zod', '@438d/hydb']) assert.ok(react.hostPackages.includes(name), name);
  assert.ok(!react.hostPackages.includes('solid-js'));
  assert.equal(react.imports['@hydra/app-kit/router'], path.join(kitDirectory, 'src/react-router.ts'));
  assert.equal(kits[1].imports['@hydra/app-kit/router'], path.join(kitDirectory, 'src/router.ts'));
  for (const kit of kits) {
    assert.equal(kit.imports['@hydra/app-kit'], path.join(kitDirectory, 'src/client.ts'), 'every kit shares the gateway client');
    assert.equal(JSON.parse(await readFile(path.join(kit.starterDirectory, 'app.json'), 'utf8')).kit ?? LEGACY_KIT, kit.id);
    await readFile(kit.guidePath, 'utf8');
  }
  await assert.rejects(loadKit(kitDirectory, 'missing'), /Unknown app kit "missing"/);
});

test('apps without a kit field predate kits and still build with the Solid paper kit', async t => {
  const directory = path.join(await scratch(t), 'legacy');
  await cp(path.join(kitDirectory, 'starter'), directory, {recursive: true, filter: source => !['.hydra', 'node_modules'].includes(path.basename(source))}); // other tests build the starter in place
  const manifest = JSON.parse(await readFile(path.join(directory, 'app.json'), 'utf8'));
  assert.equal(manifest.kit, undefined);
  const built = await buildApp(directory, {kitDirectory});
  assert.equal(built.manifest.kit, undefined);
  const css = await readFile(path.join(directory, '.hydra/public/main.css'), 'utf8');
  assert.match(css, /\.ds-button/); assert.match(css, /@layer utilities/, 'Panda css() output');
});

test('the React kit scaffolds, builds with Tailwind and Hydra-themed shadcn variables, and runs its backend', async t => {
  const directory = await scratch(t), project = path.join(directory, 'react-ideas');
  let app; t.after(() => app?.close());
  await exec(process.execPath, [cli, 'create', '--kit', 'react-shadcn', project]);
  const manifest = JSON.parse(await readFile(path.join(project, 'app.json'), 'utf8'));
  assert.deepEqual([manifest.id, manifest.kit], ['react-ideas', 'react-shadcn']);
  await exec(process.execPath, [cli, 'build', project]);
  const js = await readFile(path.join(project, '.hydra/public/main.js'), 'utf8');
  const css = await readFile(path.join(project, '.hydra/public/main.css'), 'utf8');
  assert.ok(!js.includes('react.development') && !js.includes('solid-js'), 'production React only');
  assert.ok(!js.includes('node:fs') && !js.includes('0001-note-body'), 'server code stays out of the browser');
  assert.match(css, /--background: var\(--ds-pane\)/); assert.match(css, /--ds-hue: 250/);
  assert.match(css, /\.bg-primary/); assert.match(css, /\\@2xl\\:grid-cols-\\\[18rem_1fr\\\]/, 'classes from app source are generated');
  assert.match(css, /\[data-theme="?dark"?\]/, 'dark: follows Hydra’s data-theme');
  assert.doesNotMatch(css, /\.ds-button/, 'no paper kit styles');
  const {default: definition} = await import(pathToFileURL(path.join(project, '.hydra/server.mjs')).href);
  app = await openApp({manifest, definition, directory: path.join(directory, 'data'), installationId: 'default'});
  const {commands, reads, noteQuery} = await import(pathToFileURL(path.join(project, 'model.ts')).href);
  const {client} = await connectApp({commands, reads, connection: {manifest, installationId: 'default', subscribe: (name, receive) => app.subscribe(name, receive), call: (operation, input) => app.call(operation, input)}});
  const row = {id: crypto.randomUUID(), title: 'React app', body: 'Kit works'};
  await client.dispatch('saveNote', row);
  assert.deepEqual(await client.fetch(noteQuery), [row]);
});

test('a React app importing another kit’s module fails with a clear message', async t => {
  const directory = path.join(await scratch(t), 'mixed');
  await cp(path.join(kitDirectory, 'kits/react-shadcn/starter'), directory, {recursive: true, filter: source => !['.hydra', 'node_modules'].includes(path.basename(source))});
  await writeFile(path.join(directory, 'main.tsx'), "import {css} from '@hydra/app-kit/css';\nconsole.log(css);\n");
  await assert.rejects(buildApp(directory, {kitDirectory}), /@hydra\/app-kit\/css is not part of the "react-shadcn" app kit/);
});

test('React HydraRouter starts at the saved route', () => {
  const Where = () => createElement('p', null, 'at ' + useLocation().pathname);
  const route = {initial: '/notes/42', report() {}, follow: () => () => {}};
  const html = renderToString(createElement(HydraRouter, {connection: {route}}, createElement(Routes, null,
    createElement(Route, {path: '/notes/:id', element: createElement(Where)}), createElement(Route, {path: '*', element: 'missing'}))));
  assert.match(html, /at \/notes\/42/);
});

test('the React kit ships the whole shadcn/ui library; every component typechecks and bundles with Hydra’s packages', async t => {
  const kit = await loadKit(kitDirectory, 'react-shadcn');
  const names = await listComponents(kit);
  assert.ok(names.length >= 60, String(names.length));
  for (const name of ['sidebar', 'calendar', 'chart', 'command', 'drawer', 'form', 'sonner', 'carousel', 'resizable', 'input-otp', 'combobox']) assert.ok(names.includes(name), name);
  assert.deepEqual(await listComponents(await loadKit(kitDirectory, 'solid-paper')), []);
  const directory = path.join(await scratch(t), 'all-ui');
  await exec(process.execPath, [cli, 'create', '--kit', 'react-shadcn', directory]);
  await writeFile(path.join(directory, 'components/ui/button.tsx'), '// edited by the app\n' + await readFile(path.join(directory, 'components/ui/button.tsx'), 'utf8'));
  // Dependencies come along; files the app has are kept.
  const sidebar = await addComponents(kit, directory, ['sidebar']);
  assert.deepEqual(sidebar.added.map(file => file.path).sort(), ['components/ui/sheet.tsx', 'components/ui/sidebar.tsx', 'hooks/use-mobile.ts']);
  assert.ok(sidebar.kept.includes('components/ui/button.tsx'));
  assert.match(await readFile(path.join(directory, 'components/ui/button.tsx'), 'utf8'), /^\/\/ edited by the app/);
  await assert.rejects(addComponents(kit, directory, ['nope']), /Unknown react-shadcn component: nope\. Available: accordion/);
  const all = await addComponents(kit, directory, names);
  assert.equal(all.added.length + all.kept.length, names.length + 1, 'every component plus hooks/use-mobile');
  // Import everything so the bundle proves each component resolves in the browser build.
  await writeFile(path.join(directory, 'all.ts'), names.map(name => `export * as ${name.replace(/-/g, '_')} from '@/components/ui/${name}';`).join('\n'));
  await writeFile(path.join(directory, 'main.tsx'), await readFile(path.join(directory, 'main.tsx'), 'utf8') + "\nimport * as everything from './all.ts';\nconsole.debug(Object.keys(everything).length);\n");
  const checks = await checkApp(directory, {kitDirectory, signal: AbortSignal.timeout(240000)});
  assert.equal(checks.typecheck, 'passed');
  await buildApp(directory, {kitDirectory});
  const js = await readFile(path.join(directory, '.hydra/public/main.js'), 'utf8');
  for (const marker of ['data-slot', 'cmdk-root', 'vaul-drawer']) assert.ok(js.includes(marker), marker);
  assert.ok(!js.includes('next-themes'), 'sonner follows Hydra’s theme instead');
});

test('the shadcn CLI’s additions: declared host packages warn, theme blocks fail the build', async t => {
  const kit = await loadKit(kitDirectory, 'react-shadcn');
  const directory = await scratch(t);
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({dependencies: {react: '^19.0.0'}}));
  await assert.rejects(installDependencies(directory, {hostPackages: kit.hostPackages, declarable: kit.declarable}), /Hydra provides react\./);
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({dependencies: {'radix-ui': '^1.8.1', cn: '^0.5.2'}}));
  // Accepted as declarable (it then needs its lockfile like any other dependency).
  await assert.rejects(installDependencies(directory, {hostPackages: kit.hostPackages, declarable: kit.declarable}), /package-lock\.json is missing/);
  assert.deepEqual(themeOverrides('@import "tailwindcss";\n:root {--radius: 12px;}\n/* .dark { } */'), []);
  assert.equal(themeOverrides('@custom-variant dark (&:is(.dark *));\n:root {--sidebar: hsl(0 0% 98%);}\n.dark {--sidebar: hsl(240 5.9% 10%);}').length, 2);
  const app = path.join(directory, 'themed');
  await cp(path.join(kitDirectory, 'kits/react-shadcn/starter'), app, {recursive: true, filter: source => !['.hydra', 'node_modules'].includes(path.basename(source))});
  await writeFile(path.join(app, 'app.css'), await readFile(path.join(app, 'app.css'), 'utf8') + '\n@custom-variant dark (&:is(.dark *));\n.dark {\n  --sidebar: hsl(240 5.9% 10%);\n}\n');
  await assert.rejects(buildApp(app, {kitDirectory}), /app\.css contains a @custom-variant dark rule and a \.dark/);
});
