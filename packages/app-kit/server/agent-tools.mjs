import {mkdir, readFile, readdir, realpath, writeFile, rm, rename, stat} from 'node:fs/promises';
import path from 'node:path';
import {homedir} from 'node:os';
import {createHash, randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {types} from 'node:util';
import {parseWire, stringifyWire} from '@438d/hyapp/wire';
import {z} from 'zod';
import {appEmoji} from '../src/appearance.ts';
import {appIdFromUrl} from '../src/tabs.ts';
import {readAppGuides, readKitGuide} from './guides.mjs';
import {DEFAULT_KIT, kitForApp, loadKit} from '../tools/kits.mjs';
import {addComponents, listComponents} from '../tools/registry.mjs';
import {readSource, writeSource, copySource} from './source.mjs';
import {npmCommand} from './npm.mjs';
import {clearQuarantine} from '../tools/dependencies.mjs';

const workspace = z.object({workspaceId: z.uuid()}).strict();
const definitions = [
  ['update', 'Rename an installed app or set its icon everywhere in Hydra without changing its code/data. For an image, pass an absolute imageFile path inside this conversation’s authorized folders or app working copies (PNG/JPEG/WebP/GIF/AVIF, up to 2 MiB). Use icon:null to restore the default.', z.object({installationId: z.string().min(1), name: z.string().trim().min(1).max(100).optional(), icon: z.union([z.object({type: z.literal('emoji'), value: appEmoji}).strict(), z.object({type: z.literal('image'), imageFile: z.string().min(1)}).strict()]).nullable().optional()}).strict()],
  ['list', 'List installed apps and this conversation’s durable working copies.', z.object({}).strict()],
  ['create', `Create an isolated working copy of a new app from an app kit’s starter. kit chooses the way of building (framework, UI components, styling) from the kits listed in the AppKit guide (default ${DEFAULT_KIT}); it is recorded in app.json. Returns its directory for native file editing; does not install an app. End this provider turn when restartRequired is true; continuation is automatic.`, z.object({app: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), name: z.string().min(1).max(100), kit: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).optional()}).strict()],
  ['checkout', 'Check out an installed app’s versioned source into an isolated working copy for native edits. Resume an existing workspace by workspaceId instead. Never edits the installed app.', z.object({installationId: z.string().min(1).optional(), workspaceId: z.uuid().optional()}).strict().refine(value => Boolean(value.installationId) !== Boolean(value.workspaceId), 'Provide exactly one of installationId or workspaceId')],
  ['add_components', 'Copy UI components from the app kit’s bundled component library into a working copy (for react-shadcn: the full shadcn/ui library, adapted to Hydra and offline), with the library files they import. The app owns the copies; edit them freely. Existing files are kept unless overwrite (requested components only). Omit components to list what is available. No restart is needed.', workspace.extend({components: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)).min(1).max(100).optional(), overwrite: z.boolean().optional()})],
  ['status', 'Show changed/added/deleted files, base revision, validation freshness and preview for a working copy.', workspace],
  ['validate', 'Freeze the working copy, install its locked npm packages (npm ci), typecheck, compile, run *.test.ts/js/mjs tests, and check fresh and upgrade startup on disposable data. Returns an exact-candidate validation ID. No live data changes. Runs the app’s code with the user’s permissions, so it needs approval, which Hydra handles; do not ask separately.', workspace],
  ['preview', 'Render, drive and inspect a validated candidate in Hydra’s hidden preview renderer (never shown to the user; it keeps one stable preview per working copy, updated in place by each validation, with its route, size, theme and UI state kept between calls even while other previews run; a failed validation keeps it for apps_logs). inspect returns visible text, controls and errors; screenshot returns a PNG image of the app at width × height (starts at 900 × 760; omitted sizes keep the last one) and optional route/theme; click (target), type (target, text, submit?) and press (key, target?) interact with the running preview by CSS selector or visible text/label, and screenshot: true also captures the result. reset: true reopens it fresh. Gateway, server-function (call: {name, input}; stream: {name, input} for streaming functions, returns all chunks and the result, up to 2 minutes) and asset operations exercise only preview data. Does not publish. Read console output and errors with apps_logs.', workspace.extend({validationId: z.uuid(), operation: z.enum(['inspect', 'screenshot', 'click', 'type', 'press', 'fetch', 'dispatch', 'call', 'stream', 'assets.list', 'assets.upload', 'assets.read', 'assets.remove']).default('inspect'), input: z.unknown().optional(),
    route: z.string().max(2048).optional(), width: z.number().int().min(240).max(1600).optional(), height: z.number().int().min(200).max(1600).optional(), theme: z.enum(['light', 'dark']).optional(), reset: z.boolean().optional(),
    target: z.string().min(1).max(500).optional(), text: z.string().max(10000).optional(), key: z.string().min(1).max(40).optional(), submit: z.boolean().optional(), screenshot: z.boolean().optional()})],
  ['logs', 'Read recent console output and errors of an app: the live installation (installationId) or this working copy’s hidden preview (workspaceId). target filters backend (server.ts: console, failed commands/functions, startup and migration errors), frontend (the app document: console and uncaught errors; live apps report only while a card or tab is open) or all. Pass the returned next as since to read only newer entries.', z.object({installationId: z.string().min(1).optional(), workspaceId: z.uuid().optional(), target: z.enum(['frontend', 'backend', 'all']).default('all'), level: z.enum(['debug', 'info', 'warn', 'error']).optional(), since: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(1000).default(200)}).strict().refine(value => Boolean(value.installationId) !== Boolean(value.workspaceId), 'Provide exactly one of installationId or workspaceId')],
  ['eval', 'Run JavaScript on the server of a running app (a REPL): the live installation (installationId, the user’s real data) or this working copy’s preview (workspaceId). Use it to query and extract stored data, check what the UI shows against the database, or call server functions. The code is an async function body (use return) or a single expression, with in scope: db (the app’s HyDB database, bypassing read policies; e.g. db.fetch(hydb.query(tables.events).where(row => row.status.eq("review")).limit(50).many())), hydb, tables (schema tables by name), schema, gateway (policy-checked session: gateway.fetch(reads.<name>), gateway.dispatch(command, input)), reads, call(name, input) for server functions, assets, ai, principal and console (output is returned). Read model.ts/server.ts (apps_checkout) for table and column names. Results are JSON (Map/Set/BigInt/bytes converted) truncated to maxChars; saveTo writes the full result as JSON to an absolute file path in this conversation’s folders or app working copies, for large extractions. Read live data freely, but ask the user before changing or deleting live data (db.transact, gateway.dispatch, mutating functions). Runs code with the user’s permissions, so it needs approval, which Hydra handles. Stops after timeoutMs.', z.object({installationId: z.string().min(1).optional(), workspaceId: z.uuid().optional(), code: z.string().min(1).max(200_000),
    timeoutMs: z.number().int().min(1000).max(300_000).default(30_000), maxChars: z.number().int().min(1000).max(400_000).default(40_000), saveTo: z.string().min(1).optional()}).strict().refine(value => Boolean(value.installationId) !== Boolean(value.workspaceId), 'Provide exactly one of installationId or workspaceId')],
  ['apply', 'Publish an unchanged validated working copy only if its installed base revision still matches. Installs the app’s code to run with the user’s permissions, so every publish needs approval, which Hydra handles; do not ask separately, and do not retry after a decline unless the user asks. Preserve installation/card identity and current data. Failed migration restores data and code.', workspace.extend({validationId: z.uuid()})],
  ['discard', 'Delete this working copy and its disposable previews. Never deletes the installed app. End this provider turn if restartRequired; access is revoked on automatic resume.', workspace],
];
const changedFiles = changes => changes.length ? `Changed files (${changes.length}):\n${changes.map(({path, change}) => `  ${change}: ${path}`).join('\n')}` : 'No files changed from the starting source.';
// Tools that run app code, with the reason a reviewer or the user must allow them.
// Every tool that calls approve() must be listed: in automatic review mode this
// mark is what sends the call to the provider's reviewer.
const reviews = {
  validate: 'Builds, tests and starts this app’s code on this computer with the user’s permissions, without a sandbox.',
  eval: 'Runs this script on the app’s server on this computer with the user’s permissions, without a sandbox.',
  apply: 'Installs or updates this app, whose code then runs on this computer with the user’s permissions, without a sandbox.',
};
// Runs a streaming function to completion by reading its batches.
async function collectStream(call, input, signal, timeout = 120_000) {
  if (typeof input?.name !== 'string') throw new Error('stream needs {name, input}');
  await call('stream', {subscription: 1, name: input.name, input: input.input ?? {}});
  const chunks = [], deadline = Date.now() + timeout;
  for (;;) {
    signal.throwIfAborted();
    const batch = await call('subscription.read', {subscription: 1});
    chunks.push(...batch.chunks);
    if (batch.done) return batch.error ? {chunks, error: batch.error} : {chunks, result: batch.result};
    if (Date.now() > deadline) {await call('unsubscribe', {subscription: 1}); return {chunks, error: 'Stopped after 2 minutes'};}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
const reply = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});
// JSON for apps_eval results: Maps, Sets, BigInts and bytes become readable values.
// Scripts run in their own VM realm, so test kinds with util.types, not instanceof.
export function evalJson(value, space) {
  const seen = new WeakSet();
  return JSON.stringify(value === undefined ? null : value, (key, item) => {
    if (typeof item === 'bigint') return item.toString();
    if (types.isMap(item)) return Object.fromEntries([...item].map(([name, entry]) => [String(name), entry]));
    if (types.isSet(item)) return [...item];
    if (ArrayBuffer.isView(item) || types.isAnyArrayBuffer(item)) return `<${item.byteLength} bytes>`;
    if (typeof item === 'function') return `<function ${item.name || 'anonymous'}>`;
    if (item && typeof item === 'object') {if (seen.has(item)) return '<circular>'; seen.add(item);}
    return item;
  }, space);
}
// App names and versions are agent-authored: keep them short and on one line inside prompts.
const oneLine = value => String(value).replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 100);
const quoted = value => `“${oneLine(value)}”`;
const PRIVILEGES = 'This code runs on this computer with your user permissions. It is not sandboxed: it can read and change your files, run programs and use the network.';
const handoff = 'End this provider turn now. Hydra will resume this conversation with native editing access updated. Continue automatically; do not ask the user.';
// `viewImage` turns a PNG data URL into a bounded MCP image ({image, description}).
export function createAppTools({directory, kitDirectory, apps, readBoard, mutateCard, workspaceDirectory, viewImage}) {
  const profile = createHash('sha256').update(path.resolve(directory)).digest('hex').slice(0, 20);
  const workingRoot = workspaceDirectory || path.join(homedir(), '.hydra', 'app-workspaces', profile);
  const locks = new Map();
  // Apps whose code the user let each conversation run. Kept in memory only, so
  // nothing on disk can grant it; a restarted worker asks again.
  const trusted = new Map();
  const serial = (key, action) => {const result = (locks.get(key) || Promise.resolve()).catch(() => {}).then(action); locks.set(key, result); void result.finally(() => {if (locks.get(key) === result) locks.delete(key);}).catch(() => {}); return result;};
  return {
    manifest: {id: 'hydra.app-builder', version: '2.0.0', apiVersion: 1, name: 'App builder', capabilities: ['Develop persistent apps with selectable app kits in isolated working copies']},
    context(sessionId, signal, runtime = {}) {
      z.uuid().parse(sessionId);
      const records = path.join(directory, 'workspaces', sessionId);
      const root = path.join(workingRoot, sessionId);
      let pending = false;
      const location = id => path.join(root, z.uuid().parse(id));
      const metadata = id => path.join(records, z.uuid().parse(id), 'workspace.json');
      async function save(record) {
        await mkdir(path.dirname(metadata(record.workspaceId)), {recursive: true, mode: 0o700});
        await writeFile(metadata(record.workspaceId) + '.tmp', JSON.stringify(record));
        await rename(metadata(record.workspaceId) + '.tmp', metadata(record.workspaceId));
      }
      async function load(id) {return JSON.parse(await readFile(metadata(id), 'utf8'));}
      async function all() {
        const names = await readdir(records).catch(error => {if (error.code === 'ENOENT') return []; throw error;});
        return Promise.all(names.filter(name => z.uuid().safeParse(name).success).map(load));
      }
      async function editable(record) {
        const folder = location(record.workspaceId);
        if (await realpath(folder) !== path.join(await realpath(root), record.workspaceId)) throw new Error('Working copy path escaped its directory');
        return folder;
      }
      async function describe(record) {
        const source = await readSource(await editable(record)), before = new Map(record.files), after = new Map(source.files.map(file => [file.path, createHash('sha256').update(file.bytes).digest('hex')]));
        const installed = record.installationId ? (await apps.request({type: 'list'})).find(app => app.id === record.installationId) : undefined;
        return {...record, installedRevision: installed?.revision, baseCurrent: record.installationId ? installed?.revision === record.baseRevision : true, directory: location(record.workspaceId), files: undefined,
          changes: [...new Set([...before.keys(), ...after.keys()])].filter(name => before.get(name) !== after.get(name)).map(path => ({path, change: !before.has(path) ? 'added' : !after.has(path) ? 'deleted' : 'modified'})),
          validation: record.validation ? {...record.validation, current: record.validation.hash === source.hash} : null};
      }
      // App kits whose guides this conversation's context already carries.
      const delivered = new Set();
      async function kitsInUse() {
        const ids = await Promise.all((await all()).map(record => editable(record).then(folder => kitForApp(kitDirectory, folder)).then(kit => kit.id, () => undefined)));
        return [...new Set(ids.filter(Boolean))];
      }
      async function grant(record) {
        pending = true;
        const npm = await npmCommand().then(command => command.map(part => JSON.stringify(part)).join(' '), () => undefined);
        // The kit's guide arrives with the working copy unless it is already loaded.
        const kit = await kitForApp(kitDirectory, await editable(record));
        const guide = delivered.has(kit.id) ? undefined : await readKitGuide(kit);
        delivered.add(kit.id);
        return {...await describe(record), kit: kit.id, restartRequired: true, instructions: handoff, ...(npm ? {npm: `Run npm in this directory to add packages. If npm is not on your PATH, use: ${npm}`} : {}),
          ...(guide ? {kitGuide: `# ${guide.title}\n\n${guide.content}`} : {})};
      }
      async function place(id, cardId) {
        if (!runtime.binding || !mutateCard) return cardId;
        const board = await readBoard(runtime.binding.boardId);
        const existing = board?.cards.find(card => card.kind === 'app' && (card.id === cardId || appIdFromUrl(card.content) === id));
        if (existing) return existing.id;
        const self = board?.cards.find(card => card.id === runtime.binding.cardId);
        const result = await mutateCard(runtime.binding, sessionId, {type: 'create', input: {kind: 'app', content: `hydra-app://${id}`, x: (self?.x || 0) + (self?.width || 500) + 40, y: self?.y || 40, width: 900, height: 760}});
        return result.card?.id || result.id;
      }
      // The working copy owns one preview for its lifetime; a validation only
      // records that an exact candidate passed. Older records kept the id on validation.
      const previewOf = record => record.previewId ?? record.validation?.previewId;
      async function removePreview(record) {
        if (previewOf(record)) await apps.discardPreview(previewOf(record));
        delete record.previewId;
        // Older versions placed previews on the whiteboard; remove those cards.
        if (record.previewCardId && runtime.binding && mutateCard) {
          const board = await readBoard(runtime.binding.boardId);
          if (board?.cards.some(card => card.id === record.previewCardId)) await mutateCard(runtime.binding, sessionId, {type: 'delete', input: {id: record.previewCardId}});
          delete record.previewCardId;
        }
      }
      async function candidate(record, validationId) {
        if (record.validation?.id !== validationId) throw new Error('Validate this working copy first');
        if ((await readSource(await editable(record))).hash !== record.validation.hash) throw new Error('Source changed after validation. Validate again.');
        const folder = path.join(records, record.workspaceId, 'candidates', validationId);
        // Re-hash the stored source too: never trust build outputs in the editable directory.
        if ((await readSource(path.join(folder, '.hydra/source'))).hash !== record.validation.hash) throw new Error('Validated source is corrupt. Validate again.');
        return folder;
      }
      // Answered by the user, or already decided by the provider's automatic
      // reviewer (see `reviews`). Without a way to ask, nothing runs.
      async function approve(request) {
        if (!runtime.requestApproval) throw new Error('Running app code needs the user’s approval, which is unavailable here.');
        const allowed = await runtime.requestApproval(request);
        signal.throwIfAborted();
        if (allowed !== true) throw new Error('The user declined to run this app’s code. Do not retry unless the user asks.');
      }
      const appKey = record => record.installationId ?? record.workspaceId;
      function trust(key) {
        if (!trusted.has(sessionId)) trusted.set(sessionId, new Set());
        trusted.get(sessionId).add(key);
      }
      // Building, testing, previewing and scripting an app all execute code an
      // agent wrote. Ask once per app in each conversation.
      async function allowCode(key, name, details) {
        if (trusted.get(sessionId)?.has(key)) return;
        await approve({title: 'Let this agent run app code?', details,
          question: `Let this agent run code for ${quoted(name)}?\n\nIn this conversation the agent will be able to build, test and preview this app, and run scripts on its server, including on its live data once installed. ${PRIVILEGES}\n\nPublishing the app still asks you each time.`,
          approve: {label: 'Allow for this conversation', description: 'Run this app’s code when the agent needs to.'}, deny: {label: 'Don’t allow', description: 'Nothing runs.'}});
        trust(key);
      }
      const sourceName = async folder => JSON.parse(await readFile(path.join(folder, 'app.json'), 'utf8')).name;
      async function execute(tool, args) {
        signal.throwIfAborted();
        if (tool === 'update') {
          let icon = args.icon;
          if (icon?.type === 'image') {
            if (!path.isAbsolute(icon.imageFile)) throw new Error('Choose an absolute image file path');
            const target = await realpath(icon.imageFile);
            const allowed = [...(runtime.folders || []), ...await Promise.all((await all()).map(editable))];
            const roots = await Promise.all(allowed.map(folder => realpath(folder)));
            if (!roots.some(root => target.startsWith(root + path.sep))) throw new Error('Image is outside this conversation’s authorized folders');
            const info = await stat(target);
            if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error('Choose an image file no larger than 2 MiB');
            icon = {type: 'image', data: (await readFile(target)).toString('base64')};
          }
          signal.throwIfAborted();
          return apps.request({type: 'update', id: args.installationId, ...(args.name !== undefined ? {name: args.name} : {}), ...(icon !== undefined ? {icon} : {})});
        }
        if (tool === 'eval') {
          let id = args.installationId;
          let key = id, name;
          if (id) {
            const app = (await apps.request({type: 'list'})).find(app => app.id === id);
            if (!app) throw new Error('App installation not found');
            name = app.manifest.name;
          } else {
            const record = await load(args.workspaceId);
            id = previewOf(record); key = appKey(record);
            if (!id) throw new Error('This working copy has no preview yet. Validate it first.');
            name = await sourceName(await editable(record)).catch(() => 'this app');
          }
          let saveTo;
          if (args.saveTo) {
            if (!path.isAbsolute(args.saveTo)) throw new Error('saveTo must be an absolute path');
            const parent = await realpath(path.dirname(args.saveTo));
            const roots = await Promise.all([...(runtime.folders || []), ...await Promise.all((await all()).map(editable))].map(folder => realpath(folder)));
            if (!roots.some(root => parent === root || parent.startsWith(root + path.sep))) throw new Error('saveTo is outside this conversation’s authorized folders and app working copies');
            saveTo = path.join(parent, path.basename(args.saveTo));
          }
          await allowCode(key, name, `First script:\n${args.code}`);
          const started = Date.now();
          try {
            const {result, output} = await apps.evaluate(id, args.code, {timeout: args.timeoutMs, signal});
            const json = evalJson(result, 2);
            if (saveTo) await writeFile(saveTo, json);
            const truncated = json.length > args.maxChars;
            return {installationId: id, ...(args.workspaceId ? {preview: true} : {}), result: truncated ? json.slice(0, args.maxChars) : json, ...(truncated ? {truncated: true, totalChars: json.length} : {}),
              ...(saveTo ? {savedTo: args.saveTo} : {}), ...(output.length ? {console: output} : {}), ms: Date.now() - started};
          } catch (error) {
            const failure = new Error(error?.stack?.split('\n').slice(0, 6).join('\n') || String(error));
            if (error?.output?.length) failure.message += `\nConsole:\n${error.output.join('\n')}`;
            throw failure;
          }
        }
        if (tool === 'list') return {installed: await apps.request({type: 'list'}), workspaces: await Promise.all((await all()).map(describe))};
        if (tool === 'logs' && args.installationId) {
          if (!(await apps.request({type: 'list'})).some(app => app.id === args.installationId)) throw new Error('App installation not found');
          return {installationId: args.installationId, ...apps.logs(args.installationId, args)};
        }
        if (tool === 'create' || (tool === 'checkout' && args.installationId)) {
          const workspaceId = randomUUID(), folder = location(workspaceId);
          await mkdir(folder, {recursive: true, mode: 0o700});
          try {
            let installed;
            if (tool === 'create') {
              const kit = await loadKit(kitDirectory, args.kit ?? DEFAULT_KIT);
              await copySource(kit.starterDirectory, folder);
              const manifest = JSON.parse(await readFile(path.join(folder, 'app.json'), 'utf8'));
              await writeFile(path.join(folder, 'app.json'), JSON.stringify({...manifest, id: args.app, name: args.name, kit: kit.id}, null, 2));
            } else installed = await apps.checkout(args.installationId, folder);
            const source = await readSource(folder);
            const record = {workspaceId, installationId: installed?.id, baseRevision: installed?.revision, createdAt: Date.now(), files: source.files.map(file => [file.path, createHash('sha256').update(file.bytes).digest('hex')])};
            await save(record); return grant(record);
          } catch (error) {await rm(folder, {recursive: true, force: true}); throw error;}
        }
        const record = await load(args.workspaceId), folder = await editable(record);
        if (tool === 'checkout') return grant(record);
        if (tool === 'add_components') {
          const kit = await kitForApp(kitDirectory, folder);
          if (!args.components) return {kit: kit.id, available: await listComponents(kit)};
          return {kit: kit.id, ...await addComponents(kit, folder, args.components, {overwrite: args.overwrite})};
        }
        if (tool === 'status') return describe(record);
        if (tool === 'logs') {
          const id = previewOf(record);
          if (!id) throw new Error('This working copy has no preview yet. Validate it first.');
          return {previewId: id, ...apps.logs(id, args)};
        }
        if (tool === 'discard') {
          await removePreview(record); await rm(folder, {recursive: true, force: true}); await rm(path.dirname(metadata(record.workspaceId)), {recursive: true, force: true});
          pending = true; return {discarded: true, restartRequired: true, instructions: handoff};
        }
        if (tool === 'validate') {
          const {changes} = await describe(record);
          await allowCode(appKey(record), await sourceName(folder).catch(() => 'this app'), `Working copy: ${folder}\n${changedFiles(changes)}`);
          await clearQuarantine(path.join(folder, 'node_modules')); // so the agent's own runs can load native addons
          const id = randomUUID(), source = await readSource(folder), frozen = path.join(records, record.workspaceId, 'candidates', id);
          await writeSource(frozen, source);
          let preview;
          try {
            const {checkApp} = await import(pathToFileURL(path.join(kitDirectory, 'tools/validate.mjs')).href);
            const checks = await checkApp(frozen, {kitDirectory, signal});
            const {buildApp} = await import(pathToFileURL(path.join(kitDirectory, 'tools/build.mjs')).href);
            const built = await buildApp(frozen, {kitDirectory}); signal.throwIfAborted();
            if ((await readSource(path.join(built.output, 'source'))).hash !== source.hash) throw new Error('App tests modified the frozen source. Tests must leave source unchanged.');
            // The bundle carries any native packages it needs; drop the installed tree.
            await rm(path.join(frozen, 'node_modules'), {recursive: true, force: true});
            // preview() checks fresh startup, then migrates a consistent live-data
            // copy. The working copy keeps one preview identity, updated in place.
            const previous = previewOf(record);
            preview = await apps.preview(built.output, record.installationId, record.baseRevision, previous);
            record.previewId = preview.id; await save(record);
            if (previous && previous !== preview.id) await apps.discardPreview(previous);
            signal.throwIfAborted();
            const {native, installed: nativeFiles, devOnly} = built.dependencies;
            checks.dependencies = {...checks.dependencies, native, nativeFiles: nativeFiles.length, warnings: [...(checks.dependencies?.warnings || []), ...devOnly.map(name => `${name} is a devDependency but server code imports it at runtime; move it to dependencies (npm install ${name} --save-prod).`)]};
            record.validation = {id, hash: source.hash, previewId: preview.id, checks, freshStartup: 'passed', upgradeStartup: record.installationId ? 'passed' : 'not applicable', at: Date.now()};
            await save(record); return {validationId: id, ...await describe(record)};
          } catch (error) {
            // Keep the preview (and its logs) so the agent can diagnose the failure.
            // Its candidate no longer matches the last validation, so drop that.
            const kept = preview?.id ?? error?.previewId;
            if (kept) {
              const previous = previewOf(record);
              if (previous && previous !== kept) await apps.discardPreview(previous).catch(() => {});
              record.previewId = kept; delete record.validation; await save(record);
              if (error instanceof Error && !preview) error.message += ' Read apps_logs for this working copy for the startup output.';
            }
            await rm(frozen, {recursive: true, force: true}); throw error;
          }
        }
        let frozen = await candidate(record, args.validationId);
        if (tool === 'preview') {
          const id = previewOf(record);
          if (!['inspect', 'screenshot', 'click', 'type', 'press'].includes(args.operation)) {
            const view = await apps.request({type: 'open', id});
            const call = (operation, input) => apps.request({type: 'call', capability: view.capability, operation, input: stringifyWire(input ?? null)}).then(parseWire);
            try {
              if (args.operation === 'stream') return {previewId: id, ...await collectStream(call, args.input, signal)};
              return {previewId: id, result: await call(args.operation, args.input)};
            } finally {await apps.request({type: 'close', capability: view.capability});}
          }
          // Rendered only in Hydra's hidden preview renderer; never placed on a board.
          const view = {app: id, ...(args.route ? {route: args.route} : {}), ...(args.width ? {width: args.width} : {}), ...(args.height ? {height: args.height} : {}), ...(args.theme ? {theme: args.theme} : {}), ...(args.reset ? {reset: true} : {})};
          const action = ['click', 'type', 'press'].includes(args.operation) ? Object.fromEntries(Object.entries({type: args.operation, target: args.target, text: args.text, key: args.key, submit: args.submit}).filter(([, value]) => value !== undefined)) : undefined;
          if (action?.type !== 'press' && action && !args.target) throw new Error(`${args.operation} needs a target: a CSS selector or the control’s visible text or label`);
          const capture = args.operation === 'screenshot' || (action && args.screenshot === true);
          let rendered;
          try {rendered = await apps.renderPreview({...view, ...(action ? {act: action} : {}), ...(capture ? {capture: true} : {})});}
          catch (error) {
            if (args.operation !== 'inspect') throw error;
            return {previewId: id, disposable: true, rendered: false, status: `${error.message} Visual behavior has not been verified.`};
          }
          const {png, ...state} = rendered || {};
          const errors = apps.logs(id, {level: 'error', limit: 5}).entries.map(entry => `${entry.target}: ${entry.message.slice(0, 500)}`);
          const result = {previewId: id, disposable: true, rendered: true, ...state, report: apps.inspectPreview?.(id) || null, ...(errors.length ? {recentErrors: errors, note: 'See apps_logs for full output.'} : {})};
          if (!png) return result;
          const image = viewImage ? await viewImage(`data:image/png;base64,${png}`) : {image: {type: 'image', mimeType: 'image/png', data: png}, description: `${state.width} × ${state.height} preview capture.`};
          return {content: [{type: 'text', text: JSON.stringify({...result, image: image.description})}, image.image]};
        }
        const manifest = JSON.parse(await readFile(path.join(frozen, '.hydra/manifest.json'), 'utf8'));
        const {changes, baseCurrent, installedRevision} = await describe(record);
        if (!baseCurrent) throw new Error('App changed since checkout. Check out the latest revision and reapply your edits.');
        const live = installedRevision ? (await apps.request({type: 'list'})).find(app => app.id === record.installationId) : undefined;
        await approve({title: live ? 'Update this app?' : 'Install this app?',
          question: `${live ? 'Update' : 'Install'} ${quoted(live?.manifest.name ?? manifest.name)}${live ? ` from ${quoted(live.manifest.version)} to ${quoted(manifest.version)}` : `, version ${quoted(manifest.version)}`}?\n\nAn agent wrote this code. ${PRIVILEGES}`,
          details: `App ID: ${manifest.id}\nWorking copy: ${folder}\n${changedFiles(changes)}`,
          approve: {label: live ? 'Update and run' : 'Install and run', description: 'Publish exactly this validated version.'}, deny: {label: 'Don’t publish', description: live ? 'Keep the installed version.' : 'Nothing is installed.'}});
        // Files may have changed while the user decided. Publish only what was
        // approved; the service rechecks the installed base revision.
        frozen = await candidate(record, args.validationId);
        const installed = await apps.request({type: 'install', consent: true, directory: path.join(frozen, '.hydra'), ...(record.installationId ? {id: record.installationId, expectedRevision: record.baseRevision} : {})});
        // Publication has succeeded. Persist its identity before optional card work.
        record.installationId = installed.id; record.baseRevision = installed.revision;
        // Permission to run and script the working copy follows it to the live app.
        if (trusted.get(sessionId)?.has(record.workspaceId)) trust(installed.id);
        record.files = (await readSource(path.join(frozen, '.hydra/source'))).files.map(file => [file.path, createHash('sha256').update(file.bytes).digest('hex')]);
        await save(record);
        await removePreview(record); delete record.validation; await save(record);
        record.cardId = await place(installed.id, record.cardId); await save(record);
        return {applied: true, ...installed, cardId: record.cardId, workspaceId: record.workspaceId, url: `hydra-app://${installed.id}`};
      }
      return {
        toolset: {name: 'apps', guides: async () => {const kits = await kitsInUse(); kits.forEach(id => delivered.add(id)); return readAppGuides(kitDirectory, {kits});}, description: 'Create, check out, validate, preview and publish apps with HyDB and assets, built with selectable app kits (SolidJS + Hydra UI, React + shadcn/ui).', instructions: 'Use apps_update to rename an installed app or set an emoji/image icon without changing app code or data. Use apps_list, then apps_create or apps_checkout. Apps are built with an app kit (a framework, UI components and styling; see the AppKit guide’s list): pass kit to apps_create when the user asks for a framework or UI library a kit provides (for example React or shadcn/ui → react-shadcn), otherwise omit it for the default. Never change an existing app’s kit. Follow the kit guide for the app’s kit (loaded below or returned as kitGuide). When restartRequired is returned, end this provider turn; Hydra resumes automatically with native editing access. Read and edit only the returned directory using your normal Read/Edit/Write or apply_patch tools. Read app.json, model.ts, server.ts and main.tsx first. Give every distinct screen a route with HydraRouter from @hydra/app-kit/router so Hydra restores it. Add npm packages with npm install <package> in the working copy and keep package.json and package-lock.json; Hydra already provides zod, @438d/hydb, @438d/hyapp, @hydra/app-kit and the kit’s framework, UI and CSS packages (listed in its guide), so never install those or another CSS framework. To use AI, call the user’s connected models from server functions with ai.fetch and the openai package (model "default"), streaming output through a streaming function; for other OpenRouter APIs such as Decisions, use @openrouter/sdk with ai.fetch as its fetcher; see the AI models guide section. Do not launch Hydra, run repository browser tests, or edit installed packages/data. Use apps_status to review your diff; apps_validate to typecheck/build/test frozen source and exercise fresh/upgrade startup on disposable data; apps_preview to render it in Hydra’s hidden preview renderer (inspect, screenshot, click/type/press) and exercise its backend — look at screenshots to check layout and spacing before publishing; apps_logs ({workspaceId} for the preview, {installationId} for a live app; target frontend|backend|all) for console output and errors; apps_eval ({installationId} for a live app, {workspaceId} for the preview) to run JavaScript against the app’s server and query its database — when investigating or fixing an app’s behavior, check the actual stored data with it rather than reasoning from code alone, and ask before changing live data; app tabs the user has open can be read and operated with the browser toolset; apps_apply with that validationId to publish. App code runs with the user’s permissions, so validating, scripting and publishing need approval, from the user or their automatic reviewer. Hydra handles that during the call; do not ask separately. If it is declined, stop and say so. The preview is never shown to the user and is not placed on the whiteboard; apps_apply places the published app. Any edit requires revalidation. Preserve app identity, gateway contracts and existing migrations; append migrations for stored data changes. Preview/test data is never published. apps_discard removes a working copy, not the installed app.'},
        get restartRequested() {return pending;}, acknowledgeWorkspace() {pending = false;},
        async workspaceFolders() {return Promise.all((await all()).map(editable));},
        tools: definitions.map(([name, description, schema]) => ({name: 'apps_' + name, description, inputSchema: z.toJSONSchema(schema), ...(reviews[name] ? {_meta: {'hydra/review': reviews[name]}} : {})})),
        async call(name, input) {
          signal.throwIfAborted(); const definition = definitions.find(([tool]) => name === 'apps_' + tool);
          if (!definition) throw new Error('Unknown app tool');
          try {const args = definition[2].parse(input); const value = await serial(sessionId, () => execute(definition[0], args)); return Array.isArray(value?.content) ? value : reply(value);}
          catch (error) {return {...reply({error: error.message, diagnostics: error.errors?.map(item => ({text: item.text, location: item.location}))}), isError: true};}
        },
      };
    },
  };
}
