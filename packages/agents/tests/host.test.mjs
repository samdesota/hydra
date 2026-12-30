import test from 'node:test';
import assert from 'node:assert/strict';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {openStore} from '../server/store.mjs';
import {createService} from '../server/service.mjs';
import {boardRpc} from '../../whiteboard/src/bridge.ts';
import {boardRecords} from '../../whiteboard/src/records.ts';
const entry = fileURLToPath(new URL('../server/worker.mjs', import.meta.url));
function start(directory, env = {}) {
  const child = spawn(process.execPath, [entry, directory], {stdio: ['pipe', 'pipe', 'pipe'], env: {...process.env, ...env}});
  const lines = readline.createInterface({input: child.stdout}); const pending = [];
  lines.on('line', line => {const response = JSON.parse(line); const next = pending.shift(); response.error ? next.reject(new Error(response.error)) : next.resolve(response.result);});
  let errors = ''; child.stderr.on('data', value => {errors += value;});
  const exited = new Promise(resolve => child.once('exit', code => {for (const p of pending) p.reject(new Error(errors)); resolve(code);}));
  return {child, exited, request(path, body) {return new Promise((resolve, reject) => {pending.push({resolve, reject}); child.stdin.write(JSON.stringify({path, body}) + '\n');});},
    async stop() {child.stdin.end(); await exited;}};
}
test('private worker starts without a listener, exits on browser pipe closure, and retains summaries', async t => {
  const directory = await mkdtemp('/tmp/hydra-agent-host-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  const store = await openStore(directory), id = randomUUID(), turnId = randomUUID();
  const service = await createService(store, {codex: {async *run() {yield {type: 'final', text: 'Persisted answer'};}}});
  await service.create({sessionId: id, id: turnId, provider: 'codex', model: '', folders: [], prompt: 'Persist me'});
  while ((await store.listTurns(id))[0].status === 'running') await new Promise(resolve => setTimeout(resolve, 10));
  await service.close(); await store.close();
  const first = start(directory); t.after(() => first.stop());
  assert.equal((await first.request('/config')).hostId, 'local');
  const snapshot = await first.request(`/sessions/${id}`); assert.equal(snapshot.turns[0].final, 'Persisted answer');
  await first.stop(); assert.equal(await first.exited, 0);
  const restarted = start(directory); t.after(() => restarted.stop());
  assert.equal((await restarted.request(`/sessions/${id}`)).turns[0].status, 'completed');
});

test('slow provider discovery never holds up conversations and starts once', async t => {
  const directory = await mkdtemp('/tmp/hydra-agent-discovery-'), starts = `${directory}/starts`, fake = `${directory}/provider`;
  t.after(() => rm(directory, {recursive: true, force: true}));
  // Both CLIs start, record it, and never answer.
  await writeFile(fake, `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(starts)}, process.argv.includes('app-server') ? 'codex\\n' : 'claude\\n');\nprocess.stdin.resume().on('end', () => process.exit());\n`, {mode: 0o755});
  const store = await openStore(directory), id = randomUUID();
  const service = await createService(store, {codex: {async *run() {yield {type: 'final', text: 'Answer'};}}});
  await service.create({sessionId: id, id: randomUUID(), provider: 'codex', model: '', folders: [], prompt: 'Hello'});
  while ((await store.listTurns(id))[0].status === 'running') await new Promise(resolve => setTimeout(resolve, 10));
  await service.close(); await store.close();
  const worker = start(directory, {HYDRA_CODEX_BIN: fake, HYDRA_CLAUDE_BIN: fake, HYDRA_OLLAMA_URL: 'http://127.0.0.1:1'}); t.after(() => worker.stop());
  await worker.request('/config');
  const started = Date.now();
  const results = await Promise.all(Array.from({length: 15}, () => [worker.request('/providers'), worker.request(`/sessions/${id}`)]).flat());
  // Discovery itself would take its 8 s timeout.
  assert.ok(Date.now() - started < 4000);
  assert.ok(results.filter((_, index) => index % 2 === 0).every(result => result.checking));
  assert.equal(results[1].turns[0].final, 'Answer');
  let log = ''; for (let tries = 0; tries < 200 && !/codex/.test(log); tries++) {await new Promise(resolve => setTimeout(resolve, 25)); log = await readFile(starts, 'utf8').catch(() => '');}
  assert.equal(log.match(/codex/g)?.length, 1);
});

test('pipe closure drains an accepted whiteboard import before closing durable storage', async t => {
  const directory = await mkdtemp('/tmp/hydra-board-host-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  const first = start(directory); t.after(() => first.stop());
  const board = {version: 1, id: randomUUID(), title: 'Existing board', cards: [], assets: []};
  const snapshot = {version: 1, revision: 1, boards: [board]}, id = randomUUID();
  await first.request('/whiteboards/upload', {id, offset: 0, data: JSON.stringify({type: 'import', input: snapshot})});
  const response = first.request('/whiteboards/call', {id});
  first.child.stdin.end();
  assert.equal(JSON.parse((await response).data).count, 1);
  assert.equal(await first.exited, 0);
  const restarted = start(directory); t.after(() => restarted.stop());
  const rpc = boardRpc(restarted);
  const result = await rpc({type: 'sync'});
  assert.equal(result.reset, true);
  assert.deepEqual(result.changed, boardRecords(board));
  assert.ok((await rpc({type: 'migration', input: null})).digest);
});

test('a store from a newer Hydra is reported on every request instead of exiting', async t => {
  const directory = await mkdtemp('/tmp/hydra-newer-host-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  const first = start(directory); await first.request('/config'); await first.stop();
  const record = directory + '/db/lmdb.migrations.json';
  await writeFile(record, JSON.stringify([...JSON.parse(await readFile(record, 'utf8')), '9999-future']));
  const old = start(directory); t.after(() => old.stop());
  for (let request = 0; request < 2; request++) await assert.rejects(old.request('/sessions'), /conversations were saved by a newer version of Hydra/);
  await old.stop(); assert.equal(await old.exited, 0);
});

test('any other storage failure still ends the worker, so the browser can restart it', async t => {
  const directory = await mkdtemp('/tmp/hydra-broken-host-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  await writeFile(directory + '/db', 'not a folder');
  const broken = start(directory); broken.child.stdin.on('error', () => {});
  assert.notEqual(await broken.exited, 0);
});
