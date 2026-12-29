// Factory data saved at every released migration, upgraded straight to current.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {hydb} from '@438d/hydb';
import {backups, historicalStores} from '../../app-kit/tests/historical-store.ts';
import {migrations} from '../server/migrations.mjs';
import {openStore} from '../server/store.mjs';
import {counters, implementationRuns, reviews, schema, sessions, tasks} from '../src/model.ts';

// Append a line for each new migration. Never change one: it is what users have.
const released = [
  [null, '67b23a744ff2eb5c6c22b91d06ad6ce8fb7149286c512e7fea87d0e7c48bfdcb'],
  ['0001-sessions', 'aa2595dbf11cca50c85f216f4d7635b2ae2d2ba92b1b4478b2bd7243dab65e0e'],
  ['0002-agent-activity', '467659c19231212f159e59c9114844d3d775c55f91a6b13cfebd5606de19f9ed'],
  ['0003-implementation-reviews', '97283db5fd49e412078e55bcfaa046ce156a5012b8a99a4037fd8767e237751c'],
  ['0004-session-unread', '8076f70013e25280b028ed3005abcaa9ab0a5f4d706faf3906e96cffcfda02f5'],
];
const stores = historicalStores(schema, migrations), at = '2026-10-06T00:00:00.000Z';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rows = {
  tasks: [{id: uuid(1), number: 1, title: 'Saved', description: 'D', criteria: 'C', verification: 'V', repository: '/repo', status: 'planning', priority: 'high', labels: ['ui'], archived: false, revision: 3, createdAt: at, updatedAt: at}],
  counters: [{id: 'task', value: 1}],
  sessions: [{id: uuid(2), taskId: uuid(1), kind: 'plan', state: 'stopped', snapshot: {title: 'Saved', description: 'D', revision: 1, worktree: '/tree'}, createdAt: at, updatedAt: at, endedAt: at, exitCode: 0, error: '', activity: 'idle', completedTurn: 'turn-1', readTurn: 'turn-1'}],
  implementationRuns: [{id: uuid(3), taskId: uuid(1), sessionId: uuid(2), state: 'complete', baseline: 'abc', context: {title: 'Saved', worktree: '/tree'}, evidence: {summary: 'Done', checks: []}, error: '', createdAt: at, updatedAt: at}],
  reviews: [{id: uuid(4), taskId: uuid(1), sessionId: uuid(2), state: 'ready', sourceTree: 'def', content: {summary: 'Overview'}, threadId: 'thread', stale: false, error: '', createdAt: at, updatedAt: at}],
};

test('released migrations are unchanged', () => {
  assert.deepEqual(stores.map(store => [store.id, store.fingerprint]), released);
  assert.deepEqual(Object.keys(rows).sort(), [...stores.at(-1).tables].sort(), 'Every table has fixture rows');
});
for (const old of stores) for (const engine of ['file', 'lmdb']) test(`upgrades ${engine} data from ${old.id ?? 'the first release'}`, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-history-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const saved = await old.create(directory, engine, rows);
  for (let open = 0; open < 2; open++) {
    const store = await openStore(directory);
    try {
      for (const [name, table] of Object.entries({tasks, counters, sessions, implementationRuns, reviews}))
        assert.deepEqual(await store.database.fetch(hydb.query(table).many()), (saved[name] ?? []).map(row => name === 'sessions' ? {activity: null, completedTurn: null, readTurn: null, ...row} : row), name);
    } finally {await store.close();}
  }
  assert.deepEqual(await backups(directory), engine === 'lmdb' ? ['lmdb.backup'] : []);
});
