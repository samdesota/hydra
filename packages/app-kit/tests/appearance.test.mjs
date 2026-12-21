import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {createAppService} from '../server/service.ts';
import {buildApp} from '../tools/build.mjs';
import {normalizeAppIcon} from '../server/icon.ts';
import {stringifyWire, parseWire} from '@438d/hyapp/wire';
const kit = fileURLToPath(new URL('..', import.meta.url));

test('app appearance persists separately from code, pushes changes and keeps existing views/data alive', async t => {
  const directory = await mkdtemp('/tmp/hydra-app-appearance-'), events = [];
  let service = await createAppService(directory, event => events.push(event));
  t.after(async () => {await service.close(); await rm(directory, {recursive: true, force: true});});
  const built = await buildApp(path.join(kit, 'starter'));
  const installed = await service.request({type: 'install', consent: true, directory: built.output});
  const view = await service.request({type: 'open', id: installed.id});
  const updated = await service.request({type: 'update', id: installed.id, name: 'My notes', icon: {type: 'emoji', value: '🌱'}});
  assert.equal(updated.manifest.name, 'My notes'); assert.equal(updated.revision, installed.revision);
  assert.equal(events.at(-1).appearance.name, 'My notes'); assert.equal(events.at(-1).appearance.icon.value, '🌱');
  assert.deepEqual(parseWire(await service.request({type: 'call', capability: view.capability, operation: 'fetch', input: stringifyWire({name: 'notes'})})), [], 'appearance updates do not revoke or restart the open app');
  const bytes = await sharp({create: {width: 400, height: 200, channels: 4, background: '#557755'}}).png().toBuffer();
  const image = await service.request({type: 'update', id: installed.id, icon: {type: 'image', data: bytes.toString('base64')}});
  const meta = await sharp(Buffer.from(image.icon.src.split(',')[1], 'base64')).metadata();
  assert.equal(meta.width, 128); assert.equal(meta.height, 64);
  await assert.rejects(service.request({type: 'update', id: installed.id, name: ' '}));
  await assert.rejects(service.request({type: 'update', id: installed.id, icon: {type: 'emoji', value: 'plain text'}}));
  const next = await service.request({type: 'install', consent: true, id: installed.id, directory: built.output});
  assert.equal(next.manifest.name, 'My notes'); assert.deepEqual(next.icon, image.icon, 'code updates preserve chosen icon');
  await service.close(); service = await createAppService(directory);
  assert.deepEqual((await service.request({type: 'list'}))[0], next);
  const reset = await service.request({type: 'update', id: installed.id, icon: null});
  assert.equal(reset.icon, undefined); assert.equal(reset.manifest.name, 'My notes');
});

test('icon normalization rejects oversized, malformed and non-raster image inputs', async () => {
  await assert.rejects(normalizeAppIcon({type: 'image', data: Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64')}), /2 MiB/);
  await assert.rejects(normalizeAppIcon({type: 'image', data: 'not base64'}), /encoding/);
  await assert.rejects(normalizeAppIcon({type: 'image', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>').toString('base64')}), /PNG/);
  assert.equal(await normalizeAppIcon(null), undefined);
});

test('AVIF images normalize to a portable PNG', async () => {
  const bytes = await sharp({create: {width: 8, height: 8, channels: 3, background: '#24715d'}}).avif().toBuffer();
  const icon = await normalizeAppIcon({type: 'image', data: bytes.toString('base64')});
  assert.equal((await sharp(Buffer.from(icon.src.split(',')[1], 'base64')).metadata()).format, 'png');
});
