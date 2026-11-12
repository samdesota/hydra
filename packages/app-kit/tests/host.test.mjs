import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {hydb, id, text} from '@438d/hydb';
import {openNodeStorage} from '@438d/hydb/node';
import {hyapp} from '@438d/hyapp';
import {openApp} from '../server/host.ts';
import {connectApp} from '../src/client.ts';
import {appPrincipal} from '../server/definition.ts';
import definition from '../starter/server.ts';
import {commands, reads, notes, noteQuery, saveInput, functions} from '../starter/model.ts';
import {implementFunctions} from '../server/definition.ts';
import {z} from 'zod';

const manifest = {format: 1, id: 'notebook', name: 'Notebook', version: '1', frontend: 'main.tsx', server: 'server.ts'};
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hydra-app-test-'));
  const publicDirectory = path.join(directory, 'public'); await mkdir(publicDirectory);
  await writeFile(path.join(publicDirectory, 'index.html'), '<h1>App</h1>');
  const hosts = [];
  t.after(async () => {await Promise.all(hosts.map(host => host.close())); await rm(directory, {recursive: true, force: true});});
  return {directory, publicDirectory, async open(extra = {}) {
    const installationId = extra.installationId || 'default';
    const host = await openApp({manifest, definition, directory, installationId, ...extra});
    hosts.push(host);
    return {host, ...(await connectApp({commands, reads, functions, connection: {manifest, installationId, subscribe: (name, receive) => host.subscribe(name, receive), call: (operation, input) => host.call(operation, input)}}))};
  }};
}
test('gateway CRUD, subscriptions, assets and installation isolation survive restart', async t => {
  const f = await fixture(t), a = await f.open(), b = await f.open({installationId: 'second'});
  const row = {id: randomUUID(), title: 'First note', body: 'Persist me'};
  let unsubscribe;
  const changed = new Promise((resolve, reject) => {
    unsubscribe = a.client.subscribe(noteQuery, rows => {if (rows.some(item => item.body === 'Updated')) resolve();}, reject);
  });
  t.after(() => unsubscribe());
  await a.client.dispatch('saveNote', row);
  assert.deepEqual(await a.client.fetch(noteQuery), [row]);
  assert.deepEqual(await b.client.fetch(noteQuery), []);
  await a.client.dispatch('saveNote', {...row, body: 'Updated'});
  await changed; unsubscribe();
  const asset = await a.assets.upload(new Blob(['reference bytes']), '../../reference.txt');
  assert.equal(await (await a.assets.read(asset.id)).text(), 'reference bytes');
  assert.deepEqual(await b.assets.list(), []);
  await assert.rejects(b.assets.read(asset.id), /not found/);
  await a.host.close();
  const reopened = await f.open();
  assert.equal((await reopened.client.fetch(noteQuery))[0].body, 'Updated');
  assert.deepEqual(await reopened.assets.list(), [asset]);
  assert.equal(await (await reopened.assets.read(asset.id)).text(), 'reference bytes');
  await reopened.assets.remove(asset.id); await reopened.client.dispatch('deleteNote', {id: row.id});
  assert.deepEqual(await reopened.assets.list(), []); assert.deepEqual(await reopened.client.fetch(noteQuery), []);
});
test('runtime refuses unknown reads, operations, invalid files and duplicate hosts', async t => {
  const f = await fixture(t), a = await f.open();
  await assert.rejects(a.host.call('fetch', {name: 'unregistered'}), /Unknown app read/);
  await assert.rejects(a.host.call('install', {directory: '/tmp/evil'}), /Unknown app operation/);
  await assert.rejects(a.host.call('assets.read', {id: '../private'}), /Invalid asset ID/);
  await assert.rejects(a.host.call('dispatch', {command: 'saveNote', input: {id: randomUUID(), title: '', body: ''}}));
  await assert.rejects(f.open(), /already open/);
});
test('file quotas serialize concurrent uploads and integrity failures are detected', async t => {
  const f = await fixture(t);
  const a = await f.open({definition: {...definition, assets: {...definition.assets, maxFileBytes: 5, maxTotalBytes: 7}}});
  await assert.rejects(a.assets.upload(new Blob(['123456']), 'large.txt'), /file limit/);
  const results = await Promise.allSettled([a.assets.upload(new Blob(['1234']), 'a.txt'), a.assets.upload(new Blob(['5678']), 'b.txt')]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(results.find(result => result.status === 'rejected').reason.message, /quota/);
  const [asset] = await a.assets.list();
  await writeFile(path.join(f.directory, 'default/assets', asset.id, 'bytes'), 'oops');
  await assert.rejects(a.assets.read(asset.id), /failed/);
  await a.assets.remove(asset.id);
  assert.equal((await a.assets.upload(new Blob(['12345']), 'next.txt')).byteSize, 5);
});
test('asset authorization and HyDB write policies run on the server', async t => {
  const f = await fixture(t);
  const a = await f.open();
  await a.client.dispatch('saveNote', {id: randomUUID(), title: 'Private note', body: 'Must be filtered'});
  const asset = await a.assets.upload(new Blob(['data']), 'private.txt');
  await a.host.close();
  const seen = [];
  const factory = hyapp.commandFactory({principal: appPrincipal, defaultPolicy: [hydb.writePolicy(appPrincipal).denyAll(notes)]});
  const restricted = await f.open({definition: {...definition, readPolicies: [hydb.readPolicy(appPrincipal).denyAll(notes)], commands: hyapp.commandRegistry({
    saveNote: factory.define({input: saveInput, async server({transaction}, row) {await transaction.insert(notes, row);}}),
  }), assets: {authorize(principal, action) {seen.push(principal); return action === 'list';}}}});
  assert.deepEqual(await restricted.assets.list(), []);
  await assert.rejects(restricted.assets.read(asset.id), /denied/);
  await assert.rejects(restricted.assets.remove(asset.id), /denied/);
  await assert.rejects(restricted.assets.upload(new Blob(['x']), 'x'), /denied/);
  await assert.rejects(restricted.client.dispatch('saveNote', {id: randomUUID(), title: 'No', body: ''}));
  assert.deepEqual(await restricted.client.fetch(noteQuery), []);
  assert.ok(seen.every(value => value.userId === 'local' && value.appId === 'notebook' && value.installationId === 'default'));
});
test('ordered migration upgrades a title-only database and reopens without data loss', async t => {
  const f = await fixture(t);
  const oldNotes = hydb.table('notes', {id: id().primaryKey(), title: text().notNull()});
  const oldSchema = hydb.schema({notes: oldNotes});
  const database = await hydb.database({schema: oldSchema, storage: await openNodeStorage({schema: oldSchema, directory: path.join(f.directory, 'default/db')})});
  const row = {id: randomUUID(), title: 'Existing note'};
  await database.transact({principalSchema: appPrincipal, principal: {appId: 'notebook', installationId: 'default', userId: 'local'},
    defaultPolicy: [hydb.writePolicy(appPrincipal).allowAll(oldNotes)]}, tx => tx.insert(oldNotes, row));
  await database.close();
  const upgraded = await f.open();
  assert.deepEqual(await upgraded.client.fetch(noteQuery), [{...row, body: ''}]);
  await upgraded.client.dispatch('saveNote', {...row, body: 'Added after upgrade'}); await upgraded.host.close();
  assert.deepEqual(await (await f.open()).client.fetch(noteQuery), [{...row, body: 'Added after upgrade'}]);
});
test('invalid migration refuses startup, releases its lock and preserves original data', async t => {
  const f = await fixture(t), a = await f.open();
  const row = {id: randomUUID(), title: 'Safe', body: 'Original'};
  await a.client.dispatch('saveNote', row); await a.host.close();
  const incompatible = hydb.schema({unrelated: hydb.table('unrelated', {id: id().primaryKey()})});
  await assert.rejects(f.open({definition: {...definition, schema: incompatible, migrations: []}}));
  assert.deepEqual(await (await f.open()).client.fetch(noteQuery), [row]);
});
test('server functions validate input and output and use the policy-checked gateway outside transactions', async t => {
  const f = await fixture(t), a = await f.open();
  assert.deepEqual(await a.call('noteStats', {}), {notes: 0, words: 0});
  await a.client.dispatch('saveNote', {id: randomUUID(), title: 'Two words', body: 'and three more'});
  assert.deepEqual(await a.call('noteStats', {}), {notes: 1, words: 5});
  await assert.rejects(a.call('noteStats', {extra: true}), /Invalid input for noteStats/);
  await assert.rejects(a.host.call('call', {name: 'missing', input: {}}), /Unknown app function/);
  await assert.rejects(a.host.call('call', {name: 'toString', input: {}}), /Unknown app function/);
  await a.host.close();
  const contracts = {
    store: {input: z.object({text: z.string()}), output: z.object({id: z.uuid(), saved: z.number()})},
    broken: {input: z.object({}), output: z.object({ok: z.literal(true)})},
  };
  const custom = await f.open({definition: {...definition, functions: implementFunctions(contracts, {
    // Functions can await network or other slow work, then write through the gateway.
    async store({gateway, assets, principal}, {text}) {
      assert.equal(principal.userId, 'local');
      await new Promise(resolve => setTimeout(resolve, 5));
      const asset = await assets.upload(new TextEncoder().encode(text), 'fetched.txt', 'text/plain');
      await gateway.dispatch('saveNote', {id: asset.id, title: text, body: ''});
      return {id: asset.id, saved: (await gateway.fetch(noteQuery)).length};
    },
    broken() {return {ok: false};},
  })}});
  const stored = await custom.host.call('call', {name: 'store', input: {text: 'From the backend'}});
  assert.equal(stored.saved, 2);
  assert.equal(await (await custom.assets.read(stored.id)).text(), 'From the backend');
  await assert.rejects(custom.host.call('call', {name: 'broken', input: {}}));
  await assert.rejects(custom.host.call('call', {name: 'noteStats', input: {}}), /Unknown app function/);
});
