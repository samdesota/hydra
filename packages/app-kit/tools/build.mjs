import {build, transform} from 'esbuild';
import {transformAsync} from '@babel/core';
import solid from 'babel-preset-solid';
import {realpathSync} from 'node:fs';
import {mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {copySource} from '../server/source.mjs';
import {manifestSchema} from '../src/protocol.ts';
import {APP_CONTRACT} from '../src/contract.ts';
import {createNativeAnalysis, copyNative, devOnlyImports, writeNativeRecord} from './dependencies.mjs';
import {generateAppCss} from './css.mjs';
import {kitForApp, kitImportsPlugin} from './kits.mjs';
import {tailwindPlugin} from './tailwind.mjs';

// Hydra's own runtime packages stay external and resolve to the host copy.
export const hostExternals = ['@438d/hydb', '@438d/hydb/*', '@438d/hyapp', '@438d/hyapp/*', 'zod'];
// `kit` (see kits.mjs) decides which `@hydra/app-kit/*` modules resolve; `directory`
// enables the kit's app-relative import prefixes.
export function resolutionOptions(kitDirectory, kit, directory) {
  return {logLevel: 'silent', nodePaths: [path.resolve(kitDirectory, '../node_modules'), path.resolve(kitDirectory, '../../node_modules')],
    plugins: kit ? [kitImportsPlugin(kit, directory)] : []};
}
// Compiles the kit's framework JSX. React uses esbuild's automatic runtime;
// Solid needs its Babel preset.
function jsxOptions(kit) {
  if (kit.compiler.jsx === 'automatic') return {options: {jsx: 'automatic', jsxImportSource: kit.compiler.jsxImportSource}, plugins: []};
  return {options: {}, plugins: [{name: 'solid', setup(builder) {
    builder.onLoad({filter: /\.tsx$/}, async ({path: filename}) => {
      const ts = await transform(await readFile(filename, 'utf8'), {loader: 'tsx', jsx: 'preserve'});
      const js = await transformAsync(ts.code, {filename, presets: [[solid, {generate: 'dom'}]], configFile: false, babelrc: false});
      return {contents: js.code, loader: 'js'};
    });
  }}]};
}

// npm packages are bundled into the frontend and server output. Server packages
// with native code or install scripts (or depending on one) stay external and
// are copied into the bundle's node_modules with their dependencies.
/**
 * Compiles Hydra's app bootstrap. Packages keep a copy, but Hydra serves its
 * own current build to apps that speak the same contract (src/contract.ts).
 */
export async function buildBootstrap(kitDirectory, outfile) {
  await build({...resolutionOptions(kitDirectory), entryPoints: [path.join(kitDirectory, 'src/bootstrap.ts')], outfile, bundle: true, platform: 'browser', format: 'iife', target: 'es2022', define: {'process.env.NODE_ENV': '"production"', 'process.env.HYOS_BOOT_TRACE': '"0"'}});
}
export async function buildApp(directory, options = {}) {
  const kitDirectory = options.kitDirectory || fileURLToPath(new URL('..', import.meta.url));
  directory = realpathSync(path.resolve(directory)); // esbuild reports canonical paths
  const kit = await kitForApp(kitDirectory, directory);
  const {plugins: resolvePlugins, ...resolution} = resolutionOptions(kitDirectory, kit, directory);
  const jsx = jsxOptions(kit);
  const manifest = manifestSchema.parse(JSON.parse(await readFile(path.join(directory, 'app.json'), 'utf8')));
  const entry = name => {
    const target = path.resolve(directory, name);
    if (!target.startsWith(directory + path.sep)) throw new Error('App entries must be inside the app directory');
    return target;
  };
  const output = path.join(directory, '.hydra');
  const analysis = createNativeAnalysis(directory, {hostPackages: kit.hostPackages}), native = new Set(), used = new Set();
  await rm(output, {recursive: true, force: true});
  await mkdir(path.join(output, 'public'), {recursive: true});
  const failure = error => {throw new Error('Build failed:\n' + (error.errors?.map(item => item.text).join('\n') || error.message));};
  await build({...resolution, ...jsx.options, entryPoints: [entry(manifest.frontend)], outfile: path.join(output, 'public/main.js'),
    bundle: true, platform: 'browser', format: 'esm', target: 'es2022', conditions: ['browser'],
    define: {'process.env.NODE_ENV': '"production"', 'process.env.HYOS_BOOT_TRACE': '"0"'},
    plugins: [...resolvePlugins, analysis.plugin({target: 'browser'}), ...(kit.css === 'tailwind' ? [tailwindPlugin({directory, kit})] : []), ...jsx.plugins],
  }).catch(failure);
  // Styles written with css() from @hydra/app-kit/css: Panda extracts them from
  // the source and they join the bundle's stylesheet (in cascade layers, so
  // kit components keep their own styling).
  const appCss = kit.css === 'panda' ? await generateAppCss(directory, {kitDirectory}).catch(failure) : '';
  if (appCss.includes('@layer utilities')) {
    const stylesheet = path.join(output, 'public/main.css');
    const bundled = await readFile(stylesheet, 'utf8').catch(() => '');
    await writeFile(stylesheet, bundled + (bundled ? '\n' : '') + appCss);
  }
  // Keep server handlers out of the browser bundle.
  await build({...resolution, entryPoints: [entry(manifest.server)], outfile: path.join(output, 'server.mjs'),
    bundle: true, platform: 'node', format: 'esm', external: hostExternals, target: 'node24',
    plugins: [...resolvePlugins, analysis.plugin({target: 'node', used, native})]}).catch(failure);
  const dependencies = {native: [...native].map(analysis.relative).sort(), installed: [], devOnly: await devOnlyImports(directory, analysis, used)};
  if (native.size) {
    dependencies.installed = await copyNative(directory, analysis, native, output);
    await writeNativeRecord(output, {packages: dependencies.native, installed: dependencies.installed, modules: process.versions.modules, platform: process.platform, arch: process.arch});
  }
  await buildBootstrap(kitDirectory, path.join(output, 'bootstrap.js'));
  await writeFile(path.join(output, 'runtime.json'), JSON.stringify({contract: APP_CONTRACT}));
  const title = manifest.name.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
  const css = await readFile(path.join(output, 'public/main.css')).then(() => '<link rel="stylesheet" href="/main.css">', () => '');
  await writeFile(path.join(output, 'public/index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>${css}</head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>`);
  await writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await copySource(directory, path.join(output, 'source'));
  return {manifest, output, dependencies};
}
