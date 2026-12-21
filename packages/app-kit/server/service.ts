import {randomUUID} from 'node:crypto';
import {cp, mkdir, readFile, readdir, rename, rm, symlink, writeFile, access, lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseWire, stringifyWire} from '@438d/hyapp/wire';
import {z} from 'zod';
import {identifier, manifestSchema, type AppManifest} from '../src/protocol.ts';
import {APP_CONTRACT} from '../src/contract.ts';
import {appIconSchema, appIconInput, type AppIcon, type AppAppearance} from '../src/appearance.ts';
import {normalizeAppIcon} from './icon.ts';
import {copySource} from './source.mjs';
import {openApp} from './host.ts';
import type {AppAI} from './definition.ts';
import {clearQuarantine, linkHostPackages} from '../tools/dependencies.mjs';
import {runNpm} from './npm.mjs';
import {createAppLogs, type LogQuery} from './logs.ts';

export type InstalledApp = {id: string; manifest: AppManifest; icon?: AppIcon};
const recordSchema = z.object({id: identifier, manifest: manifestSchema, revision: z.uuid(), preview: z.boolean().optional(), displayName: z.string().trim().min(1).max(100).optional(), icon: appIconSchema.optional()});
const requestSchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('list')}),
  z.object({type: z.literal('update'), id: identifier, name: z.string().trim().min(1).max(100).optional(), icon: appIconInput.optional()}).strict(),
  z.object({type: z.literal('install'), directory: z.string().min(1), id: identifier.optional(), expectedRevision: z.uuid().optional(), preview: z.boolean().optional(),
    // The user agreed to run this code with their own permissions (see request()).
    consent: z.literal(true).optional()}),
  z.object({type: z.literal('open'), id: identifier}),
  z.object({type: z.literal('remove'), id: identifier}).strict(),
  z.object({type: z.literal('close'), capability: z.uuid()}),
  z.object({type: z.literal('call'), capability: z.uuid(), operation: z.string().max(100), input: z.string().max(32 * 1024 * 1024)}),
  // The hidden preview renderer (a privileged shell page) pulls queued commands and posts results.
  z.object({type: z.literal('previewHost.next')}).strict(),
  z.object({type: z.literal('previewHost.result'), id: z.uuid(), result: z.unknown().optional(), error: z.string().max(4000).optional()}).strict(),
]);
// runtime.json in a package: the bootstrap contract its bundle was built for (src/contract.ts).
const runtimeSchema = z.object({contract: z.number().int().min(1)}).passthrough();
const logReport = z.object({entries: z.array(z.object({level: z.enum(['debug', 'info', 'warn', 'error']), message: z.string().max(8000), time: z.number().optional()}).strict()).max(50)}).strict();
export type PreviewHostCommand = {app: string; route?: string; width?: number; height?: number; theme?: 'light' | 'dark'; reset?: boolean; capture?: boolean;
  act?: {type: 'click' | 'type' | 'press'; target?: string; text?: string; key?: string; submit?: boolean}};
type AppEventNotice = {capability?: string; subscription?: number; refresh?: boolean; appId?: string; appearance?: AppAppearance; previewHost?: boolean; previewClosed?: string; removed?: boolean};
// Requests come exclusively from the privileged shell through the native pipe.
// App renderers never receive this API or their capability's bearer token.
// Streaming function limits. Output the app has not read yet is buffered here;
// a stream whose reader stops draining it is stopped rather than growing forever.
export const streamLimits = {perView: 8, bufferBytes: 4 * 1024 * 1024, maxDurationMs: 15 * 60 * 1000};
// `bootstrap` supplies Hydra's current app bootstrap (built with the worker).
// Without it, every app runs the copy in its own package.
export async function createAppService(directory: string, notify: (event: AppEventNotice) => void = () => {}, options: {ai?: AppAI; previewHostTimeouts?: {pickup: number; total: number}; bootstrap?: () => Promise<string>} = {}) {
  const records = new Map<string, z.infer<typeof recordSchema>>();
  const runtimes = new Map<string, Awaited<ReturnType<typeof openApp>>>();
  const capabilities = new Map<string, {id: string; touched: number}>();
  const previews = new Map<string, {text: string; controls: unknown[]; errors: string[]; updatedAt: number}>();
  // Live queries keep their latest value. Streams (`read` set) hand over and
  // clear their buffered batch on each read, and finish after the final batch.
  type Subscription = {stop: () => void; value?: string; dirty: boolean; read?: () => {value: string; finished: boolean}; stream?: boolean};
  const subscriptions = new Map<string, Map<number, Subscription>>();
  const logs = createAppLogs();
  // Commands for the hidden preview renderer. Hydra's browser keeps an offscreen
  // shell page that renders previews; it is woken by an event and pulls work.
  const hostQueue: {id: string; command: PreviewHostCommand}[] = [];
  const hostWaiting = new Map<string, {resolve: (value: unknown) => void; reject: (error: Error) => void; picked: () => void}>();
  const hostTimeouts = options.previewHostTimeouts ?? {pickup: 15_000, total: 90_000};
  function revoke(capability: string) {
    for (const entry of subscriptions.get(capability)?.values() ?? []) entry.stop();
    subscriptions.delete(capability); previews.delete(capability); capabilities.delete(capability);
  }
  const registry = path.join(directory, 'registry'); await mkdir(registry, {recursive: true});
  for (const filename of await readdir(registry)) if (filename.endsWith('.json')) {
    const record = recordSchema.parse(JSON.parse(await readFile(path.join(registry, filename), 'utf8')));
    if (filename !== `${record.id}.json`) throw new Error('Invalid app registration');
    records.set(record.id, record);
  }
  // An interrupted publication either committed its registry pointer or restores
  // the pre-migration data. Never reopen partially migrated data with old code.
  const transactions = path.join(directory, 'transactions'); await mkdir(transactions, {recursive: true});
  for (const name of await readdir(transactions)) if (name.endsWith('.json')) {
    const transaction = JSON.parse(await readFile(path.join(transactions, name), 'utf8'));
    const id = identifier.parse(transaction.id), revision = z.uuid().parse(transaction.revision);
    const backup = path.join(transactions, revision), instance = path.join(directory, 'instances', id);
    if (records.get(id)?.revision !== revision) {
      await rm(instance, {recursive: true, force: true});
      if (transaction.hadData) await cp(backup, instance, {recursive: true});
    } else await rm(path.join(instance, 'host.lock'), {force: true});
    await rm(backup, {recursive: true, force: true}); await rm(path.join(transactions, name));
  }
  let modules = path.dirname(fileURLToPath(import.meta.resolve('@438d/hyapp')));
  while (path.basename(modules) !== 'node_modules' && modules !== path.dirname(modules)) modules = path.dirname(modules);
  if (path.basename(modules) !== 'node_modules') throw new Error('App runtime dependencies unavailable');
  const publicRecord = ({id, manifest, revision, preview, displayName, icon}: z.infer<typeof recordSchema>) => ({id, manifest: {...manifest, name: preview ? `Preview — ${displayName || manifest.name}` : displayName || manifest.name}, revision, ...(icon ? {icon} : {})});
  const packagePath = (record: z.infer<typeof recordSchema>) => path.join(directory, 'packages', record.revision);
  // Native npm packages are tied to the Node ABI they were built for. Rebuild
  // them in place after a Hydra Node upgrade, or ask for a fresh validation.
  async function checkNative(record: z.infer<typeof recordSchema>) {
    const file = path.join(packagePath(record), 'native.json');
    const native = await readFile(file, 'utf8').then(JSON.parse, (error: any) => {if (error.code === 'ENOENT') return undefined; throw error;});
    if (!native || (native.modules === process.versions.modules && native.platform === process.platform && native.arch === process.arch)) return;
    if (native.platform !== process.platform || native.arch !== process.arch) throw new Error(`This app's native npm packages were built for ${native.platform}-${native.arch}. Check it out and validate it again on this computer.`);
    const names = await Promise.all(native.installed.map((relative: string) => readFile(path.join(packagePath(record), 'node_modules', relative, 'package.json'), 'utf8').then(text => JSON.parse(text).name as string)));
    try {await runNpm(['rebuild', '--ignore-scripts=false', '--no-audit', '--no-fund', '--loglevel=error', ...new Set(names)], {cwd: packagePath(record)});}
    catch (error) {throw new Error(`This app's native npm packages could not be rebuilt for Node ${process.version}. Check it out and validate it again.\n${(error as Error).message}`);}
    await clearQuarantine(path.join(packagePath(record), 'node_modules'));
    await writeFile(file + '.tmp', JSON.stringify({...native, modules: process.versions.modules})); await rename(file + '.tmp', file);
  }
  async function runtime(record: z.infer<typeof recordSchema>) {
    let value = runtimes.get(record.id);
    if (!value) {
      // Installed links may point to a previous packaged worker. HyDB schemas
      // use module-local symbols, so app and host must load the same copy.
      const dependencies = path.join(packagePath(record), 'node_modules');
      const info = await lstat(dependencies).catch(error => {if (error.code === 'ENOENT') return undefined; throw error;});
      if (!info || info.isSymbolicLink()) {
        // Unlink the directory itself; never modify the old runtime through it.
        await rm(dependencies, {force: true});
        await symlink(modules, dependencies);
      } else await linkHostPackages(dependencies, modules);
      await checkNative(record);
      try {
        value = await logs.capture(record.id, async () => {
          const {default: definition} = await import(pathToFileURL(path.join(packagePath(record), 'server.mjs')).href);
          return openApp({definition, manifest: record.manifest, directory: path.join(directory, 'instances'), installationId: record.id, ai: options.ai});
        });
      } catch (error) {logs.add(record.id, 'backend', 'error', `App startup failed: ${errorText(error)}`); throw error;}
      runtimes.set(record.id, value);
    }
    return value;
  }
  // App documents run Hydra's current bootstrap when their package speaks the
  // same contract, so host-side behavior updates without republishing. A
  // package from before versioning (no runtime.json) is stamped with contract
  // 1 on its first launch: every bundle published so far relies only on that.
  async function bootstrapFor(record: z.infer<typeof recordSchema>) {
    const own = () => readFile(path.join(packagePath(record), 'bootstrap.js'), 'utf8');
    if (!options.bootstrap) return own();
    const file = path.join(packagePath(record), 'runtime.json');
    let runtime = await readFile(file, 'utf8').then(text => runtimeSchema.parse(JSON.parse(text)), (error: any) => {if (error.code === 'ENOENT') return undefined; throw error;});
    if (!runtime) {
      runtime = {contract: 1, migratedAt: Date.now()};
      await writeFile(file + '.tmp', JSON.stringify(runtime)); await rename(file + '.tmp', file);
      logs.add(record.id, 'frontend', 'info', 'This app was published before Hydra versioned its app bootstrap. It now runs Hydra’s current bootstrap (contract 1); its code and data are unchanged.');
    }
    if (runtime.contract !== APP_CONTRACT) return own();
    try {return await options.bootstrap();}
    catch (error) {
      logs.add(record.id, 'frontend', 'error', `Hydra’s app bootstrap is unavailable, so this app runs the copy it was published with: ${errorText(error)}`);
      return own();
    }
  }
  let tail: Promise<unknown> = Promise.resolve(), closed = false;
  async function handle(value: unknown) {
    if (closed) throw new Error('App service is closed');
    const input = requestSchema.parse(value);
    for (const [key, entry] of capabilities) if (Date.now() - entry.touched > 24 * 60 * 60 * 1000) revoke(key);
    if (input.type === 'list') return [...records.values()].filter(record => !record.preview).map(publicRecord);
    if (input.type === 'update') {
      const previous = records.get(input.id); if (!previous || previous.preview) throw new Error('App installation not found');
      const record = {...previous, ...(input.name !== undefined ? {displayName: input.name} : {}), ...(input.icon !== undefined ? {icon: await normalizeAppIcon(input.icon)} : {})};
      const pending = path.join(registry, record.id + '.tmp');
      await writeFile(pending, JSON.stringify(record)); await rename(pending, path.join(registry, record.id + '.json'));
      records.set(record.id, record);
      const result = publicRecord(record);
      notify({appId: record.id, appearance: {name: result.manifest.name, icon: result.icon}});
      return result;
    }
    if (input.type === 'install') {
      if (!path.isAbsolute(input.directory)) throw new Error('Choose an absolute app bundle directory');
      const manifest = manifestSchema.parse(JSON.parse(await readFile(path.join(input.directory, 'manifest.json'), 'utf8')));
      const previous = input.id ? records.get(input.id) : undefined;
      if (input.id && !previous) throw new Error('App installation not found');
      if (input.expectedRevision && previous?.revision !== input.expectedRevision) throw new Error('App changed since checkout. Check out the latest revision and reapply your edits.');
      if (previous && previous.manifest.id !== manifest.id) throw new Error('An update must keep the same app ID');
      const record = {id: previous?.id || `app-${randomUUID()}`, manifest, revision: randomUUID(), preview: input.preview, displayName: previous?.displayName, icon: previous?.icon};
      const destination = packagePath(record); await mkdir(destination, {recursive: true});
      const instance = path.join(directory, 'instances', record.id), backup = path.join(transactions, record.revision);
      const journal = path.join(transactions, record.revision + '.json');
      let hadData = false, journaled = false, committed = false;
      const refreshed: string[] = [];
      try {
        for (const file of ['server.mjs', 'bootstrap.js', 'public/main.js', 'public/main.css']) {
          const bytes = await readFile(path.join(input.directory, file)).catch(error => {if (file.endsWith('.css') && error.code === 'ENOENT') return Buffer.from(''); throw error;});
          if (bytes.length > 16 * 1024 * 1024) throw new Error('App bundle file is too large');
          await mkdir(path.dirname(path.join(destination, file)), {recursive: true});
          await writeFile(path.join(destination, file), bytes);
        }
        // Bundles built before versioning have none; they are stamped on first launch.
        const runtimeFile = await readFile(path.join(input.directory, 'runtime.json'), 'utf8').catch(error => {if (error.code === 'ENOENT') return undefined; throw error;});
        if (runtimeFile !== undefined) await writeFile(path.join(destination, 'runtime.json'), JSON.stringify(runtimeSchema.parse(JSON.parse(runtimeFile))));
        if (await access(path.join(input.directory, 'source')).then(() => true, () => false)) await copySource(path.join(input.directory, 'source'), path.join(destination, 'source'));
        // Bundles with native npm packages carry them prebuilt; link host packages beside them.
        if (await access(path.join(input.directory, 'native.json')).then(() => true, () => false)) {
          await cp(path.join(input.directory, 'node_modules'), path.join(destination, 'node_modules'), {recursive: true, dereference: true});
          await cp(path.join(input.directory, 'native.json'), path.join(destination, 'native.json'));
          await writeFile(path.join(destination, 'package.json'), JSON.stringify({private: true, type: 'module'}));
          await clearQuarantine(path.join(destination, 'node_modules'));
          await linkHostPackages(path.join(destination, 'node_modules'), modules);
        } else await symlink(modules, path.join(destination, 'node_modules'));
        refreshed.push(...[...capabilities].filter(([, entry]) => entry.id === record.id).map(([key]) => key));
        // Updating revokes all existing views before changing executable code.
        for (const [key, entry] of capabilities) if (entry.id === record.id) revoke(key);
        await runtimes.get(record.id)?.close(); runtimes.delete(record.id);
        if (await access(path.join(instance, 'host.lock')).then(() => true, () => false)) throw new Error('App data is owned by another host; stop it before updating.');
        hadData = await access(instance).then(() => true, () => false);
        if (hadData) await cp(instance, backup, {recursive: true});
        await writeFile(journal + '.tmp', JSON.stringify({id: record.id, revision: record.revision, hadData}));
        await rename(journal + '.tmp', journal); journaled = true;
        await runtime(record); // Migrate and verify startup before publishing the registry pointer.
        const pending = path.join(registry, `${record.id}.tmp`);
        await writeFile(pending, JSON.stringify(record)); await rename(pending, path.join(registry, `${record.id}.json`));
        records.set(record.id, record); committed = true;
      } catch (error) {
        if (journaled && !committed) {
          await runtimes.get(record.id)?.close(); runtimes.delete(record.id);
          await rm(instance, {recursive: true, force: true});
          if (hadData) await cp(backup, instance, {recursive: true});
          await rm(journal, {force: true});
        }
        await rm(destination, {recursive: true, force: true});
        // A new preview never got an identity; let preview() report its output.
        if (input.preview && !previous && error instanceof Error) Object.assign(error, {attemptedId: record.id});
        throw error;
      } finally {
        // Leave a journal intact if restoration itself failed; startup retries it.
        if (committed) await rm(journal, {force: true});
        if (!await access(journal).then(() => true, () => false)) await rm(backup, {recursive: true, force: true});
        for (const capability of refreshed) notify({capability, refresh: true});
      }
      notify({appId: record.id, appearance: {name: publicRecord(record).manifest.name, icon: record.icon}});
      return publicRecord(record);
    }
    if (input.type === 'open') {
      const record = records.get(input.id); if (!record) throw new Error('App is not installed in this profile');
      if (capabilities.size >= 256) throw new Error('Too many open app views');
      await runtime(record); // Fail closed on migration errors before sending code.
      const [code, css] = await Promise.all(['main.js', 'main.css'].map(file => readFile(path.join(packagePath(record), 'public', file), 'utf8')));
      const capability = randomUUID(); capabilities.set(capability, {id: record.id, touched: Date.now()});
      return {...publicRecord(record), code, css, capability, bootstrap: await bootstrapFor(record)};
    }
    if (input.type === 'close') {revoke(input.capability); return null;}
    if (input.type === 'remove') {
      const record = records.get(input.id); if (!record || record.preview) throw new Error('App installation not found');
      // Let the app stop what it owns outside Hydra (for example helper
      // processes) first. A broken app must still be removable.
      try {await logs.capture(record.id, async () => (await runtime(record)).uninstall());}
      catch (error) {logs.add(record.id, 'backend', 'warn', `Uninstall hook failed: ${errorText(error)}`);}
      const views = [...capabilities].filter(([, entry]) => entry.id === record.id).map(([key]) => key);
      for (const key of views) revoke(key);
      await runtimes.get(record.id)?.close(); runtimes.delete(record.id);
      records.delete(record.id); logs.clear(record.id);
      await rm(path.join(registry, record.id + '.json'), {force: true});
      await rm(path.join(directory, 'instances', record.id), {recursive: true, force: true});
      await rm(packagePath(record), {recursive: true, force: true});
      // Open views reopen and report that the app is no longer installed.
      for (const capability of views) notify({capability, refresh: true});
      notify({appId: record.id, removed: true});
      return {removed: record.id};
    }
    if (input.type === 'previewHost.next') {
      const commands = hostQueue.splice(0);
      for (const {id} of commands) hostWaiting.get(id)?.picked();
      return commands;
    }
    if (input.type === 'previewHost.result') {
      const waiting = hostWaiting.get(input.id); if (!waiting) return null;
      if (input.error !== undefined) waiting.reject(new Error(input.error)); else waiting.resolve(input.result ?? null);
      return null;
    }
    const binding = capabilities.get(input.capability);
    if (!binding) throw new Error('App view expired or was updated. Reopen the app.');
    binding.touched = Date.now();
    const record = records.get(binding.id)!;
    const args = parseWire(input.input) as any;
    if (input.operation === 'preview.report') {
      const value = z.object({text: z.string().max(12000), controls: z.array(z.object({tag: z.string().max(20), name: z.string().max(200), label: z.string().max(200)})).max(80), errors: z.array(z.string().max(1000)).max(10)}).strict().parse(args);
      previews.set(input.capability, {...value, updatedAt: Date.now()}); return stringifyWire(null);
    }
    if (input.operation === 'logs.report') {
      for (const entry of logReport.parse(args).entries) logs.add(record.id, 'frontend', entry.level, entry.message);
      return stringifyWire(null);
    }
    const host = await runtime(record);
    return logs.capture(record.id, async () => {
    if (['subscribe', 'unsubscribe', 'subscription.read', 'stream'].includes(input.operation)) {
      if (!Number.isSafeInteger(args?.subscription) || args.subscription < 1) throw new Error('Invalid subscription');
      let views = subscriptions.get(input.capability);
      if (!views) {views = new Map(); subscriptions.set(input.capability, views);}
      const previous = views.get(args.subscription);
      if (input.operation === 'unsubscribe') {previous?.stop(); views.delete(args.subscription); return stringifyWire(null);}
      if (input.operation === 'subscription.read') {
        if (!previous) throw new Error('Subscription closed');
        previous.dirty = false;
        if (previous.read) {
          const batch = previous.read();
          if (batch.finished) views.delete(args.subscription);
          return batch.value;
        }
        return previous.value ?? stringifyWire(null);
      }
      if (previous || views.size >= 64) throw new Error('Too many or duplicate app subscriptions');
      if (input.operation === 'stream') {
        if ([...views.values()].filter(entry => entry.stream).length >= streamLimits.perView) throw new Error(`Too many running streams; at most ${streamLimits.perView} per app view`);
        // Start the function and return at once: the worker's request queue is
        // never held while it runs. Batches arrive by notify-then-read.
        const controller = new AbortController(), capability = input.capability, subscription = args.subscription;
        let chunks: unknown[] = [], bytes = 0, done = false, result: unknown, error: string | undefined;
        const signal = () => {if (!entry.dirty) {entry.dirty = true; notify({capability, subscription});}};
        const entry: Subscription = {dirty: false, stream: true, stop: () => controller.abort(new Error('Stream cancelled')), read() {
          const value = stringifyWire({chunks, done, ...(done && !error ? {result} : {}), ...(error ? {error} : {})});
          chunks = []; bytes = 0; return {value, finished: done};
        }};
        const running = host.stream(args.name, args.input, chunk => {
          if (done) return;
          bytes += stringifyWire(chunk).length;
          if (bytes > streamLimits.bufferBytes) {controller.abort(new Error('Stream output is not being read; stopped')); return;}
          chunks.push(chunk); signal();
        }, controller.signal);
        views.set(subscription, entry);
        const timer = setTimeout(() => controller.abort(new Error('Stream exceeded its time limit')), streamLimits.maxDurationMs); timer.unref?.();
        void running.then(value => {result = value;}, (failure: unknown) => {
          error = failure instanceof Error ? failure.message : String(failure);
          if (!controller.signal.aborted) logs.add(record.id, 'backend', 'error', `stream ${args.name} failed: ${errorText(failure)}`);
        }).finally(() => {
          clearTimeout(timer);
          if (controller.signal.aborted && !error) error = controller.signal.reason instanceof Error ? controller.signal.reason.message : 'Stream cancelled';
          done = true;
          // A cancelled stream's view no longer listens; do not notify it.
          if (views!.get(subscription) === entry) signal();
        });
        return stringifyWire(null);
      }
      if (typeof args.name !== 'string') throw new Error('Invalid app read');
      const entry: Subscription = {stop: () => {}, dirty: false};
      views.set(args.subscription, entry);
      try {
        entry.stop = host.subscribe(args.name, value => {
          entry.value = stringifyWire(value);
          if (!entry.dirty) {entry.dirty = true; notify({capability: input.capability, subscription: args.subscription});}
        });
      } catch (error) {views.delete(args.subscription); throw error;}
      return stringifyWire(null);
    }
    try {return stringifyWire(await host.call(input.operation, args));}
    catch (error) {
      const name = typeof args?.name === 'string' ? ` ${args.name}` : typeof args?.command === 'string' ? ` ${args.command}` : '';
      logs.add(record.id, 'backend', 'error', `${input.operation}${name} failed: ${errorText(error)}`);
      throw error;
    }
    });
  }
  function errorText(error: unknown) {return error instanceof Error ? error.stack || error.message : String(error);}
  function serial<T>(action: () => Promise<T>): Promise<T> {const result = tail.then(action); tail = result.catch(() => {}); return result;}
  async function pause(id: string) {
    const keys = [...capabilities].filter(([, entry]) => entry.id === id).map(([key]) => key);
    for (const key of keys) revoke(key);
    await runtimes.get(id)?.close(); runtimes.delete(id);
    if (await access(path.join(directory, 'instances', id, 'host.lock')).then(() => true, () => false)) throw new Error('App data is owned by another host; stop it before taking a snapshot.');
    return () => {for (const capability of keys) notify({capability, refresh: true});};
  }
  return {
    // Host-only operations, intentionally absent from the renderer RPC schema.
    checkout(id: string, destination: string) {return serial(async () => {
      const record = records.get(id); if (!record || record.preview) throw new Error('App installation not found');
      if (!await access(path.join(packagePath(record), 'source')).then(() => true, () => false)) throw new Error('This legacy installation has no saved source. Import its original project before editing.');
      await copySource(path.join(packagePath(record), 'source'), destination); return publicRecord(record);
    });},
    // `reuse` updates an existing preview installation in place: its identity
    // stays stable and open views (the hidden renderer) refresh with the new code.
    // A candidate that fails seeding or startup stays installed so its logs remain
    // readable; the error carries `previewId`. Only discardPreview removes it.
    preview(bundle: string, baseId?: string, expectedRevision?: string, reuse?: string) {return serial(async () => {
      let resume: (() => void) | undefined;
      const base = baseId ? records.get(baseId) : undefined;
      if (baseId && (!base || base.revision !== expectedRevision)) throw new Error('App changed since checkout');
      const appId = JSON.parse(await readFile(path.join(bundle, 'manifest.json'), 'utf8')).id;
      if (base && base.manifest.id !== appId) throw new Error('An update must keep the same app ID');
      const previous = reuse ? records.get(reuse) : undefined;
      const replace = previous?.preview && previous.manifest.id === appId ? previous : undefined;
      const failed = (error: unknown, id: string | undefined) => {
        if (id && records.get(id)?.preview) {
          logs.add(id, 'backend', 'error', `Validation failed: ${error instanceof Error ? error.message : String(error)}`);
          if (error instanceof Error) Object.assign(error, {previewId: id});
        }
        return error;
      };
      // Each candidate starts from fresh data (or a fresh live-data copy), as before.
      let refresh: (() => void) | undefined;
      try {
        if (replace) {refresh = await pause(replace.id); await rm(path.join(directory, 'instances', replace.id), {recursive: true, force: true});}
        // Reserve a preview identity first, then seed its data while the live host
        // is closed. Copy DB and assets together under the service request queue.
        let id: string;
        try {id = ((await handle({type: 'install', directory: bundle, preview: true, ...(replace ? {id: replace.id} : {})})) as InstalledApp).id;}
        catch (error) {
          const attempted = (error as {attemptedId?: string}).attemptedId;
          if (attempted && error instanceof Error) {
            const output = logs.read(attempted, {target: 'backend', limit: 20}).entries.map(entry => `[${entry.level}] ${entry.message}`);
            logs.clear(attempted);
            if (output.length) error.message += `\nStartup output:\n${output.join('\n')}`;
          }
          throw failed(error, replace?.id);
        }
        // The replaced revision's package is no longer referenced, whatever follows.
        if (replace && replace.revision !== records.get(id)!.revision) await rm(packagePath(replace), {recursive: true, force: true});
        if (replace) logs.add(id, 'backend', 'info', 'Preview updated to a new validated candidate; data was reset.');
        try {
          await pause(id);
          if (base) {
            resume = await pause(base.id);
            await rm(path.join(directory, 'instances', id), {recursive: true, force: true});
            const source = path.join(directory, 'instances', base.id);
            if (await access(source).then(() => true, () => false)) await cp(source, path.join(directory, 'instances', id), {recursive: true});
            await runtime(records.get(id)!);
          }
          return publicRecord(records.get(id)!);
        } catch (error) {
          await pause(id); throw failed(error, id);
        }
      } finally {resume?.(); refresh?.();}
    });},
    discardPreview(id: string) {return serial(async () => {
      const record = records.get(id); if (!record?.preview) return;
      await pause(id); records.delete(id); logs.clear(id);
      // The hidden renderer unmounts it (this event does not wake the renderer).
      notify({previewClosed: id});
      await rm(path.join(registry, id + '.json'), {force: true});
      await rm(path.join(directory, 'instances', id), {recursive: true, force: true});
      await rm(packagePath(record), {recursive: true, force: true});
    });},
    /**
     * Runs agent-supplied JavaScript against an installation's running server
     * (see openApp's evaluate). Host-only: the renderer RPC cannot reach it.
     * Only startup waits in the request queue, so long scripts never block app views.
     */
    async evaluate(id: string, code: string, options: {timeout?: number; signal?: AbortSignal} = {}) {
      const record = records.get(id); if (!record) throw new Error('App installation not found');
      const host = await serial(() => runtime(record));
      return logs.capture(id, () => host.evaluate(code, options));
    },
    inspectPreview(id: string) {
      return [...previews.entries()].filter(([capability]) => capabilities.get(capability)?.id === id).map(([, report]) => report).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    },
    request(input: unknown) {
      // Renderer pulls are immediate and never wait behind long app installs.
      const type = (input as {type?: unknown})?.type;
      if (type === 'previewHost.next' || type === 'previewHost.result') return handle(input);
      // App server code runs in this process as the user. Every install or update
      // needs an explicit consent flag, which callers set only after the user
      // approved it. Previews are host-only and never arrive here.
      if (type === 'install' && (input as {consent?: unknown}).consent !== true) return Promise.reject(new Error('Installing or updating an app runs its code with your user permissions. Approve it first.'));
      return serial(() => handle(input));
    },
    /** Recent console output and errors recorded for an installation (live or preview). */
    logs(id: string, query?: LogQuery) {
      if (!records.has(id)) throw new Error('App installation not found');
      return logs.read(id, query);
    },
    /**
     * Ask the hidden preview renderer in Hydra's browser to show `command.app`
     * and optionally act on it or capture it. Rejects when no browser picks up
     * the command (for example in a headless test or an old native build).
     */
    renderPreview(command: PreviewHostCommand): Promise<unknown> {
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        let pickup: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {clearTimeout(pickup); clearTimeout(total); hostWaiting.delete(id); const index = hostQueue.findIndex(entry => entry.id === id); if (index >= 0) hostQueue.splice(index, 1);};
        const total = setTimeout(() => {finish(); reject(new Error('The hidden preview renderer did not finish in time. Check apps_logs for frontend errors and try again.'));}, hostTimeouts.total);
        pickup = setTimeout(() => {finish(); reject(new Error('Hydra’s hidden preview renderer is unavailable. It needs a current native Hydra build with the browser running; backend preview operations still work.'));}, hostTimeouts.pickup);
        hostWaiting.set(id, {resolve: value => {finish(); resolve(value);}, reject: error => {finish(); reject(error);}, picked: () => {clearTimeout(pickup); pickup = undefined;}});
        hostQueue.push({id, command});
        try {notify({previewHost: true});} catch (error) {hostWaiting.get(id)?.reject(error as Error);}
      });
    },
    async close() {await tail; closed = true; for (const key of capabilities.keys()) revoke(key); await Promise.all([...runtimes.values()].map(value => value.close())); runtimes.clear();},
  };
}
