import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {rm, writeFile, readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {manifestSchema} from '../src/protocol.ts';
import {resolutionOptions, hostExternals} from './build.mjs';
import {installDependencies, createNativeAnalysis, rebuildNative} from './dependencies.mjs';
const exec = promisify(execFile);

// Host-owned config: app package scripts and compiler plugins are never run.
// npm installs the locked packages with scripts disabled; only native packages
// that the server or tests import get their install scripts run.
export async function checkApp(directory, {kitDirectory, signal}) {
  let modules = path.dirname(fileURLToPath(import.meta.resolve('typescript')));
  while (path.basename(modules) !== 'node_modules' && modules !== path.dirname(modules)) modules = path.dirname(modules);
  const {packages} = await installDependencies(directory, {signal});
  const tests = [];
  async function scan(folder) {
    for (const entry of await readdir(folder, {withFileTypes: true})) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const target = path.join(folder, entry.name);
      if (entry.isDirectory()) await scan(target);
      else if (/\.test\.(?:[mc]?js|tsx?)$/.test(entry.name)) tests.push(target);
    }
  }
  await scan(directory);
  let rebuilt = [];
  if (packages.length) {
    const manifest = manifestSchema.parse(JSON.parse(await readFile(path.join(directory, 'app.json'), 'utf8')));
    const analysis = createNativeAnalysis(directory), native = new Set();
    await build({...resolutionOptions(kitDirectory), entryPoints: [path.resolve(directory, manifest.server), ...tests], outdir: path.join(directory, '.hydra/analysis'), write: false,
      bundle: true, platform: 'node', format: 'esm', target: 'node24', external: hostExternals, plugins: [analysis.plugin({target: 'node', native})]})
      .catch(error => {throw new Error('Build failed:\n' + error.message);});
    rebuilt = await rebuildNative(directory, analysis, native, {signal});
  }
  const config = {compilerOptions: {target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: ['node'], strict: true, jsx: 'preserve', jsxImportSource: 'solid-js', noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true,
    paths: {'@hydra/app-kit': [path.join(kitDirectory, 'src/client.ts')], '@hydra/app-kit/solid': [path.join(kitDirectory, 'src/solid.ts')], '@hydra/app-kit/router': [path.join(kitDirectory, 'src/router.ts')], '@hydra/app-kit/ui': [path.join(kitDirectory, 'ui/index.ts')], '@hydra/app-kit/css': [path.join(kitDirectory, 'ui/css/index.ts')], '@hydra/app-kit/server': [path.join(kitDirectory, 'server/definition.ts')]}}, include: ['**/*.ts', '**/*.tsx'], exclude: ['node_modules', '.hydra']};
  const configPath = path.join(directory, '.hydra-typecheck.json'); await writeFile(configPath, JSON.stringify(config));
  try {await exec(process.execPath, [path.join(modules, 'typescript/bin/tsc'), '--project', configPath, '--pretty', 'false'], {cwd: directory, signal, timeout: 60000, maxBuffer: 2 * 1024 * 1024});}
  catch (error) {throw new Error('Typecheck failed:\n' + (error.stdout || error.message));}
  finally {await rm(configPath, {force: true});}
  const outputs = [];
  for (const [index, entry] of tests.entries()) {
    const outfile = path.join(directory, '.hydra/tests', index + '.mjs');
    await build({entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external', alias: {'@hydra/app-kit/server': path.join(kitDirectory, 'server/definition.ts'), '@hydra/app-kit/router': path.join(kitDirectory, 'src/router.ts'), '@hydra/app-kit/ui': path.join(kitDirectory, 'ui/index.ts'), '@hydra/app-kit/css': path.join(kitDirectory, 'ui/css/index.ts'), '@hydra/app-kit': path.join(kitDirectory, 'src/client.ts')}, logLevel: 'silent'});
    outputs.push(outfile);
  }
  let testOutput = '';
  const testEnv = {...process.env}; delete testEnv.NODE_TEST_CONTEXT;
  if (outputs.length) {
    try {testOutput = (await exec(process.execPath, ['--test', '--test-timeout=10000', ...outputs], {cwd: directory, env: testEnv, signal, timeout: 60000, maxBuffer: 2 * 1024 * 1024})).stdout;}
    catch (error) {throw new Error('App tests failed:\n' + (error.stdout || error.message));}
  }
  return {typecheck: 'passed', tests: {files: tests.map(file => path.relative(directory, file)), status: tests.length ? 'passed' : 'none', output: testOutput}, dependencies: {packages, rebuilt}};
}
