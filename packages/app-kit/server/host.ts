import {mkdir, open, rm} from 'node:fs/promises';
import path from 'node:path';
import {format} from 'node:util';
import vm from 'node:vm';
import {hydb} from '@438d/hydb';
import {openStorage} from '@438d/hydb/node';
import {hyapp} from '@438d/hyapp';
import {appPrincipal, identifier, type AppManifest} from '../src/protocol.ts';
import type {AppAI, AppDefinition, FunctionContext} from './definition.ts';
import {openAssets} from './assets.ts';
import type {FunctionContract} from '../src/functions.ts';

// Agent scripts (apps_eval) run as an async function body, or as one expression
// whose value is returned. Synchronous work is bounded by `timeout` too.
function compileScript(code: string) {
  try {return new vm.Script(`(async () => (\n${code.trim().replace(/;+$/, '')}\n))()`, {filename: 'apps_eval.js'});}
  catch {return new vm.Script(`(async () => {\n${code}\n})()`, {filename: 'apps_eval.js'});}
}
// HyDB keeps a schema's tables under its `hydb.schema` symbol (getSchemaDefinition is not exported).
function schemaTables(schema: object) {
  const key = Object.getOwnPropertySymbols(schema).find(symbol => symbol.description === 'hydb.schema');
  return (key && (schema as Record<symbol, {tables?: Record<string, unknown>}>)[key]?.tables) || {};
}
const MAX_OUTPUT = 400, MAX_LINE = 4000;
const unavailableAI: AppAI = {fetch: async () => new Response(JSON.stringify({error: {message: 'AI models are not available in this Hydra host.', type: 'unavailable'}}), {status: 503, headers: {'content-type': 'application/json'}})};
// Only the browser-owned worker opens this runtime. There is no HTTP listener.
export async function openApp(options: {manifest: AppManifest; definition: AppDefinition; directory: string; installationId: string; ai?: AppAI}) {
  const installationId = identifier.parse(options.installationId);
  const directory = path.join(options.directory, installationId);
  await mkdir(directory, {recursive: true});
  const lockPath = path.join(directory, 'host.lock');
  const lock = await open(lockPath, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error(`App installation is already open. After a crash, confirm its host has stopped before removing ${lockPath}`);
    throw error;
  });
  let database: Awaited<ReturnType<typeof hydb.database>> | undefined;
  const release = async () => {await lock.close(); await rm(lockPath, {force: true});};
  try {
    await lock.writeFile(String(process.pid));
    // LMDB with a bounded history window; a legacy file database is migrated
    // on first open and its hydb.data is kept for rollback.
    const storage = await openStorage({schema: options.definition.schema, directory: path.join(directory, 'db'), migrations: options.definition.migrations, gcIntervalMs: 10 * 60_000,
      onGarbageCollection: ({error}) => {if (error) console.error(`[apps] ${installationId} storage garbage collection failed:`, error);}});
    try {database = await hydb.database({schema: options.definition.schema, storage});}
    catch (error) {await storage.close(); throw error;}
    const assets = await openAssets(path.join(directory, 'assets'), options.definition.assets);
    const principal = appPrincipal.parse({appId: options.manifest.id, installationId, userId: 'local'});
    const gateway = hyapp.gateway({database, principal: options.definition.principal, registry: options.definition.commands, readPolicies: options.definition.readPolicies});
    const session = gateway.forPrincipal(principal);
    const ai = options.ai ?? unavailableAI;
    const appAssets: FunctionContext['assets'] = {
      list: () => assets.list(principal),
      upload: (bytes, name, mimeType) => assets.upload(principal, Buffer.from(bytes), name, mimeType),
      read: id => assets.read(principal, id),
      remove: id => assets.remove(principal, id),
    };
    let closed = false;
    const subscriptions = new Set<() => void>();
    // Every function run gets its own signal; closing the app aborts them all.
    const running = new Set<AbortController>();
    async function run<T>(signal: AbortSignal | undefined, action: (context: FunctionContext) => Promise<T>) {
      const controller = new AbortController(), abort = () => controller.abort(signal?.reason);
      if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, {once: true});
      running.add(controller);
      try {return await action({principal, gateway: session, assets: appAssets, signal: controller.signal, ai});}
      finally {running.delete(controller); signal?.removeEventListener('abort', abort);}
    }
    function lookup(name: unknown, streaming: boolean) {
      const functions = options.definition.functions;
      if (typeof name !== 'string' || !functions || !Object.hasOwn(functions.contracts, name) || !Object.hasOwn(functions.handlers, name)) throw new Error('Unknown app function');
      const contract = functions.contracts[name]!;
      if (streaming && !contract.chunk) throw new Error(`${name} is not a streaming function; use call`);
      if (!streaming && contract.chunk) throw new Error(`${name} is a streaming function; use stream`);
      return {contract, handler: functions.handlers[name]!};
    }
    function parseInput(name: string, contract: FunctionContract, input: unknown) {
      const parsed = contract.input.safeParse(input);
      if (!parsed.success) throw new Error(`Invalid input for ${name}: ${parsed.error.message}`);
      return parsed.data;
    }
    return {
      // Runs a streaming function. Chunks are validated before `emit`; resolves
      // with the validated return value. Aborting `signal` stops the generator.
      // Unknown names and invalid input throw synchronously, before anything runs.
      stream(name: string, input: unknown, emit: (chunk: unknown) => void, signal?: AbortSignal): Promise<unknown> {
        if (closed) throw new Error('App is closed');
        const {contract, handler} = lookup(name, true), parsed = parseInput(name, contract, input);
        return run(signal, async context => {
          const iterator = (handler(context, parsed) as AsyncIterable<unknown>)[Symbol.asyncIterator]();
          let finished = false;
          try {
            for (;;) {
              context.signal.throwIfAborted();
              const step = await iterator.next();
              context.signal.throwIfAborted();
              if (step.done) {finished = true; return contract.output ? contract.output.parse(step.value) : step.value ?? null;}
              emit(contract.chunk!.parse(step.value));
            }
          } finally {if (!finished) void Promise.resolve(iterator.return?.()).catch(() => {});}
        });
      },
      subscribe(name: string, receive: (value: unknown) => void) {
        if (closed) throw new Error('App is closed');
        if (!Object.hasOwn(options.definition.reads, name)) throw new Error('Unknown app read');
        const stop = session.subscribe(options.definition.reads[name]!, receive);
        const unsubscribe = () => {stop(); subscriptions.delete(unsubscribe);};
        subscriptions.add(unsubscribe); return unsubscribe;
      },
      async call(operation: string, input: any) {
        if (closed) throw new Error('App is closed');
        if (operation === 'fetch') {
          if (typeof input?.name !== 'string' || !Object.hasOwn(options.definition.reads, input.name)) throw new Error('Unknown app read');
          return session.fetch(options.definition.reads[input.name]!);
        }
        if (operation === 'dispatch') {
          if (typeof input?.command !== 'string') throw new Error('Invalid command');
          return {result: await session.dispatch(input.command, input.input)};
        }
        if (operation === 'call') {
          const {contract, handler} = lookup(input?.name, false), parsed = parseInput(input.name, contract, input.input);
          const result = await run(undefined, async context => handler(context, parsed));
          return contract.output ? contract.output.parse(result) : result ?? null;
        }
        if (operation === 'assets.list') return assets.list(principal);
        if (operation === 'assets.upload') {
          if (typeof input?.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.data)) throw new Error('Invalid file bytes');
          if (input.data.length > Math.ceil(assets.maxFile / 3) * 4) throw new Error('File exceeds the app file limit');
          return assets.upload(principal, Buffer.from(input.data, 'base64'), input.name, input.mimeType);
        }
        if (operation === 'assets.read') {const {asset, bytes} = await assets.read(principal, input?.id); return {mimeType: asset.mimeType, data: bytes.toString('base64')};}
        if (operation === 'assets.remove') {await assets.remove(principal, input?.id); return null;}
        throw new Error('Unknown app operation');
      },
      /**
       * Runs agent JavaScript with this app's server objects in scope: `db`
       * (HyDB database, bypassing read policies), `hydb`, `tables`, `schema`,
       * `gateway` (the app principal's policy-checked session), `reads`,
       * `call(name, input)` for server functions, `assets`, `ai`, `principal`
       * and a `console` whose output is returned. Code runs in a separate VM
       * context of this worker; it is trusted like the agent's own shell.
       */
      async evaluate(code: string, settings: {timeout?: number; signal?: AbortSignal} = {}) {
        if (closed) throw new Error('App is closed');
        const timeout = settings.timeout ?? 30_000, output: string[] = [];
        const write = (level: string) => (...args: unknown[]) => {
          if (output.length === MAX_OUTPUT) output.push('…(further console output dropped)');
          if (output.length > MAX_OUTPUT) return;
          const line = format(...args);
          output.push((level ? `[${level}] ` : '') + (line.length > MAX_LINE ? line.slice(0, MAX_LINE) + '…' : line));
        };
        const sandboxConsole = {log: write(''), info: write(''), debug: write('debug'), warn: write('warn'), error: write('error'), dir: write(''), table: write('')};
        const script = compileScript(code);
        const controller = new AbortController(), abort = () => controller.abort(settings.signal?.reason);
        if (settings.signal?.aborted) abort(); else settings.signal?.addEventListener('abort', abort, {once: true});
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await run(controller.signal, async context => {
            const call = async (name: string, input: unknown) => {
              const {contract, handler} = lookup(name, false), parsed = parseInput(name, contract, input);
              const result = await handler(context, parsed);
              return contract.output ? contract.output.parse(result) : result ?? null;
            };
            const scope = vm.createContext({
              db: database, hydb, schema: options.definition.schema, tables: schemaTables(options.definition.schema),
              gateway: session, reads: options.definition.reads, call, assets: appAssets, ai, principal, signal: context.signal, console: sandboxConsole,
              setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, structuredClone, URL, URLSearchParams, TextEncoder, TextDecoder, Buffer, AbortController, AbortSignal,
            });
            const running = Promise.resolve(script.runInContext(scope, {timeout}));
            const stopped = new Promise<never>((_, reject) => {
              timer = setTimeout(() => {const error = new Error(`Script did not finish within ${timeout} ms.`); reject(error); controller.abort(error);}, timeout);
              context.signal.addEventListener('abort', () => reject(context.signal.reason instanceof Error ? context.signal.reason : new Error('Cancelled')), {once: true});
            });
            try {return {result: await Promise.race([running, stopped]), output};}
            catch (error) {throw Object.assign(error instanceof Error ? error : new Error(String(error)), {output});}
          });
        } finally {clearTimeout(timer); settings.signal?.removeEventListener('abort', abort);}
      },
      // Lets the app stop work it owns outside Hydra before it is removed.
      async uninstall() {if (closed) throw new Error('App is closed'); await options.definition.uninstall?.({principal});},
      async close() {if (closed) return; closed = true; for (const stop of subscriptions) stop(); for (const controller of running) controller.abort(new Error('App closed')); try {await database!.close();} finally {await release();}},
    };
  } catch (error) {try {await database?.close();} finally {await release();} throw error;}
}
