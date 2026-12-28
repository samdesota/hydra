import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';
import {identifier, manifestSchema} from '../src/protocol.ts';
import {readSource, writeSource} from './source.mjs';

// Modules are app-kit apps published in a registry folder: `<repo>/<path>/index.json`
// lists them, and each entry is an app source directory (app.json, package.json,
// package-lock.json, frontend, server). Installing one validates and builds a
// frozen copy exactly like an agent's apps_validate, then installs or updates it
// through the app service. Modules never ship inside Hydra itself.
export const registryIndexSchema = z.object({
  format: z.literal(1),
  modules: z.array(z.object({id: identifier, path: z.string().min(1).max(200)}).strict()).max(200),
}).strict();
const settingsSchema = z.object({repo: z.string().trim().min(1).max(4096), path: z.string().trim().max(1024)}).strict();
const idInput = z.object({id: identifier}).strict();
// Module server code runs as the user: installing, updating and turning on
// automatic updates each carry the user's explicit consent from the shell.
const consentMessage = 'This runs module code with your user permissions. Approve it first.';
const consent = z.literal(true, {error: consentMessage});
const installInput = idInput.extend({consent}).strict();
const autoUpdateInput = z.object({id: identifier, enabled: z.boolean(), consent: consent.optional()}).strict()
  .refine(value => !value.enabled || value.consent, consentMessage);
// Per-module choices that outlive installs, keyed by module id.
const preferencesSchema = z.object({autoUpdate: z.record(identifier, z.boolean()).default({})}).strict();
// How often installed modules are compared with the registry. Reading index.json
// and each app.json is cheap; a build only starts when a version changed.
export const UPDATE_CHECK_MS = 60_000;

const inside = (root, target) => target === root || target.startsWith(root + path.sep);

export function createModuleRegistry({directory, kitDirectory, apps, defaultRegistry, build, notify = () => {}, checkInterval = UPDATE_CHECK_MS}) {
  const settingsFile = path.join(directory, 'modules', 'registry.json');
  const preferencesFile = path.join(directory, 'modules', 'preferences.json');
  const builds = path.join(directory, 'modules', 'builds');
  // At most one install/update/remove per module; failures stay visible until retried.
  const jobs = new Map();
  const controller = new AbortController();
  // Registry versions an automatic update already failed on; retried only when
  // the version changes again or the user updates by hand.
  const failedVersions = new Map();
  // The last automatic update per module, shown quietly in Settings.
  const autoUpdated = new Map();
  async function preferences() {
    return readFile(preferencesFile, 'utf8').then(text => preferencesSchema.parse(JSON.parse(text)), error => {if (error.code === 'ENOENT') return preferencesSchema.parse({}); throw error;});
  }
  // Off unless the user approved automatic updates for that module.
  const autoUpdateFor = (prefs, id) => prefs.autoUpdate[id] ?? false;
  async function writeJson(file, value) {
    await mkdir(path.dirname(file), {recursive: true});
    await writeFile(file + '.tmp', JSON.stringify(value)); await rename(file + '.tmp', file);
  }
  async function settings() {
    const saved = await readFile(settingsFile, 'utf8').then(text => settingsSchema.parse(JSON.parse(text)), error => {if (error.code === 'ENOENT') return undefined; throw error;});
    return saved ?? defaultRegistry;
  }
  async function locate() {
    const registry = await settings();
    if (!registry) throw new Error('Choose a module registry: a local repository and the folder inside it.');
    if (!path.isAbsolute(registry.repo)) throw new Error('The registry repository must be an absolute path.');
    const repo = path.resolve(registry.repo), root = path.resolve(repo, registry.path || '.');
    if (!inside(repo, root)) throw new Error('The registry folder must be inside its repository.');
    return {registry, root};
  }
  async function readEntries(root) {
    const index = registryIndexSchema.parse(JSON.parse(await readFile(path.join(root, 'index.json'), 'utf8')));
    const seen = new Set();
    return Promise.all(index.modules.map(async entry => {
      if (seen.has(entry.id)) throw new Error(`Duplicate module in registry: ${entry.id}`);
      seen.add(entry.id);
      const source = path.resolve(root, entry.path);
      if (!inside(root, source) || source === root) throw new Error(`Module ${entry.id} must be a folder inside the registry.`);
      try {
        const manifest = manifestSchema.parse(JSON.parse(await readFile(path.join(source, 'app.json'), 'utf8')));
        if (manifest.id !== entry.id) throw new Error(`app.json id is ${manifest.id}`);
        return {id: entry.id, source, manifest};
      } catch (error) {return {id: entry.id, source, error: error instanceof Error ? error.message : String(error)};}
    }));
  }
  async function installedFor(id) {
    const installed = await apps.request({type: 'list'});
    return installed.find(app => app.manifest.id === id);
  }
  async function catalog() {
    let registry, root, entries = [], error;
    try {
      registry = await settings();
      // No registry chosen yet (release builds have no default) is not an error.
      if (registry) {({root} = await locate()); entries = await readEntries(root);}
    } catch (failure) {error = failure instanceof Error ? failure.message : String(failure);}
    const installed = await apps.request({type: 'list'});
    const prefs = await preferences().catch(() => preferencesSchema.parse({}));
    const modules = entries.map(entry => {
      const app = installed.find(value => value.manifest.id === entry.id), job = jobs.get(entry.id);
      return {
        id: entry.id,
        ...(entry.manifest ? {name: entry.manifest.name, version: entry.manifest.version, description: entry.manifest.description, contributes: entry.manifest.contributes} : {name: entry.id, error: entry.error}),
        ...(app ? {installed: {installationId: app.id, version: app.manifest.version}} : {}),
        updateAvailable: !!(app && entry.manifest && app.manifest.version !== entry.manifest.version),
        autoUpdate: autoUpdateFor(prefs, entry.id),
        ...(app && autoUpdated.get(entry.id)?.to === app.manifest.version ? {autoUpdated: autoUpdated.get(entry.id)} : {}),
        ...(job ? {job} : {}),
      };
    });
    return {registry: registry ?? null, root: root ?? null, modules, ...(error ? {error} : {})};
  }
  async function defaultBuild(frozen, signal) {
    if (!kitDirectory) throw new Error('This Hydra build cannot build modules.');
    const {checkApp} = await import(pathToFileURL(path.join(kitDirectory, 'tools/validate.mjs')).href);
    await checkApp(frozen, {kitDirectory, signal});
    const {buildApp} = await import(pathToFileURL(path.join(kitDirectory, 'tools/build.mjs')).href);
    return buildApp(frozen, {kitDirectory});
  }
  async function install(id, signal) {
    const {root} = await locate();
    const entry = (await readEntries(root)).find(value => value.id === id);
    if (!entry) throw new Error(`Module ${id} is not in the registry.`);
    if (entry.error) throw new Error(`Module ${id} is invalid: ${entry.error}`);
    // Freeze the source first so edits to the registry during a build cannot
    // produce a bundle that differs from what was checked.
    const frozen = path.join(builds, randomUUID());
    await writeSource(frozen, await readSource(entry.source));
    try {
      const built = await (build ?? defaultBuild)(frozen, signal);
      signal.throwIfAborted();
      const existing = await installedFor(id);
      return await apps.request({type: 'install', consent: true, directory: built.output, ...(existing ? {id: existing.id} : {})});
    } finally {await rm(frozen, {recursive: true, force: true});}
  }
  async function remove(id) {
    const existing = await installedFor(id);
    if (!existing) throw new Error(`Module ${id} is not installed.`);
    return apps.request({type: 'remove', id: existing.id});
  }
  function start(action, id, auto) {
    const current = jobs.get(id);
    if (current?.state === 'running') throw new Error(`Module ${id} is already being changed.`);
    const job = {action, state: 'running', startedAt: Date.now(), ...(auto ? {auto: {from: auto.from, to: auto.to}} : {})};
    if (!auto) failedVersions.delete(id);
    jobs.set(id, job); notify({modules: true});
    const run = action === 'remove' ? remove(id) : install(id, controller.signal);
    // Runs outside the worker's serialized request pipe; callers poll the catalog.
    const done = run.then(app => {
      if (jobs.get(id) === job) jobs.delete(id);
      if (auto) autoUpdated.set(id, {from: auto.from, to: app?.manifest?.version ?? auto.to, at: Date.now()});
    }, error => {
      if (auto) failedVersions.set(id, auto.to);
      if (jobs.get(id) === job) jobs.set(id, {...job, state: 'failed', error: error instanceof Error ? error.message : String(error)});
    }).finally(() => notify({modules: true}));
    return done;
  }
  // Starts an update for every installed module whose registry version changed
  // and whose automatic updates are on. Updates go through the same validated
  // install as the Update button: the installation, its data and open views stay,
  // and open views reload with the new code.
  let checking;
  function checkForUpdates() {
    checking ??= (async () => {
      try {
        const {root} = await locate();
        const [entries, installed, prefs] = await Promise.all([readEntries(root), apps.request({type: 'list'}), preferences()]);
        const started = [];
        for (const entry of entries) {
          const app = installed.find(value => value.manifest.id === entry.id);
          if (!app || !entry.manifest || app.manifest.version === entry.manifest.version) continue;
          if (!autoUpdateFor(prefs, entry.id) || jobs.get(entry.id)?.state === 'running' || failedVersions.get(entry.id) === entry.manifest.version) continue;
          started.push(start('install', entry.id, {from: app.manifest.version, to: entry.manifest.version}));
        }
        return await Promise.all(started);
      } catch {return [];} // An unreadable registry is reported by the catalog.
      finally {checking = undefined;}
    })();
    return checking;
  }
  let timer;
  if (checkInterval > 0) {
    const tick = () => {timer = setTimeout(() => {void checkForUpdates(); tick();}, checkInterval); timer.unref?.();};
    // The first check runs soon after startup, so a pulled registry applies quickly.
    timer = setTimeout(() => {void checkForUpdates(); tick();}, 5_000); timer.unref?.();
  }
  return {
    catalog,
    // Resolves when the job finishes (tests); requests return immediately and
    // check the user's consent.
    install: id => start('install', idInput.parse({id}).id),
    remove: id => start('remove', idInput.parse({id}).id),
    // Resolves when every update it started finishes (tests).
    checkForUpdates: () => checkForUpdates().then(() => {}),
    async request(route, body) {
      if (route === '/modules' && body === undefined) return catalog();
      if (route === '/modules/registry') {
        const value = settingsSchema.parse(body);
        if (!path.isAbsolute(value.repo)) throw new Error('The registry repository must be an absolute path.');
        const repo = await stat(value.repo).catch(() => undefined);
        if (!repo?.isDirectory()) throw new Error('The registry repository folder does not exist.');
        // Standing approval covers the registry it was given for, not a new source.
        const previous = await settings();
        if (previous?.repo !== value.repo || previous?.path !== value.path) await writeJson(preferencesFile, {...await preferences(), autoUpdate: {}});
        await writeJson(settingsFile, value);
        void checkForUpdates();
        return catalog();
      }
      if (route === '/modules/auto-update') {
        const {id, enabled} = autoUpdateInput.parse(body);
        const prefs = await preferences();
        await writeJson(preferencesFile, {...prefs, autoUpdate: {...prefs.autoUpdate, [id]: enabled}});
        if (enabled) {failedVersions.delete(id); void checkForUpdates();}
        return catalog();
      }
      if (route === '/modules/install' || route === '/modules/remove') {
        const installing = route === '/modules/install', {id} = (installing ? installInput : idInput).parse(body);
        void start(installing ? 'install' : 'remove', id);
        return catalog();
      }
      throw new Error('Unknown module request.');
    },
    close() {clearTimeout(timer); controller.abort(new Error('Hydra is closing'));},
  };
}
