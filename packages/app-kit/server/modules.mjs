import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';
import {identifier, manifestSchema} from '../src/protocol.ts';
import {commitSchema, createRemoteRegistries} from './remote-registry.mjs';
import {isRemote, remoteUrl} from './remote-url.mjs';
import {readSource, writeSource} from './source.mjs';

// Modules are app-kit apps published in a registry folder of a local or public Git
// repository: `<repo>/<path>/index.json`
// lists them, and each entry is an app source directory (app.json, package.json,
// package-lock.json, frontend, server). Installing one validates and builds a
// frozen copy exactly like an agent's apps_validate, then installs or updates it
// through the app service. Modules never ship inside Hydra itself.
export const registryIndexSchema = z.object({
  format: z.literal(1),
  modules: z.array(z.object({id: identifier, path: z.string().min(1).max(200)}).strict()).max(200),
}).strict();
const settingsSchema = z.object({repo: z.string().trim().min(1).max(4096), path: z.string().trim().max(1024), branch: z.string().trim().min(1).max(250).optional()}).strict();
const idInput = z.object({id: identifier}).strict();
// Module server code runs as the user: installing, updating and turning on
// automatic updates each carry the user's explicit consent from the shell.
const consentMessage = 'This runs module code with your user permissions. Approve it first.';
const consent = z.literal(true, {error: consentMessage});
// `commit` is the remote registry commit the user was shown.
const installInput = idInput.extend({consent, commit: commitSchema.optional()}).strict();
const autoUpdateInput = z.object({id: identifier, enabled: z.boolean(), consent: consent.optional()}).strict()
  .refine(value => !value.enabled || value.consent, consentMessage);
// Per-module choices that outlive installs, keyed by module id.
const preferencesSchema = z.object({autoUpdate: z.record(identifier, z.boolean()).default({})}).strict();
// How often installed modules are compared with the registry. Reading index.json
// and each app.json is cheap; a build only starts when a version changed.
export const UPDATE_CHECK_MS = 60_000;
// A remote registry is asked for new commits less often, and only while an
// installed module updates automatically. Opening Settings › Modules also asks.
export const REMOTE_CHECK_MS = 60 * 60_000;

const inside = (root, target) => target === root || target.startsWith(root + path.sep);

export function createModuleRegistry({directory, kitDirectory, apps, defaultRegistry, build, notify = () => {}, checkInterval = UPDATE_CHECK_MS, remoteInterval = REMOTE_CHECK_MS}) {
  const settingsFile = path.join(directory, 'modules', 'registry.json');
  const preferencesFile = path.join(directory, 'modules', 'preferences.json');
  const builds = path.join(directory, 'modules', 'builds');
  // At most one install/update/remove per module; failures stay visible until retried.
  const jobs = new Map();
  const controller = new AbortController();
  const remotes = createRemoteRegistries({directory: path.join(directory, 'modules', 'remote'), signal: controller.signal, changed: () => notify({modules: true})});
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
  function normalize(value) {
    if (!isRemote(value.repo)) {
      if (!path.isAbsolute(value.repo)) throw new Error('The registry repository must be an https:// address or an absolute path.');
      if (value.branch) throw new Error('A branch can only be chosen for an https:// repository. A local folder is used as it is.');
      return value;
    }
    const folder = path.posix.normalize(value.path || '.').replace(/^\.?\/+|\/+$/g, '');
    if (folder === '..' || folder.startsWith('../')) throw new Error('The registry folder must be inside its repository.');
    return {...value, repo: remoteUrl(value.repo), path: folder === '.' ? '' : folder};
  }
  // Where the registry can be read now. A remote one is its downloaded snapshot
  // at `commit`, or the newest; `root` is missing until the first download.
  async function locate(commit) {
    const saved = await settings();
    if (!saved) throw new Error('Choose a module registry: a repository and the folder inside it.');
    const registry = normalize(saved);
    if (isRemote(registry.repo)) {
      const remote = await remotes.status(registry), wanted = commit ?? remote.commit;
      return {registry, remote, root: wanted ? await remotes.snapshot(registry, wanted) : undefined};
    }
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
    let registry, root, remote, entries = [], error;
    try {
      registry = await settings();
      // No registry chosen yet is not an error.
      if (registry) {({registry, root, remote} = await locate()); if (root) entries = await readEntries(root);}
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
    return {registry: registry ?? null, root: remote ? null : root ?? null, ...(remote ? {remote} : {}), modules, ...(error ? {error} : {})};
  }
  async function defaultBuild(frozen, signal) {
    if (!kitDirectory) throw new Error('This Hydra build cannot build modules.');
    const {checkApp} = await import(pathToFileURL(path.join(kitDirectory, 'tools/validate.mjs')).href);
    await checkApp(frozen, {kitDirectory, signal});
    const {buildApp} = await import(pathToFileURL(path.join(kitDirectory, 'tools/build.mjs')).href);
    return buildApp(frozen, {kitDirectory});
  }
  async function install(id, signal, commit) {
    const {root} = await locate(commit);
    if (!root) throw new Error('The registry has not been downloaded yet.');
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
  function start(action, id, {auto, commit} = {}) {
    const current = jobs.get(id);
    if (current?.state === 'running') throw new Error(`Module ${id} is already being changed.`);
    const job = {action, state: 'running', startedAt: Date.now(), ...(auto ? {auto: {from: auto.from, to: auto.to}} : {})};
    if (!auto) failedVersions.delete(id);
    jobs.set(id, job); notify({modules: true});
    const run = action === 'remove' ? remove(id) : install(id, controller.signal, commit);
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
        let located = await locate();
        if (located.remote && Date.now() - remotes.lastAttempt(located.registry) >= remoteInterval) {
          const [installed, prefs] = await Promise.all([apps.request({type: 'list'}), preferences()]);
          if (!installed.some(app => autoUpdateFor(prefs, app.manifest.id))) return [];
          await remotes.refresh(located.registry);
          located = await locate(); // The registry may also have been changed meanwhile.
        }
        if (!located.root) return [];
        const [entries, installed, prefs] = await Promise.all([readEntries(located.root), apps.request({type: 'list'}), preferences()]);
        const started = [];
        for (const entry of entries) {
          const app = installed.find(value => value.manifest.id === entry.id);
          if (!app || !entry.manifest || app.manifest.version === entry.manifest.version) continue;
          if (!autoUpdateFor(prefs, entry.id) || jobs.get(entry.id)?.state === 'running' || failedVersions.get(entry.id) === entry.manifest.version) continue;
          started.push(start('install', entry.id, {auto: {from: app.manifest.version, to: entry.manifest.version}, commit: located.remote?.commit}));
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
    install: (id, commit) => start('install', idInput.parse({id}).id, {commit}),
    remove: id => start('remove', idInput.parse({id}).id),
    // Resolves when every update it started finishes (tests).
    checkForUpdates: () => checkForUpdates().then(() => {}),
    // Resolves when a remote registry was asked for new commits (tests).
    refresh: async () => {const {registry, remote} = await locate(); if (remote) await remotes.refresh(registry);},
    async request(route, body) {
      if (route === '/modules' && body === undefined) return catalog();
      // Returns at once; `remote.refreshing` tells the shell to poll.
      if (route === '/modules/refresh') {
        const {registry, remote} = await locate().catch(() => ({})); // Reported by the catalog.
        if (remote) void remotes.refresh(registry);
        return catalog();
      }
      if (route === '/modules/registry') {
        const value = normalize(settingsSchema.parse(body)), remote = isRemote(value.repo);
        if (!remote && !(await stat(value.repo).catch(() => undefined))?.isDirectory()) throw new Error('The registry repository folder does not exist.');
        // Standing approval covers the registry it was given for, not a new source.
        const previous = await settings();
        if (previous?.repo !== value.repo || previous?.path !== value.path || previous?.branch !== value.branch) await writeJson(preferencesFile, {...await preferences(), autoUpdate: {}});
        await writeJson(settingsFile, value);
        if (remote) void remotes.refresh(value); else void checkForUpdates();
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
        const installing = route === '/modules/install', {id, commit} = (installing ? installInput : idInput).parse(body);
        if (installing && !commit && (await locate()).remote) throw new Error('Refresh the registry and approve the version it shows.');
        void start(installing ? 'install' : 'remove', id, {commit});
        return catalog();
      }
      throw new Error('Unknown module request.');
    },
    close() {clearTimeout(timer); controller.abort(new Error('Hydra is closing'));},
  };
}
