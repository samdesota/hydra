import {readAppGuides} from '../../app-kit/server/guides.mjs';
import {build} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {mkdir, rm, symlink, cp, chmod, readFile, access} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import {createRequire} from 'node:module';
const root = fileURLToPath(new URL('../../../', import.meta.url));
// `release` leaves out every path into this checkout: a distributed app has no
// developer Google client and takes modules from Hydra's public repository.
const publicRepository = 'https://github.com/samdesota/hydra';
export async function prepareWorker(destination = path.join(root, '.local/agents-worker'), packageRuntime = false, release = false) {
  // Reference the ignored file in the main checkout, including from linked worktrees.
  // Only its path enters the bundle; credentials stay on the local machine.
  let checkout = root;
  try {checkout = path.dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim());} catch {}
  const localClient = path.join(checkout, '.local/connectors/google-client.json');
  await mkdir(destination, {recursive: true});
  await build({entryPoints: [path.join(root, 'packages/agents/server/worker.mjs')], outfile: path.join(destination, 'worker.mjs'),
    define: {HYDRA_LOCAL_GOOGLE_CLIENT_FILE: JSON.stringify(release ? '' : localClient), HYDRA_MODULE_REPO: JSON.stringify(release ? publicRepository : root)},
    bundle: true, platform: 'node', format: 'esm', target: 'node24', packages: 'external'});
  const kit = path.join(destination, 'app-kit');
  for (const name of ['src', 'ui', 'starter', 'guides', 'kits']) await cp(path.join(root, 'packages/app-kit', name), path.join(kit, name), {recursive: true, filter: value => !['.hydra', 'node_modules'].includes(path.basename(value))});
  await mkdir(path.join(kit, 'server'), {recursive: true});
  await cp(path.join(root, 'packages/app-kit/server/definition.ts'), path.join(kit, 'server/definition.ts'));
  await build({entryPoints: [path.join(root, 'packages/app-kit/tools/validate.mjs')], outfile: path.join(kit, 'tools/validate.mjs'), bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24'});
  await build({entryPoints: [path.join(root, 'packages/app-kit/tools/build.mjs')], outfile: path.join(kit, 'tools/build.mjs'), bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24'});
  await cp(path.join(root, 'packages/agents/server/whiteboard-mcp-bridge.mjs'), path.join(destination, 'whiteboard-mcp-bridge.mjs'));
  // Runs as its own process beside the worker (app-kit/server/remote-registry.mjs).
  await build({entryPoints: [path.join(root, 'packages/app-kit/server/git-fetch.mjs')], outfile: path.join(destination, 'git-fetch.mjs'), bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24'});
  for (const name of ['node', 'node_modules', 'npm']) await rm(path.join(destination, name), {recursive: true, force: true});
  if (packageRuntime) {
    await cp(process.execPath, path.join(destination, 'node')); await chmod(path.join(destination, 'node'), 0o755);
    await copyDependencies(destination);
    // App validation runs npm with this Node; ship npm beside it (worker finds node/../npm).
    const npm = path.join(path.dirname(process.execPath), '../lib/node_modules/npm');
    await access(path.join(npm, 'bin/npm-cli.js')).catch(() => {throw new Error('Packaging requires the npm that ships with this Node: ' + npm);});
    await cp(npm, path.join(destination, 'npm'), {recursive: true, dereference: true});
  } else {
    await symlink(process.execPath, path.join(destination, 'node'));
    await symlink(path.join(root, 'node_modules'), path.join(destination, 'node_modules'));
  }
  // Hydra serves this bootstrap to every installed app (app-kit/src/contract.ts).
  const {buildBootstrap} = await import(pathToFileURL(path.join(root, 'packages/app-kit/tools/build.mjs')).href);
  await buildBootstrap(kit, path.join(kit, 'bootstrap.js'));
  // Fail the build if the runtime dependency no longer ships its guide, or a
  // kit's descriptor or guide is missing.
  await readAppGuides(kit, {kits: 'all'});
  console.log('Browser agent runtime ready:', destination);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = process.argv.indexOf('--package');
  await prepareWorker(index === -1 ? undefined : process.argv[index + 1], index !== -1, process.argv.includes('--release'));
}

// Copy only the worker's runtime dependency graph, preserving nested versions
// and SDK platform executables without shipping workspace/dev-tool symlinks.
async function copyDependencies(destination) {
  const copied = new Set();
  async function copy(name, from, optional = false) {
    const require = createRequire(from);
    let source;
    for (const base of require.resolve.paths(name) || []) {
      const candidate = path.join(base, name);
      if (await access(path.join(candidate, 'package.json')).then(() => true, () => false)) {source = candidate; break;}
    }
    if (!source) {if (optional) return; throw new Error(`Missing worker dependency: ${name}`);}
    if (copied.has(source)) return; copied.add(source);
    const relative = path.relative(path.join(root, 'node_modules'), source);
    if (relative.startsWith('..')) throw new Error('Install worker dependencies inside the worktree before packaging.');
    const target = path.join(destination, 'node_modules', relative);
    await cp(source, target, {recursive: true, verbatimSymlinks: true, filter: value => value !== path.join(source, 'node_modules')});
    const manifest = path.join(source, 'package.json'), pkg = JSON.parse(await readFile(manifest, 'utf8'));
    for (const dependency of Object.keys(pkg.dependencies || {})) await copy(dependency, manifest, false);
    for (const dependency of Object.keys(pkg.optionalDependencies || {})) await copy(dependency, manifest, true);
    for (const dependency of Object.keys(pkg.peerDependencies || {})) await copy(dependency, manifest, true);
  }
  for (const name of ['@438d/hydb', '@438d/hyapp', 'zod', 'sharp', 'solid-js', '@solidjs/router', 'esbuild', '@babel/core', 'babel-preset-solid', '@pandacss/dev', '@pandacss/preset-base',
    // The react-shadcn app kit: React, shadcn/ui's packages and Tailwind CSS v4.
    'react', 'react-dom', 'react-router', '@types/react', '@types/react-dom', 'radix-ui', 'cn', 'class-variance-authority', 'clsx', 'tailwind-merge', 'lucide-react',
    '@base-ui/react', '@shadcn/react', 'cmdk', 'date-fns', 'embla-carousel-react', 'input-otp', 'react-day-picker', 'react-hook-form', '@hookform/resolvers',
    'react-resizable-panels', 'recharts', 'sonner', 'vaul',
    'tailwindcss', 'tw-animate-css', '@tailwindcss/node', '@tailwindcss/oxide', 'typescript', '@types/node', '@openai/codex-sdk', '@anthropic-ai/claude-agent-sdk', '@playwright/mcp', 'playwright', '@modelcontextprotocol/sdk', 'ws', 'isomorphic-git']) {
    await copy(name, path.join(root, 'packages/agents/package.json'));
  }
}
