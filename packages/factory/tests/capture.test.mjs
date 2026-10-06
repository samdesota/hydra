import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../server/store.mjs';
import {createCaptureService} from '../server/capture.mjs';
import {createFactoryServer} from '../server/http.mjs';
import {taskQuery} from '../src/model.ts';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6mS8AAAAASUVORK5CYII=', 'base64');

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-capture-test-'));
  const store = await openStore(directory);
  t.after(async () => {await store.close(); await rm(directory, {recursive: true, force: true});});
  return {directory, store};
}
test('screenshot task generation attaches a durable image and retries do not duplicate tasks', async t => {
  const {directory, store} = await fixture(t);
  let calls = 0;
  const service = createCaptureService(store, directory, {
    capture: file => writeFile(file, png),
    generate: async ({image, description, context}) => {
      calls++;
      assert.deepEqual(await readFile(image), png);
      assert.equal(description, 'Make the button purple'); assert.equal(context, 'Hydra shell');
      return {title: 'Make the capture button purple', description: 'Change the capture button to purple.'};
    },
  });
  const shot = await service.screenshot();
  assert.ok(shot.preview.startsWith('data:image/png;base64,'));
  const input = {id: shot.id, description: 'Make the button purple', context: 'Hydra shell'};
  const [first, retry] = await Promise.all([service.create(input), service.create(input)]);
  assert.deepEqual(first, retry); assert.equal(calls, 1);
  const reopened = createCaptureService(store, directory, {generate: () => {throw Error('Must reuse saved task');}});
  assert.deepEqual(await reopened.create(input), first);
  assert.deepEqual(await reopened.image(shot.id), png);
  const [task] = await store.session.fetch(taskQuery);
  assert.equal(task.status, 'todo'); assert.equal(task.title, first.title);
  assert.ok(task.description.includes(`/api/screenshots/${shot.id}`));
  assert.ok(task.description.includes('### Original request\nMake the button purple'));
  await assert.rejects(reopened.image('../secrets'));
});
test('failed generation preserves screenshot for retry; cancelled captures and invalid requests create no tasks', async t => {
  const {directory, store} = await fixture(t);
  let fail = true;
  const service = createCaptureService(store, directory, {capture: file => writeFile(file, png), generate: () => {
    if (fail) throw Error('Codex unavailable');
    return {title: 'Fix button', description: 'Fix the button.'};
  }});
  const shot = await service.screenshot();
  await assert.rejects(service.create({id: shot.id, description: 'Fix button'}), /Codex unavailable/);
  assert.deepEqual(await service.image(shot.id), png);
  assert.equal((await store.session.fetch(taskQuery)).length, 0);
  await assert.rejects(service.create({id: shot.id, description: ' '}));
  const cancelled = createCaptureService(store, directory, {capture: async () => {}});
  await assert.rejects(cancelled.screenshot(), /cancelled/);
  fail = false;
  await service.create({id: shot.id, description: 'Fix button'});
  assert.equal((await store.session.fetch(taskQuery)).length, 1);
});
test('capture HTTP endpoints require token and only permit the exact Hydra shell origin', async t => {
  const {directory, store} = await fixture(t);
  let calls = 0;
  const captureService = createCaptureService(store, directory, {capture: file => {calls++; return writeFile(file, png);}, generate: () => ({title: 'Fix button', description: 'Fix button.'})});
  const server = createFactoryServer(store, {captureService});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve));});
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const origin of ['https://example.com', 'chrome://webui-browser.evil', 'null']) {
    assert.equal((await fetch(base + '/api/config', {headers: {origin}})).status, 403);
  }
  const origin = 'chrome://webui-browser';
  const config = await fetch(base + '/api/config', {headers: {origin}});
  assert.equal(config.headers.get('access-control-allow-origin'), origin);
  const {token} = await config.json();
  assert.equal((await fetch(base + '/api/capture', {method: 'POST', headers: {origin}})).status, 401);
  assert.equal(calls, 0);
  const headers = {origin, 'x-factory-token': token, 'content-type': 'application/json'};
  const shot = await (await fetch(base + '/api/capture', {method: 'POST', headers})).json();
  const invalid = await fetch(base + '/api/capture/task', {method: 'POST', headers, body: 'null'});
  assert.equal(invalid.status, 400); assert.equal(calls, 1);
  const result = await fetch(base + '/api/capture/task', {method: 'POST', headers, body: JSON.stringify({id: shot.id, description: 'Fix button'})});
  assert.equal(result.status, 200);
  const image = await fetch(base + '/api/screenshots/' + shot.id);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
});
