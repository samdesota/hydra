import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, realpath, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {openStore, turns} from '../server/store.mjs';
import {createService} from '../server/service.mjs';
import {createRequests} from '../server/requests.mjs';
import {codexAdapter} from '../adapters/codex.mjs';
import {anthropicAdapter} from '../adapters/anthropic.mjs';
import {openAdapter, fileTool} from '../adapters/open.mjs';

const png = await sharp({create: {width: 40, height: 30, channels: 3, background: '#3a7'}}).png().toBuffer();
const notes = Buffer.from('Tee: heather grey, size M, cropped boxy fit.\n'.repeat(9000)); // ~400 KB: several upload pages
async function fixture(t, run) {
  const directory = await realpath(await mkdtemp('/tmp/hydra-attachments-'));
  const store = await openStore(directory);
  const service = await createService(store, {codex: {capabilities: {}, run}});
  const request = createRequests(store, service);
  t.after(async () => {await service.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  return {directory, store, service, request};
}
async function settled(store, id) {
  for (let n = 0; n < 200; n++) {
    const turn = await store.get(turns, id); if (turn?.status !== 'running') return turn;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Turn did not settle.');
}
// Mirrors the renderer: sequential base64 pages over the bridge.
async function upload(request, bytes, page = 192 * 1024) {
  const id = randomUUID();
  for (let offset = 0; offset < bytes.length; offset += page)
    await request({path: '/attachments/upload', body: {id, offset, data: bytes.subarray(offset, offset + page).toString('base64')}});
  return id;
}

test('attached files are stored with the turn, readable by the agent, and shown in history', async t => {
  const seen = [];
  const {store, request} = await fixture(t, async function* (input) {seen.push(input); yield {type: 'final', text: 'Nice tee'};});
  const image = {id: await upload(request, png), name: 'tee.png', mimeType: 'image/png', size: 1};
  const document = {id: await upload(request, notes), name: '../notes/fit.txt', mimeType: 'text/plain'};
  const sessionId = randomUUID(), id = randomUUID();
  const body = {sessionId, id, provider: 'codex', model: '', folders: [], prompt: 'Here it is', attachments: [image, document]};
  await request({path: '/sessions', body});
  assert.equal((await settled(store, id)).status, 'completed');

  const [run] = seen;
  assert.deepEqual(run.attachments.map(file => [file.name, file.mimeType, file.size]), [['tee.png', 'image/png', png.length], ['../notes/fit.txt', 'text/plain', notes.length]]);
  assert.deepEqual(await readFile(run.attachments[0].path), png);
  assert.deepEqual(await readFile(run.attachments[1].path), notes);
  assert.equal(path.basename(run.attachments[1].path), '.._notes_fit.txt'.replace(/^\.+/, ''));
  assert.ok(run.attachments.every(file => run.readableFolders.includes(path.dirname(file.path))));
  for (const file of run.attachments) assert.ok(run.prompt.includes(file.path));
  assert.match(run.prompt, /"tee\.png" \(image\/png, 1 KB, also included as an image\)/);

  // History, events and thumbnails expose metadata and bytes, never paths.
  const {turns: history} = await request({path: `/sessions/${sessionId}`});
  assert.deepEqual(history[0].attachments.map(file => file.name), ['tee.png', '../notes/fit.txt']);
  assert.ok(!JSON.stringify(history).includes(store.directory));
  const events = await request({path: `/sessions/${sessionId}/events?after=0`});
  assert.ok(events.filter(event => event.type === 'turn').every(event => event.turn.attachments?.length === 2));
  const thumbnail = await request({path: `/sessions/${sessionId}/attachments/${image.id}/thumbnail`});
  assert.equal(thumbnail.mimeType, 'image/webp'); assert.ok(thumbnail.base64.length > 10);
  const pages = []; let offset = 0;
  for (;;) {
    const page = await request({path: `/sessions/${sessionId}/attachments/${document.id}?offset=${offset}`});
    pages.push(Buffer.from(page.base64, 'base64'));
    if (page.next >= page.size) break; offset = page.next;
  }
  assert.deepEqual(Buffer.concat(pages), notes);
  await assert.rejects(request({path: `/sessions/${randomUUID()}/attachments/${image.id}`}), /Session not found/);

  // A retry of the same request returns the saved turn; reusing its ID for other files does not.
  const retry = await request({path: `/sessions/${sessionId}/turns`, body: {id, prompt: 'Here it is', attachments: [image, document]}});
  assert.equal(retry.attachments.length, 2); assert.equal(seen.length, 1);
  await assert.rejects(request({path: `/sessions/${sessionId}/turns`, body: {id, prompt: 'Here it is', attachments: [image]}}), /already used/);

  // Attachments alone are a message; the earlier files stay readable on later turns.
  const photo = {id: await upload(request, png), name: 'back.png', mimeType: 'image/png'}, next = randomUUID();
  await request({path: `/sessions/${sessionId}/turns`, body: {id: next, prompt: '', attachments: [photo]}});
  assert.equal((await settled(store, next)).status, 'completed');
  assert.equal(seen[1].readableFolders.length, 3);
  await assert.rejects(request({path: `/sessions/${sessionId}/turns`, body: {id: randomUUID(), prompt: ' '}}), /Enter a message/);
  await assert.rejects(request({path: `/sessions/${sessionId}/turns`, body: {id: randomUUID(), prompt: 'Again', attachments: [{id: randomUUID(), name: 'missing.png', mimeType: 'image/png'}]}}), /was not uploaded/);
});

test('uploads are bounded and must arrive in order', async t => {
  const {request} = await fixture(t, async function* () {});
  const id = randomUUID();
  await request({path: '/attachments/upload', body: {id, offset: 0, data: Buffer.from('abc').toString('base64')}});
  await assert.rejects(request({path: '/attachments/upload', body: {id, offset: 10, data: 'AAAA'}}), /offset/);
  await assert.rejects(request({path: '/attachments/upload', body: {id: randomUUID(), offset: 20 * 1024 * 1024, data: 'AAAA'}}), /offset/);
  await assert.rejects(request({path: '/attachments/upload', body: {id: 'not-a-uuid', offset: 0, data: 'AAAA'}}));
});

test('providers receive attached images as image input and files as readable paths', async t => {
  const directory = await realpath(await mkdtemp('/tmp/hydra-attachment-adapters-')); t.after(() => rm(directory, {recursive: true, force: true}));
  const folder = path.join(directory, 'attachment'), imagePath = path.join(directory, 'tee.png');
  await writeFile(imagePath, png); await writeFile(directory + '/notes.txt', 'Boxy fit');
  const attachments = [{id: randomUUID(), name: 'tee.png', mimeType: 'image/png', size: png.length, path: imagePath},
    {id: randomUUID(), name: 'notes.txt', mimeType: 'text/plain', size: 8, path: directory + '/notes.txt'}];
  const input = {session: {model: 'test', folders: [], resumeId: ''}, prompt: 'What goes with this?', cwd: '/tmp', signal: new AbortController().signal, attachments, readableFolders: [folder]};

  let codexInput;
  await Array.fromAsync(codexAdapter(() => ({
    request: async (method, params) => {if (method === 'turn/start') codexInput = params.input; return {thread: {id: 't'}, turn: {id: 'u'}};},
    notify() {}, close() {}, async *messages() {yield {method: 'turn/completed', params: {turn: {id: 'u', status: 'completed'}}};},
  })).run(input));
  assert.deepEqual(codexInput, [{type: 'text', text: 'What goes with this?'}, {type: 'localImage', path: imagePath}]);

  let claude, message;
  await Array.fromAsync(anthropicAdapter(options => {claude = options; return (async function* () {
    for await (const value of options.prompt) {message = value; break;}
    yield {type: 'result', subtype: 'success', result: 'Done'};
  })();}).run(input));
  assert.deepEqual(claude.options.tools, {type: 'preset', preset: 'claude_code'});
  assert.deepEqual(claude.options.additionalDirectories, [folder]);
  assert.equal(message.message.content[0].text, 'What goes with this?');
  assert.equal(message.message.content[1].type, 'image'); assert.equal(message.message.content[1].source.media_type, 'image/png');
  assert.equal(message.message.content.length, 2);

  let body;
  await Array.fromAsync(openAdapter('http://fixture', async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({message: {content: 'Done'}, done: true}) + '\n');
  }).run({...input, checkpoint: async () => []}));
  assert.equal(body.messages.at(-1).images.length, 1); assert.equal(body.tools.length, 3);
  // Attachment folders are read-only for open models.
  await assert.rejects(fileTool('write_file', {path: directory + '/notes.txt', content: 'x'}, [], [directory]), /selected folder/);
  assert.equal(await fileTool('read_file', {path: directory + '/notes.txt'}, [], [directory]), 'Boxy fit');
});
