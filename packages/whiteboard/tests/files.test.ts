import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, mkdir, writeFile, readFile, rm, stat, symlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {openBoardStore} from '../server/store';
import {importSource, publicAddress, download} from '../server/file-import';
import {describeFile} from '../server/file-store';
import {emptyBoard, serializeBoard, parseBoard} from '../src/model';
import {fileManifest} from '../src/files';
import http from 'node:http';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {whiteboardContext, workspaceFileName} from '../../agents/server/whiteboard-context.mjs';
import {samplePdf} from './pdf-fixture.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
async function fixture(t: any) {
  const directory = await mkdtemp('/tmp/hydra-files-'), folder = directory + '/sources';
  const {mkdir} = await import('node:fs/promises'); await mkdir(folder);
  const filename = folder + '/original.png'; await writeFile(filename, png);
  let store = await openBoardStore(directory + '/database');
  const board = emptyBoard(), sessionId = crypto.randomUUID();
  const self = {id: crypto.randomUUID(), sessionId, kind: 'conversation' as const, content: '', x: 0, y: 0, width: 300, height: 200};
  board.cards.push(self);
  await store.request({type: 'import', input: {version: 1, revision: 0, boards: [board]}});
  const binding = {boardId: board.id, cardId: self.id};
  t.after(async () => {await store.close(); await rm(directory, {recursive: true, force: true});});
  return {folder, filename, board, binding, sessionId, store: () => store, directory: directory + '/database',
    async restart() {await store.close(); store = await openBoardStore(directory + '/database');}};
}
test('imports preserve bytes outside board JSON, reuse IDs, retain widget files, and export/reimport across profiles', async t => {
  const f = await fixture(t), store = f.store();
  const asset = await store.importFile(f.binding, f.sessionId, {path: f.filename}, [f.folder]);
  assert.equal(asset.sha256, createHash('sha256').update(png).digest('hex'));
  assert.equal(asset.width, 1); assert.equal(asset.height, 1); assert.equal(asset.byteSize, png.length);
  assert.ok(!JSON.stringify(await store.readBoard(f.board.id)).includes('base64'));
  const create = (kind: 'image' | 'code', extra: object) => store.mutateCard(f.binding, f.sessionId,
    {type: 'create', input: {kind, content: kind === 'code' ? '<img src="assets/photo.png">' : 'Original', x: 0, y: 0, width: 400, height: 300, ...extra}});
  const image = await create('image', {assetId: asset.id});
  const widget = await create('code', {files: [{path: 'assets/photo.png', assetId: asset.id}]});
  await assert.rejects(store.removeFile(f.binding, f.sessionId, asset.id), /referenced/);
  await store.mutateCard(f.binding, f.sessionId, {type: 'delete', input: {id: image.id}});
  assert.ok((await store.readBoard(f.board.id))?.assets.some(value => value.id === asset.id));
  await rm(f.filename); await f.restart();
  assert.equal(await f.store().readFile(f.board.id, asset.id), 'data:image/png;base64,' + png.toString('base64'));
  const board = (await f.store().readBoard(f.board.id))!;
  assert.throws(() => serializeBoard(board), /Resolve/);
  const portable = parseBoard(serializeBoard({...board, assets: [{...asset, data: await f.store().readFile(board.id, asset.id)}]}));
  const other = await fixture(t);
  const restoredId = await other.store().request({type: 'importBoard', input: portable}) as string;
  assert.equal(await other.store().readFile(restoredId, asset.id), await f.store().readFile(board.id, asset.id));
  assert.equal((await other.store().readBoard(restoredId))?.cards.find(card => card.kind === 'conversation')?.sessionId, undefined);
  portable.assets[0].data = 'data:image/png;base64,' + Buffer.from('wrong').toString('base64');
  await assert.rejects(other.store().request({type: 'importBoard', input: portable}));
  await f.store().mutateCard(f.binding, f.sessionId, {type: 'update', input: {id: widget.id, patch: {files: []}}});
  await f.store().removeFile(f.binding, f.sessionId, asset.id);
  await assert.rejects(f.store().readFile(board.id, asset.id), /not found/);
});
test('file access is scoped to authorized folders and the active board; failed changes preserve saved content', async t => {
  const f = await fixture(t), other = await fixture(t);
  await assert.rejects(f.store().importFile(f.binding, f.sessionId, {path: f.filename}, [f.folder], AbortSignal.abort()), /abort/i);
  await assert.rejects(importSource({path: f.filename}, []), /authorized/);
  await symlink(other.filename, f.folder + '/escape.png');
  await assert.rejects(importSource({path: f.folder + '/escape.png'}, [f.folder]), /authorized/);
  const asset = await other.store().importFile(other.binding, other.sessionId, {path: other.filename}, [other.folder]);
  await assert.rejects(f.store().readFile(f.board.id, asset.id), /not found/);
  await assert.rejects(f.store().mutateCard(f.binding, f.sessionId, {type: 'create', input: {
    kind: 'image', content: '', assetId: asset.id, x: 0, y: 0, width: 400, height: 300,
  }}), /Image asset/);
  await assert.rejects(f.store().importFile(f.binding, crypto.randomUUID(), {path: f.filename}, [f.folder]), /no longer attached/);
  assert.equal((await f.store().readBoard(f.board.id))?.assets.length, 0);
  assert.equal((await f.store().readBoard(f.board.id))?.cards.length, 1);
});
test('text attachments, image dimensions, path validation, and unsupported inputs fail explicitly', async t => {
  const f = await fixture(t);
  await writeFile(f.folder + '/meals.json', '{"count":20}');
  const asset = await f.store().importFile(f.binding, f.sessionId, {path: f.folder + '/meals.json'}, [f.folder]);
  assert.equal(asset.mimeType, 'application/json');
  assert.throws(() => describeFile(Buffer.from('<svg/>'), 'photo.svg'), /Supported/);
  assert.throws(() => describeFile(Buffer.from('{broken'), 'data.json'));
  assert.throws(() => describeFile(Buffer.from([255]), 'theme.css'));
  const oversized = Buffer.from(png); oversized.writeUInt32BE(40_000_001, 16);
  assert.throws(() => describeFile(oversized, 'photo.png'), /megapixels/);
  for (const path of ['../secret', '/secret', 'a/../secret', 'a%2fb', 'https://x/a', 'index.html'])
    assert.equal(fileManifest.safeParse([{path, assetId: asset.id}]).success, false, path);
  assert.equal(fileManifest.safeParse([{path: 'assets/meal.jpg', assetId: asset.id}]).success, true);
  assert.equal(fileManifest.safeParse([{path: 'a', assetId: asset.id}, {path: 'a', assetId: asset.id}]).success, false);
  assert.deepEqual(await readFile(f.folder + '/meals.json'), Buffer.from('{"count":20}'));
});
test('PDFs import as attachments and as PDF cards that save a reading position', async t => {
  const f = await fixture(t), store = f.store(), pdf = samplePdf(2);
  assert.equal(describeFile(pdf, 'book.pdf').mimeType, 'application/pdf');
  assert.equal(describeFile(Buffer.concat([Buffer.from('\n\n'), pdf]), 'download').mimeType, 'application/pdf');
  assert.throws(() => describeFile(Buffer.from('<html>not a pdf</html>'), 'book.pdf'), /Supported files: .*PDF/);
  await writeFile(f.folder + '/book.pdf', pdf);
  const asset = await store.importFile(f.binding, f.sessionId, {path: f.folder + '/book.pdf'}, [f.folder]);
  assert.equal(asset.mimeType, 'application/pdf'); assert.equal(asset.width, undefined); assert.equal(asset.byteSize, pdf.length);
  assert.equal(await store.readFile(f.board.id, asset.id), 'data:application/pdf;base64,' + pdf.toString('base64'));
  // Readers fetch bounded byte ranges instead of the whole file.
  const range = (offset: number, length: number) => store.request({type: 'fileRange', input: {boardId: f.board.id, assetId: asset.id, offset, length}});
  assert.equal(await range(5, 20), pdf.subarray(5, 25).toString('base64'));
  assert.equal(await range(pdf.length - 4, 1000), pdf.subarray(pdf.length - 4).toString('base64'));
  assert.equal(await range(pdf.length + 10, 10), '');
  await assert.rejects(range(0, 1024 * 1024 + 1));
  await assert.rejects(store.request({type: 'fileRange', input: {boardId: f.board.id, assetId: crypto.randomUUID(), offset: 0, length: 10}}), /not found/);
  const image = await store.importFile(f.binding, f.sessionId, {path: f.filename}, [f.folder]);
  const geometry = {x: 0, y: 0, width: 520, height: 680};
  const card = await store.mutateCard(f.binding, f.sessionId, {type: 'create', input: {kind: 'pdf', content: '', assetId: asset.id, ...geometry}});
  await store.mutateCard(f.binding, f.sessionId, {type: 'update', input: {id: card.id, patch: {content: '{"page":2,"offset":0.5}'}}});
  assert.equal((await store.readCard(f.board.id, card.id))?.content, '{"page":2,"offset":0.5}');
  await assert.rejects(store.mutateCard(f.binding, f.sessionId, {type: 'update', input: {id: card.id, patch: {content: '{"page":0}'}}}));
  // The reader's own zoom is part of the saved view, within 25–500%.
  await store.mutateCard(f.binding, f.sessionId, {type: 'update', input: {id: card.id, patch: {content: '{"page":2,"offset":0.5,"zoom":1.65}'}}});
  assert.equal((await store.readCard(f.board.id, card.id))?.content, '{"page":2,"offset":0.5,"zoom":1.65}');
  await assert.rejects(store.mutateCard(f.binding, f.sessionId, {type: 'update', input: {id: card.id, patch: {content: '{"page":2,"offset":0.5,"zoom":9}'}}}));
  await store.mutateCard(f.binding, f.sessionId, {type: 'update', input: {id: card.id, patch: {content: '{"page":2,"offset":0.5}'}}});
  await assert.rejects(store.mutateCard(f.binding, f.sessionId, {type: 'update', input: {id: card.id, patch: {}, assetId: image.id}}), /PDF asset/);
  // Swapping the document resets the reading position unless one is supplied.
  await writeFile(f.folder + '/other.pdf', samplePdf(3, 'Other'));
  const swapped = await store.importFile(f.binding, f.sessionId, {path: f.folder + '/other.pdf'}, [f.folder]);
  await store.mutateCard(f.binding, f.sessionId, {type: 'update', input: {id: card.id, patch: {}, assetId: swapped.id}});
  assert.equal((await store.readCard(f.board.id, card.id))?.content, '{"page":1,"offset":0}');
  await store.mutateCard(f.binding, f.sessionId, {type: 'update', input: {id: card.id, patch: {content: '{"page":2,"offset":0.5}'}, assetId: asset.id}});
  assert.equal((await store.readCard(f.board.id, card.id))?.content, '{"page":2,"offset":0.5}');
  await store.removeFile(f.binding, f.sessionId, swapped.id);
  await assert.rejects(store.mutateCard(f.binding, f.sessionId, {type: 'create', input: {kind: 'image', content: '', assetId: asset.id, ...geometry}}), /Image asset/);
  await assert.rejects(store.mutateCard(f.binding, f.sessionId, {type: 'create', input: {kind: 'pdf', content: '', ...geometry}}), /PDF cards require/);
  await assert.rejects(store.removeFile(f.binding, f.sessionId, asset.id), /referenced/);
  const read = (id: string) => store.readFile(f.board.id, id);
  const context = await whiteboardContext(store.readBoard, f.binding, f.sessionId, store.mutateCard, {read, workspace: f.folder});
  await assert.rejects(context.call('view_whiteboard_file', {assetId: asset.id}), /not an image; use open_whiteboard_file/);
  // Agents open board files as ordinary local files so their own tools and skills apply.
  const opened = JSON.parse((await context.call('open_whiteboard_file', {assetId: asset.id})).content[0].text as string);
  assert.equal(opened.path, `${f.folder}/whiteboard-files/${asset.sha256.slice(0, 16)}/book.pdf`);
  assert.deepEqual(await readFile(opened.path), pdf);
  assert.equal(opened.mimeType, 'application/pdf'); assert.deepEqual(opened.cardIds, [card.id]);
  await writeFile(opened.path, 'edited locally');
  assert.equal(JSON.parse((await context.call('open_whiteboard_file', {assetId: asset.id})).content[0].text as string).path, opened.path);
  assert.deepEqual(await readFile(opened.path), pdf);
  assert.equal(await store.readFile(f.board.id, asset.id), 'data:application/pdf;base64,' + pdf.toString('base64'));
  const withoutWorkspace = await whiteboardContext(store.readBoard, f.binding, f.sessionId, store.mutateCard, {read});
  await assert.rejects(withoutWorkspace.call('open_whiteboard_file', {assetId: asset.id}), /session workspace/);
  await assert.rejects(context.call('open_whiteboard_file', {assetId: crypto.randomUUID()}), /not found/);
  for (const [name, type, expected] of [['../../etc/passwd', 'application/pdf', 'passwd.pdf'], ['Report.PDF', 'application/pdf', 'Report.PDF'],
    ['photo.jpeg', 'image/jpeg', 'photo.jpeg'], ['download', 'image/png', 'download.png'], ['..', 'text/css', 'file.css'], ['a:b|c.json', 'application/json', 'a_b_c.json'],
    ['C:\\Users\\me\\paper.pdf', 'application/pdf', 'paper.pdf']] as const)
    assert.equal(workspaceFileName(name, type), expected, name);
  const listed = JSON.parse((await context.call('list_whiteboard_files', {})).content[0].text as string);
  assert.deepEqual(listed.files.find((file: any) => file.assetId === asset.id).cardIds, [card.id]);
  // Portable exports carry PDF bytes and restore the card with its position.
  const board = (await store.readBoard(f.board.id))!;
  const portable = parseBoard(serializeBoard({...board, assets: await Promise.all(board.assets.map(async value => ({...value, data: await store.readFile(board.id, value.id)})))}));
  const other = await fixture(t), restored = await other.store().request({type: 'importBoard', input: portable}) as string;
  assert.equal((await other.store().readBoard(restored))?.cards.find(value => value.kind === 'pdf')?.content, '{"page":2,"offset":0.5}');
  assert.equal(await other.store().readFile(restored, asset.id), await store.readFile(board.id, asset.id));
});
test('URL imports reject private addresses, credentials and unsupported schemes before connecting', async () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.2.3', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2002:7f00:1::']) assert.equal(publicAddress(address), false, address);
  assert.equal(publicAddress('93.184.215.14'), true); assert.equal(publicAddress('2606:4700::1111'), true);
  assert.equal(publicAddress('2001:4860:4860::8888'), true); assert.equal(publicAddress('2001:db8::1'), false);
  for (const url of ['http://127.0.0.1/image', 'http://[::1]/image', 'file:///etc/passwd', 'https://user:pass@example.com/a'])
    await assert.rejects(download(new URL(url), AbortSignal.timeout(1000)), /public|HTTP/);
});

test('URL downloads pin the public address, preserve bytes, and recheck redirects and streamed limits', async t => {
  let redirect = false, tooLarge = false, publicRedirect = false, requests = 0;
  t.mock.method(http, 'get', (_url: URL, options: any, callback: any) => {
    requests++;
    assert.equal(options.headers['User-Agent'], 'Mozilla/5.0');
    assert.equal(options.headers['Accept-Encoding'], 'identity');
    options.lookup('ignored', {all: true}, (error: unknown, addresses: unknown) => {
      assert.equal(error, null); assert.deepEqual(addresses, [{address: '93.184.215.14', family: 4}]);
    });
    const response: any = Readable.from(tooLarge ? [Buffer.alloc(21 * 1024 * 1024)] : [png.subarray(0, 20), png.subarray(20)]);
    response.statusCode = redirect || publicRedirect ? 302 : 200;
    response.headers = redirect ? {location: 'http://127.0.0.1/private'} : publicRedirect ? {location: 'http://93.184.215.14/redirected.png'} : {};
    publicRedirect = false;
    queueMicrotask(() => callback(response)); return new EventEmitter();
  });
  const url = new URL('http://93.184.215.14/image.png');
  assert.deepEqual(await download(url, AbortSignal.timeout(1000)), png);
  const imported = await importSource({url: url.href}, []);
  assert.equal(imported.name, 'image.png'); assert.deepEqual(imported.bytes, png);
  publicRedirect = true; requests = 0;
  assert.deepEqual(await download(url, AbortSignal.timeout(1000)), png);
  assert.equal(requests, 2);
  redirect = true;
  await assert.rejects(download(url, AbortSignal.timeout(1000)), /public/);
  redirect = false; tooLarge = true;
  await assert.rejects(download(url, AbortSignal.timeout(1000)), /exceeds/);
});

test('agent file tools import, list, inspect, attach, replace, remove and revoke without base64 arguments', async t => {
  const f = await fixture(t), store = f.store();
  const context = await whiteboardContext(store.readBoard, f.binding, f.sessionId, store.mutateCard, {
    import: (input: unknown) => store.importFile(f.binding, f.sessionId, input, [f.folder]),
    read: (assetId: string) => store.readFile(f.board.id, assetId),
    remove: (assetId: string) => store.removeFile(f.binding, f.sessionId, assetId),
  });
  const json = (result: any) => JSON.parse(result.content[0].text);
  const imported = json(await context.call('import_whiteboard_file', {path: f.filename}));
  assert.ok(imported.assetId); assert.equal(imported.data, undefined);
  assert.equal(json(await context.call('list_whiteboard_files')).files[0].assetId, imported.assetId);
  assert.equal((await context.call('view_whiteboard_file', {assetId: imported.assetId})).content[1].data, png.toString('base64'));
  const image = json(await context.call('create_whiteboard_card', {kind: 'image', assetId: imported.assetId, content: 'Original', x: 0, y: 0, width: 400, height: 300}));
  assert.equal((await context.call('view_whiteboard_image', {id: image.id})).content[1].data, png.toString('base64'));
  await assert.rejects(context.call('remove_whiteboard_file', {assetId: imported.assetId}), new RegExp(image.id));
  const replacement = json(await context.call('import_whiteboard_file', {path: f.filename, name: 'Replacement.png'}));
  await context.call('update_whiteboard_card', {id: image.id, patch: {}, assetId: replacement.assetId});
  await context.call('remove_whiteboard_file', {assetId: imported.assetId});
  // Removing one ID must not delete bytes shared by a second imported ID.
  assert.equal((await context.call('view_whiteboard_image', {id: image.id})).content[1].data, png.toString('base64'));
  await store.session.dispatch('change', {type: 'removeCard', id: f.board.id, cardId: f.binding.cardId});
  await assert.rejects(context.call('import_whiteboard_file', {path: f.filename}), /no longer attached/);
});

test('agents add imported images to Markdown cards, which keep those files in use', async t => {
  const f = await fixture(t), store = f.store();
  const asset = await store.importFile(f.binding, f.sessionId, {path: f.filename}, [f.folder]);
  const context = await whiteboardContext(store.readBoard, f.binding, f.sessionId, store.mutateCard, {
    import: (input: unknown) => store.importFile(f.binding, f.sessionId, input, [f.folder]), read: (id: string) => store.readFile(f.board.id, id),
    remove: (id: string) => store.removeFile(f.binding, f.sessionId, id)});
  const note = await store.mutateCard(f.binding, f.sessionId, {type: 'create', input: {kind: 'markdown', content: 'Recipe', x: 0, y: 0, width: 300, height: 200}});
  await context.call('add_whiteboard_markdown_image', {cardId: note.id, assetId: asset.id, alt: 'Soup', widthPercent: 60});
  const content = (await store.readBoard(f.board.id))!.cards.find(card => card.id === note.id)!.content;
  assert.equal(content, `Recipe\n\n![Soup](hydra-asset:${asset.id}#width=60)`);
  await assert.rejects(context.call('remove_whiteboard_file', {assetId: asset.id}), /referenced/);
  await assert.rejects(store.removeFile(f.binding, f.sessionId, asset.id), /referenced/);
  const listed = JSON.parse((await context.call('list_whiteboard_files', {})).content[0].text);
  assert.deepEqual(listed.files[0].cardIds, [note.id]);
  await assert.rejects(context.call('add_whiteboard_markdown_image', {cardId: note.id, assetId: crypto.randomUUID()}), /Image file not found/);
  await assert.rejects(context.call('add_whiteboard_markdown_image', {cardId: f.binding.cardId, assetId: asset.id}), /Markdown card not found/);
  await assert.rejects(context.call('add_whiteboard_markdown_image', {cardId: note.id, assetId: asset.id, widthPercent: 5}));
});

test('large PDFs arrive as staged raw bytes and agents copy them on disk', async t => {
  const f = await fixture(t), store = f.store(), staging = f.directory + '/staging';
  // Over the 20 MiB image limit; only PDFs may be this large.
  const pdf = samplePdf(600, 'Page', 1800, 10);
  assert.ok(pdf.length > 20 * 1024 * 1024, String(pdf.length));
  await mkdir(staging, {recursive: true});
  const uploadId = crypto.randomUUID();
  await writeFile(`${staging}/${uploadId}`, pdf);
  const upload = (input: object) => store.request({type: 'uploadStaged', input: {boardId: f.board.id, name: 'Atlas.pdf', ...input}});
  await assert.rejects(upload({uploadId, byteSize: pdf.length - 1}), /incomplete/);
  await assert.rejects(stat(`${staging}/${uploadId}`), /ENOENT/);
  await writeFile(`${staging}/${uploadId}`, pdf);
  const asset = await upload({uploadId, byteSize: pdf.length}) as any;
  assert.equal(asset.mimeType, 'application/pdf'); assert.equal(asset.byteSize, pdf.length);
  await assert.rejects(stat(`${staging}/${uploadId}`), /ENOENT/);
  assert.equal(await store.request({type: 'fileRange', input: {boardId: f.board.id, assetId: asset.id, offset: pdf.length - 5, length: 5}}), pdf.subarray(-5).toString('base64'));
  // Large non-PDF files keep the image limit.
  const other = crypto.randomUUID();
  await writeFile(`${staging}/${other}`, Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex'), Buffer.alloc(21 * 1024 * 1024)]));
  await assert.rejects(upload({uploadId: other, byteSize: 21 * 1024 * 1024 + 33}), /at most 20 MiB/);
  // Agents receive an on-disk copy, not a base64 round trip.
  const read = async () => {throw new Error('stored files must be copied from disk');};
  const context = await whiteboardContext(store.readBoard, f.binding, f.sessionId, store.mutateCard, {read, path: (id: string) => store.filePath(f.board.id, id), workspace: f.folder});
  const opened = JSON.parse((await context.call('open_whiteboard_file', {assetId: asset.id})).content[0].text as string);
  assert.equal(opened.byteSize, pdf.length);
  assert.deepEqual(await readFile(opened.path), pdf);
  await writeFile(opened.path, 'edited');
  await context.call('open_whiteboard_file', {assetId: asset.id});
  assert.deepEqual(await readFile(opened.path), pdf);
});
