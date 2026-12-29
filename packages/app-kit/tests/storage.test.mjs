import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdtemp, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {hydb, id, text} from '@438d/hydb';
import {data, ddl, defineMigration, openStorage} from '@438d/hydb/node';
import {openMigratedStorage} from '../server/storage.ts';
import {backups, historicalStores} from './historical-store.ts';

const notes = hydb.table('notes', {id: id().primaryKey(), title: text().notNull(), body: text(), tag: text()});
const schema = hydb.schema({notes});
const body = defineMigration({id: '0001-body', steps: [ddl.addColumn('notes', 'body', text())]});
const tagWith = fill => defineMigration({id: '0002-tag', steps: [ddl.addColumn('notes', 'tag', text()), data(fill)]});
const migrations = [body, tagWith(async database => {for await (const row of database.scan('notes')) await database.update('notes', [row.id], {tag: 'filled'});})];
const [base, , latest] = historicalStores(schema, migrations);
const row = {id: 'n1', title: 'Saved'};
const read = async (storage, table = notes) => {
  const database = await hydb.database({schema, storage});
  try {return await database.fetch(hydb.query(table).many());} finally {await database.close();}
};
async function folder(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hydra-storage-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  return directory;
}
const open = (directory, list = migrations, extra = {}) => openMigratedStorage({name: 'notes', schema, directory, migrations: list, ...extra});

test('a migration keeps one backup of the database it replaced', async t => {
  const directory = await folder(t);
  await base.create(directory, 'lmdb', {notes: [row]});
  assert.deepEqual(await read(await open(directory)), [{...row, body: null, tag: 'filled'}]);
  assert.deepEqual(await backups(directory), ['lmdb.backup']);
  // Already current: nothing to back up, and the backup stays.
  assert.equal((await read(await open(directory))).length, 1);
  assert.deepEqual(await backups(directory), ['lmdb.backup']);
  // Restoring the backup gives the old database, which upgrades again.
  const restored = await folder(t);
  await rename(path.join(directory, 'lmdb.backup'), path.join(restored, 'lmdb'));
  assert.deepEqual(await read(await open(restored)), [{...row, body: null, tag: 'filled'}]);
});

test('new and legacy file stores need no backup', async t => {
  const fresh = await folder(t), legacy = await folder(t);
  assert.deepEqual(await read(await open(fresh)), []);
  await base.create(legacy, 'file', {notes: [row]});
  assert.equal((await read(await open(legacy))).length, 1);
  assert.deepEqual([await backups(fresh), await backups(legacy)], [[], []]);
  assert.ok((await readdir(legacy)).includes('hydb.data'));
});

test('a failed migration keeps the original clone until a retry succeeds', async t => {
  const directory = await folder(t);
  await base.create(directory, 'lmdb', {notes: [row]});
  const failing = [body, tagWith(async () => {throw new Error('Injected failure');})];
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(open(directory, failing), /Injected failure/);
  assert.deepEqual(await backups(directory), ['lmdb.backup-pending']);
  assert.deepEqual(await read(await open(directory)), [{...row, body: null, tag: 'filled'}]);
  assert.deepEqual(await backups(directory), ['lmdb.backup']);
  // The clone predates the first attempt, so the oldest schema still opens it.
  const restored = await folder(t);
  await cp(path.join(directory, 'lmdb.backup'), path.join(restored, 'lmdb'), {recursive: true});
  await (await openStorage({directory: restored, schema: hydb.schema({notes: hydb.table('notes', {id: id().primaryKey(), title: text().notNull()})})})).close();
});

test('later upgrades replace the backup; ordinary opens do not touch it', async t => {
  const directory = await folder(t), backup = path.join(directory, 'lmdb.backup');
  await base.create(directory, 'lmdb', {notes: [row]});
  await (await open(directory)).close();
  const {ino} = await stat(backup);
  await (await open(directory)).close();
  assert.equal((await stat(backup)).ino, ino);
  await (await open(directory, [...migrations, defineMigration({id: '0003-data', steps: [data(async () => {})]})])).close();
  assert.notEqual((await stat(backup)).ino, ino, 'a data-only migration is backed up too');
});

test('a store from a newer Hydra is refused, unchanged', async t => {
  const directory = await folder(t);
  await latest.create(directory, 'lmdb', {notes: [{...row, tag: 'new'}]});
  const oldSchema = hydb.schema({notes: hydb.table('notes', {id: id().primaryKey(), title: text().notNull(), body: text()})});
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(openMigratedStorage({name: 'notes', schema: oldSchema, directory, migrations: [body]}), /Your notes were saved by a newer version of Hydra\. Update Hydra/);
  assert.deepEqual(await backups(directory), []);
  assert.deepEqual(await read(await open(directory)), [{...row, body: null, tag: 'new'}]);
  // Recorded migrations also reveal newer data whose schema did not change.
  await writeFile(path.join(directory, 'lmdb.migrations.json'), JSON.stringify([...migrations.map(item => item.id), '0003-data']));
  await assert.rejects(open(directory), /newer version of Hydra/);
});
