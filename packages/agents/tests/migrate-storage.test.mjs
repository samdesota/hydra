import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {storageMutation} from '@438d/hydb';
import {openNodeStorage} from '@438d/hydb/node';
import {openStore, schema, sessions} from '../server/store.mjs';

const tool = new URL('../tools/migrate-storage.mjs', import.meta.url).pathname;
const sha256 = async file => createHash('sha256').update(await readFile(file)).digest('hex');

test('migrate-storage backs up and moves a profile\'s file databases to LMDB before launch', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hydra-migrate-storage-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const profile = path.join(root, 'profile'), db = path.join(profile, 'Default/Agents/db');
  const session = {id: 'session', hostId: 'local', provider: 'codex', model: 'model', folders: ['/project'], title: 'Saved', createdAt: 1, turnCount: 0, cursor: 0, activeTurn: '', resumeId: ''};
  const legacy = await openNodeStorage({schema, directory: db});
  try {await legacy.commit({expectedHead: await legacy.head(), mutations: [storageMutation.insert(sessions, session)]});}
  finally {await legacy.close();}
  const digest = await sha256(path.join(db, 'hydb.data'));

  const backup = path.join(root, 'backup');
  const {stdout} = await promisify(execFile)(process.execPath, [tool, '--profile', profile, '--backup', backup]);
  assert.match(stdout, /agents: done/);
  assert.match(stdout, /whiteboards: no hydb.data, skipped/);
  assert.ok((await readdir(db)).includes('lmdb'));
  assert.equal(await sha256(path.join(db, 'hydb.data')), digest, 'The original stays for rollback');
  assert.equal(await sha256(path.join(backup, 'Default/Agents/db/hydb.data')), digest);
  assert.equal(await readFile(path.join(backup, 'Default/Agents/db/hydb.data.sha256'), 'utf8'), `${digest}  hydb.data\n`);

  const store = await openStore(path.join(profile, 'Default/Agents'));
  try {assert.deepEqual(await store.get(sessions, session.id), session);}
  finally {await store.close();}
  const rerun = await promisify(execFile)(process.execPath, [tool, '--profile', profile, '--backup', path.join(root, 'again')]);
  assert.match(rerun.stdout, /agents: already LMDB, skipped/);
});
