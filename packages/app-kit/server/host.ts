import {mkdir, open, rm} from 'node:fs/promises';
import path from 'node:path';
import {hydb} from '@438d/hydb';
import {openNodeStorage} from '@438d/hydb/node';
import {hyapp} from '@438d/hyapp';
import {appPrincipal, identifier, type AppManifest} from '../src/protocol.ts';
import type {AppDefinition, FunctionContext} from './definition.ts';
import {openAssets} from './assets.ts';

// Only the browser-owned worker opens this runtime. There is no HTTP listener.
export async function openApp(options: {manifest: AppManifest; definition: AppDefinition; directory: string; installationId: string}) {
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
    const storage = await openNodeStorage({schema: options.definition.schema, directory: path.join(directory, 'db'), migrations: options.definition.migrations});
    try {database = await hydb.database({schema: options.definition.schema, storage});}
    catch (error) {await storage.close(); throw error;}
    const assets = await openAssets(path.join(directory, 'assets'), options.definition.assets);
    const principal = appPrincipal.parse({appId: options.manifest.id, installationId, userId: 'local'});
    const gateway = hyapp.gateway({database, principal: options.definition.principal, registry: options.definition.commands, readPolicies: options.definition.readPolicies});
    const session = gateway.forPrincipal(principal);
    const context: FunctionContext = {principal, gateway: session, assets: {
      list: () => assets.list(principal),
      upload: (bytes, name, mimeType) => assets.upload(principal, Buffer.from(bytes), name, mimeType),
      read: id => assets.read(principal, id),
      remove: id => assets.remove(principal, id),
    }};
    let closed = false;
    const subscriptions = new Set<() => void>();
    return {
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
          const functions = options.definition.functions;
          if (typeof input?.name !== 'string' || !functions || !Object.hasOwn(functions.contracts, input.name) || !Object.hasOwn(functions.handlers, input.name)) throw new Error('Unknown app function');
          const contract = functions.contracts[input.name]!;
          const parsed = contract.input.safeParse(input.input);
          if (!parsed.success) throw new Error(`Invalid input for ${input.name}: ${parsed.error.message}`);
          const result = await functions.handlers[input.name]!(context, parsed.data);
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
      async close() {if (closed) return; closed = true; for (const stop of subscriptions) stop(); try {await database!.close();} finally {await release();}},
    };
  } catch (error) {try {await database?.close();} finally {await release();} throw error;}
}
