import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {assetMetadata, type AppAsset, type AppPrincipal} from '../src/protocol.ts';
import type {AppDefinition, AssetAction} from './definition.ts';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {super(message); this.status = status;}
}
export async function openAssets(directory: string, policy: AppDefinition['assets']) {
  const maxFile = z.number().int().positive().parse(policy.maxFileBytes ?? 20 * 1024 * 1024);
  const maxTotal = z.number().int().positive().parse(policy.maxTotalBytes ?? 100 * 1024 * 1024);
  await mkdir(directory, {recursive: true});
  const records = new Map<string, AppAsset>();
  for (const entry of await readdir(directory)) {
    if (entry.startsWith('.upload-')) {await rm(path.join(directory, entry), {recursive: true, force: true}); continue;}
    if (!z.uuid().safeParse(entry).success) continue;
    const record = assetMetadata.parse(JSON.parse(await readFile(path.join(directory, entry, 'meta.json'), 'utf8')));
    if (record.id !== entry) throw new Error('Asset metadata identity mismatch');
    records.set(entry, record);
  }
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation); tail = result.catch(() => {}); return result;
  }
  async function authorize(principal: AppPrincipal, action: AssetAction, asset?: AppAsset) {
    if (!await policy.authorize(principal, action, asset)) throw new HttpError(403, 'Asset access denied');
  }
  function lookup(id: string) {
    if (!z.uuid().safeParse(id).success) throw new HttpError(400, 'Invalid asset ID');
    const asset = records.get(id);
    if (!asset) throw new HttpError(404, 'Asset not found');
    return asset;
  }
  return {
    maxFile,
    async list(principal: AppPrincipal) {
      await authorize(principal, 'list');
      const visible = [];
      for (const asset of records.values()) if (await policy.authorize(principal, 'read', asset)) visible.push(asset);
      return visible;
    },
    upload(principal: AppPrincipal, bytes: Buffer, name: string, mimeType: string) {return serial(async () => {
      const asset = assetMetadata.parse({id: randomUUID(), name, mimeType,
        byteSize: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')});
      await authorize(principal, 'upload', asset);
      if (bytes.length > maxFile) throw new HttpError(413, 'File exceeds the app file limit');
      if ([...records.values()].reduce((sum, item) => sum + item.byteSize, bytes.length) > maxTotal)
        throw new HttpError(413, 'App asset quota exceeded');
      const staging = path.join(directory, `.upload-${asset.id}`);
      try {
        await mkdir(staging);
        await writeFile(path.join(staging, 'bytes'), bytes);
        await writeFile(path.join(staging, 'meta.json'), JSON.stringify(asset));
        await rename(staging, path.join(directory, asset.id));
        records.set(asset.id, asset);
      } finally {await rm(staging, {recursive: true, force: true});}
      return asset;
    });},
    read(principal: AppPrincipal, id: string) {return serial(async () => {
      const asset = lookup(id); await authorize(principal, 'read', asset);
      const bytes = await readFile(path.join(directory, id, 'bytes'));
      if (bytes.length !== asset.byteSize || createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
        throw new Error('Stored asset failed integrity check');
      return {asset, bytes};
    });},
    remove(principal: AppPrincipal, id: string) {return serial(async () => {
      const asset = lookup(id); await authorize(principal, 'delete', asset);
      await rm(path.join(directory, id), {recursive: true}); records.delete(id);
    });},
  };
}
