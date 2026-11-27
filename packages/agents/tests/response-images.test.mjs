import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {openStore} from '../server/store.mjs';
import {createService} from '../server/service.mjs';
import {createRequests} from '../server/requests.mjs';
import {responseImage as load, sniffImage, MAX_IMAGE_BYTES} from '../server/response-images.mjs';

const png = await sharp({create: {width: 40, height: 30, channels: 3, background: '#c9b79c'}}).png().toBuffer();
async function folder(t) {
  const directory = await realpath(await mkdtemp('/tmp/hydra-response-images-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  return directory;
}

test('sniffing accepts raster images only', async () => {
  assert.equal(sniffImage(png), 'image/png');
  assert.equal(sniffImage(await sharp(png).jpeg().toBuffer()), 'image/jpeg');
  assert.equal(sniffImage(await sharp(png).webp().toBuffer()), 'image/webp');
  assert.equal(sniffImage(await sharp(png).gif().toBuffer()), 'image/gif');
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), undefined);
  assert.equal(sniffImage(Buffer.from('<html><body>not an image</body></html>')), undefined);
});

test('local images are served only from allowed folders', async t => {
  const root = await folder(t), allowed = path.join(root, 'allowed'), outside = path.join(root, 'outside');
  await mkdir(allowed); await mkdir(outside);
  await writeFile(path.join(allowed, 'sweater.png'), png);
  await writeFile(path.join(outside, 'secret.png'), png);
  await writeFile(path.join(allowed, 'page.png'), '<html>disguised</html>');
  await writeFile(path.join(allowed, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(path.join(allowed, 'huge.png'), Buffer.alloc(MAX_IMAGE_BYTES + 1));
  await symlink(path.join(outside, 'secret.png'), path.join(allowed, 'link.png'));
  const image = await load(path.join(allowed, 'sweater.png'), [allowed]);
  assert.equal(image.mimeType, 'image/png');
  assert.deepEqual(Buffer.from(image.base64, 'base64'), png);
  assert.equal((await load(pathToFileURL(path.join(allowed, 'sweater.png')).href, [allowed])).base64, image.base64);
  await assert.rejects(load(path.join(outside, 'secret.png'), [allowed]), /inside a folder/);
  await assert.rejects(load(path.join(allowed, '..', 'outside', 'secret.png'), [allowed]), /inside a folder/);
  await assert.rejects(load(path.join(allowed, 'link.png'), [allowed]), /inside a folder/);
  await assert.rejects(load(allowed, [allowed]), /inside a folder/);
  await assert.rejects(load('sweater.png', [allowed]), /absolute/);
  await assert.rejects(load(path.join(allowed, 'page.png'), [allowed]), /Only PNG, JPEG, GIF and WebP/);
  await assert.rejects(load(path.join(allowed, 'logo.svg'), [allowed]), /Only PNG, JPEG, GIF and WebP/);
  await assert.rejects(load(path.join(allowed, 'huge.png'), [allowed]), /exceeds/);
  await assert.rejects(load('javascript:alert(1)', [allowed]), /absolute/);
});

test('large images are downscaled for display', async t => {
  const root = await folder(t);
  const big = await sharp({create: {width: 3000, height: 1500, channels: 3, background: '#345'}}).png().toBuffer();
  await writeFile(path.join(root, 'big.png'), big);
  const image = await load(path.join(root, 'big.png'), [root]);
  assert.equal(image.mimeType, 'image/webp');
  assert.deepEqual([image.width, image.height], [2000, 1000]);
});

test('web images are left to the page, never fetched by the worker', async () => {
  for (const src of ['https://images.example/sweater.png', 'http://127.0.0.1/a.png', 'HTTP://169.254.169.254/latest'])
    await assert.rejects(load(src, ['/']), /load in the page/, src);
});

test('the images request resolves session folders and workspace', async t => {
  const directory = await folder(t), project = path.join(directory, 'project');
  await mkdir(project);
  await writeFile(path.join(project, 'sweater.png'), png);
  const store = await openStore(path.join(directory, 'store'));
  const service = await createService(store, {codex: {capabilities: {}, async *run() {}}});
  t.after(async () => {await service.close(); await store.close();});
  const request = createRequests(store, service);
  const session = {id: randomUUID()};
  await request({path: '/sessions', body: {id: randomUUID(), sessionId: session.id, provider: 'codex', model: '', prompt: 'Show the sweater', folders: [project]}});
  const image = await request({path: `/sessions/${session.id}/images`, body: {src: path.join(project, 'sweater.png')}});
  assert.equal(image.mimeType, 'image/png');
  const workspace = path.join(store.directory, 'empty', session.id);
  await mkdir(workspace, {recursive: true});
  await writeFile(path.join(workspace, 'board.png'), png);
  assert.equal((await request({path: `/sessions/${session.id}/images`, body: {src: path.join(workspace, 'board.png')}})).mimeType, 'image/png');
  await assert.rejects(request({path: `/sessions/${session.id}/images`, body: {src: path.join(directory, 'store', 'agents.db')}}), /inside a folder|not found/);
  await assert.rejects(request({path: `/sessions/${session.id}/images`, body: {}}), /Invalid image source/);
});
