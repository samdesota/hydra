import {realpathSync} from 'node:fs';
import {access, cp, lstat, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {builtinModules} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runNpm} from '../server/npm.mjs';

// Hydra supplies these at runtime. A second copy would split framework state
// (Solid reactivity, React hooks), Zod schema identity and the HyDB gateway, so
// apps always use the host's. Each app kit adds its own (tools/kits.mjs); this
// default list is the original Solid kit's and the server runtime's.
export const hostPackages = ['solid-js', '@solidjs/router', 'zod', '@438d/hydb', '@438d/hyapp', '@types/node'];
const reservedBy = names => name => (names.includes(name) && !name.startsWith('@types/')) || name.startsWith('@438d/') || name.startsWith('@hydra/');
const exists = target => access(target).then(() => true, () => false);
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const dependencyFields = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

export function hostModulesDirectory() {
  let modules = path.dirname(fileURLToPath(import.meta.resolve('@438d/hyapp')));
  while (path.basename(modules) !== 'node_modules' && modules !== path.dirname(modules)) modules = path.dirname(modules);
  if (path.basename(modules) !== 'node_modules') throw new Error('App runtime dependencies unavailable');
  return modules;
}

// Link host packages into an app's node_modules, replacing any copy npm placed
// there (for example an auto-installed peer dependency).
export async function linkHostPackages(modules, hostModules = hostModulesDirectory(), names = hostPackages) {
  await mkdir(modules, {recursive: true});
  for (const name of names) {
    const source = path.join(hostModules, name), target = path.join(modules, name);
    if (!await exists(source)) continue;
    await rm(target, {recursive: true, force: true}); await mkdir(path.dirname(target), {recursive: true});
    await symlink(source, target, 'dir');
  }
}

// Hydra once ran its processes quarantined, so packages installed by an older
// version (or a worker started by one) may still carry com.apple.quarantine.
// Gatekeeper refuses to load ad-hoc signed native addons such as sharp's while
// they do. Lockfile-verified npm packages are not browser downloads: clear the
// flag before loading them.
export async function clearQuarantine(folder) {
  if (process.platform !== 'darwin' || !await exists(folder)) return;
  await promisify(execFile)('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', folder], {timeout: 120000, maxBuffer: 8 * 1024 * 1024})
    .catch(error => {throw new Error('Could not clear the macOS quarantine flag from npm packages: ' + (error.stderr || error.message));});
}

// Install exactly the locked packages without running any package scripts.
// `declarable` host packages may also appear in package.json (a component CLI
// adds them); they install from the lockfile, then the host copy replaces them.
export async function installDependencies(directory, {signal, hostPackages: names = hostPackages, declarable = []} = {}) {
  const pkg = await readJson(path.join(directory, 'package.json')).catch(error => {if (error.code === 'ENOENT') return {}; throw error;});
  const declared = [...new Set(dependencyFields.flatMap(field => Object.keys(pkg[field] || {})))];
  const conflicts = declared.filter(reservedBy(names)).filter(name => !declarable.includes(name));
  const hostSupplied = declared.filter(name => declarable.includes(name) && names.includes(name)).sort();
  if (conflicts.length) throw new Error(`Hydra provides ${conflicts.join(', ')}. Remove ${conflicts.length > 1 ? 'them' : 'it'} from package.json (npm uninstall ${conflicts.join(' ')}) and import the host version.`);
  const modules = path.join(directory, 'node_modules');
  await rm(modules, {recursive: true, force: true});
  if (declared.length) {
    if (!await exists(path.join(directory, 'package-lock.json'))) throw new Error('package.json declares dependencies but package-lock.json is missing. Run npm install in the working copy and keep package-lock.json.');
    try {await runNpm(['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--loglevel=error'], {cwd: directory, signal});}
    catch (error) {throw new Error('Installing npm packages failed. If package.json changed, run npm install in the working copy so package-lock.json matches.\n' + (error.output || error.message));}
  }
  await clearQuarantine(modules);
  await linkHostPackages(modules, undefined, names);
  return {packages: declared.length ? declared.sort() : [], hostSupplied};
}

// Native analysis. A package needs its own installed files (rather than being
// bundled) when it, or anything it depends on, has native code or install scripts.
export function createNativeAnalysis(directory, {hostPackages: names = hostPackages} = {}) {
  directory = realpathSync(directory); // esbuild reports canonical paths (/private/var on macOS)
  const modules = path.join(directory, 'node_modules');
  const manifests = new Map(), own = new Map(), closures = new Map();
  const isHost = dir => names.some(name => dir === path.join(modules, name));
  const isApp = dir => dir.startsWith(modules + path.sep) && !isHost(dir);
  async function manifest(dir) {
    if (!manifests.has(dir)) manifests.set(dir, readJson(path.join(dir, 'package.json')).catch(() => ({})));
    return manifests.get(dir);
  }
  // Node's lookup: the nearest node_modules/<name> walking up from a folder.
  async function locate(name, from) {
    for (let folder = from; ; folder = path.dirname(folder)) {
      if (path.basename(folder) !== 'node_modules') {
        const candidate = path.join(folder, 'node_modules', name);
        if (await exists(path.join(candidate, 'package.json'))) return candidate;
      }
      if (folder === path.dirname(folder) || folder === directory) return undefined;
    }
  }
  async function hasBinary(dir, depth = 0) {
    if (depth > 8) return false;
    for (const entry of await readdir(dir, {withFileTypes: true}).catch(() => [])) {
      if (entry.name === 'node_modules') continue;
      if (entry.isFile() && entry.name.endsWith('.node')) return true;
      if (entry.isDirectory() && await hasBinary(path.join(dir, entry.name), depth + 1)) return true;
    }
    return false;
  }
  // Compiled code only: these can never run in the browser renderer.
  async function compiled(dir) {
    const pkg = await manifest(dir);
    return Boolean(pkg.gypfile) || await exists(path.join(dir, 'binding.gyp')) || await hasBinary(dir);
  }
  async function ownNative(dir) {
    if (!own.has(dir)) own.set(dir, (async () => {
      const pkg = await manifest(dir);
      const scripts = ['preinstall', 'install', 'postinstall'].filter(name => pkg.scripts?.[name]);
      return {scripts: scripts.length > 0 || Boolean(pkg.gypfile) || await exists(path.join(dir, 'binding.gyp')), native: scripts.length > 0 || await compiled(dir)};
    })());
    return own.get(dir);
  }
  // Installed app packages reachable through package.json dependencies.
  async function closure(dir) {
    if (closures.has(dir)) return closures.get(dir);
    const seen = new Set(), queue = [dir];
    while (queue.length) {
      const current = queue.pop();
      if (seen.has(current)) continue;
      seen.add(current);
      const pkg = await manifest(current);
      for (const name of Object.keys({...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies})) {
        const found = await locate(name, current);
        if (found && isApp(found) && !seen.has(found)) queue.push(found);
      }
    }
    const result = [...seen].sort(); closures.set(dir, result); return result;
  }
  async function needsInstall(dir) {
    for (const member of await closure(dir)) if ((await ownNative(member)).native) return true;
    return false;
  }
  const packageName = specifier => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
  const builtin = specifier => specifier.startsWith('node:') || builtinModules.includes(packageName(specifier));
  // esbuild plugin: keep native packages external on the server and reject them
  // in the browser bundle. Records every app package the bundle imports.
  function plugin({target, used, native}) {
    return {name: 'app-npm-packages', setup(builder) {
      builder.onResolve({filter: /^[^./]/}, async args => {
        if (builtin(args.path) || path.isAbsolute(args.path) || !args.resolveDir) return undefined;
        const name = packageName(args.path), dir = await locate(name, args.resolveDir);
        if (!dir || !isApp(dir)) return undefined;
        used?.add(dir);
        if (target === 'browser') {
          if (await compiled(dir)) return {errors: [{text: `${name} contains native code and can only be imported by server code`}]};
          return undefined;
        }
        if (await needsInstall(dir)) {native?.add(dir); return {path: args.path, external: true};}
        return undefined;
      });
    }};
  }
  return {modules, plugin, closure, ownNative, relative: dir => path.relative(modules, dir).split(path.sep).join('/')};
}

// Run install scripts only for native packages the server or tests import.
export async function rebuildNative(directory, analysis, roots, {signal} = {}) {
  const names = new Set();
  for (const root of roots) for (const member of await analysis.closure(root)) {
    if ((await analysis.ownNative(member)).scripts) names.add((await readJson(path.join(member, 'package.json'))).name);
  }
  if (names.size) await runNpm(['rebuild', '--ignore-scripts=false', '--no-audit', '--no-fund', '--loglevel=error', ...[...names].sort()], {cwd: directory, signal})
    .catch(error => {throw new Error('Building native npm packages failed:\n' + (error.output || error.message));});
  if (names.size) await clearQuarantine(path.join(directory, 'node_modules'));
  return [...names].sort();
}

// Development-labelled packages that the server imports at runtime.
export async function devOnlyImports(directory, analysis, used) {
  const lock = await readJson(path.join(directory, 'package-lock.json')).catch(() => ({}));
  const names = [];
  for (const dir of used) {
    const key = 'node_modules/' + analysis.relative(dir);
    if (lock.packages?.[key]?.dev) names.push(key.slice('node_modules/'.length));
  }
  return names.sort();
}

// Copy native packages and everything they depend on into the bundle so an
// installation needs no npm, network or rebuild.
export async function copyNative(directory, analysis, roots, output) {
  const members = new Set();
  for (const root of roots) for (const member of await analysis.closure(root)) members.add(member);
  const copied = [...members].map(analysis.relative).sort();
  for (const relative of copied) {
    const source = path.join(analysis.modules, relative), target = path.join(output, 'node_modules', relative);
    if ((await lstat(source)).isSymbolicLink()) throw new Error(`Linked npm packages are unsupported: ${relative}`);
    await cp(source, target, {recursive: true, dereference: true, filter: value => value === source || !path.relative(source, value).split(path.sep).includes('node_modules')});
  }
  await clearQuarantine(path.join(output, 'node_modules'));
  return copied;
}
export async function writeNativeRecord(output, record) {await writeFile(path.join(output, 'native.json'), JSON.stringify(record, null, 2));}
