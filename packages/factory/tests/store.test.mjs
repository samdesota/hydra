import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../server/store.mjs';
import {hydb} from '@438d/hydb';
import {z} from 'zod';
import {sessionQuery, sessionUnread, taskQuery, tasks, counters, sessions, implementationRuns, reviews, statuses} from '../src/model.ts';
const fields = {title: 'Test the tab sidebar', description: 'Keep native tabs alive.', criteria: 'Switching preserves history.', verification: 'Run workspace smoke tests.', repository: '/tmp/hydra', status: 'todo', priority: 'high', labels: ['browser']};
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-test-'));
  let store = await openStore(directory);
  t.after(async () => {await store.close(); await rm(directory, {recursive: true});});
  return {get store() {return store;}, async reopen() {await store.close(); store = await openStore(directory);}};
}
test('tasks, numbering, edits and archive state survive reopening the real file database', async t => {
  const f = await fixture(t); const id = crypto.randomUUID();
  await f.store.session.dispatch('createTask', {...fields, id});
  await f.store.session.dispatch('createTask', {...fields, id});
  assert.equal((await f.store.session.fetch(taskQuery)).length, 1);
  await f.store.session.dispatch('updateTask', {...fields, id, revision: 1, title: 'Preserve tab history', labels: ['browser', 'browser']});
  await f.store.session.dispatch('moveTask', {id, revision: 2, status: 'in_review'});
  await f.store.session.dispatch('archiveTask', {id, revision: 3, archived: true});
  await f.reopen();
  let [task] = await f.store.session.fetch(taskQuery);
  assert.equal(task.title, 'Preserve tab history'); assert.equal(task.criteria, fields.criteria);
  assert.equal(task.verification, fields.verification); assert.equal(task.status, 'in_review');
  assert.equal(task.archived, true); assert.deepEqual(task.labels, ['browser']);
  await f.store.session.dispatch('archiveTask', {id, revision: 4, archived: false});
  await f.store.session.dispatch('createTask', {...fields, id: crypto.randomUUID()});
  const tasks = await f.store.session.fetch(taskQuery);
  assert.deepEqual(tasks.map(t => t.number), [2, 1]); assert.equal(tasks[1].archived, false);
});
test('invalid task definitions and stale edits cannot overwrite saved work', async t => {
  const {store} = await fixture(t); const id = crypto.randomUUID();
  await assert.rejects(store.session.dispatch('createTask', {...fields, id, title: '  '}));
  await assert.rejects(store.session.dispatch('createTask', {...fields, id, status: 'not-a-status'}));
  await store.session.dispatch('createTask', {...fields, id});
  await store.session.dispatch('moveTask', {id, revision: 1, status: 'done'});
  await assert.rejects(store.session.dispatch('updateTask', {...fields, id, revision: 1, title: 'Stale overwrite'}), /another window/);
  const [task] = await store.session.fetch(taskQuery);
  assert.equal(task.status, 'done'); assert.equal(task.title, fields.title); assert.equal(task.number, 1);
});
test('a live query receives the committed task update', async t => {
  const {store} = await fixture(t); const id = crypto.randomUUID();
  let resolve; const changed = new Promise(r => resolve = r);
  const unsubscribe = store.session.subscribe(taskQuery, rows => {if (rows.some(row => row.id === id && row.status === 'todo')) resolve(rows);});
  t.after(unsubscribe);
  await store.session.dispatch('createTask', {...fields, id, status: 'todo'});
  const result = await Promise.race([changed, new Promise((_, reject) => {const timeout = setTimeout(() => reject(new Error('No live update')), 3000); timeout.unref();})]);
  assert.equal(result[0].title, fields.title);
});

test('legacy statuses migrate durably, including archived tasks, without repeat revisions', async t => {
  const f = await fixture(t);
  const legacy = ['backlog', 'todo', 'in_progress', 'in_review', 'done'];
  const ids = legacy.map(() => crypto.randomUUID());
  const principal = z.object({scope: z.literal('local')});
  for (const id of ids) await f.store.session.dispatch('createTask', {...fields, id});
  await f.store.database.transact({principalSchema: principal, principal: {scope: 'local'}, defaultPolicy: [hydb.writePolicy(principal).allowAll(tasks), hydb.writePolicy(principal).allowAll(counters), hydb.writePolicy(principal).allowAll(sessions), hydb.writePolicy(principal).allowAll(implementationRuns), hydb.writePolicy(principal).allowAll(reviews)]}, async transaction => {
    for (const [i, id] of ids.entries()) await transaction.update(tasks, [id], {status: legacy[i], archived: i === 2});
  });
  await f.reopen();
  const rows = (await f.store.session.fetch(taskQuery)).reverse();
  assert.deepEqual(rows.map(row => row.status), ['todo', 'todo', 'ready_to_build', 'in_review', 'done']);
  assert.deepEqual(rows.map(row => row.revision), [2, 1, 2, 1, 1]);
  assert.equal(rows[2].archived, true);
  assert.ok(rows.every(row => row.description === fields.description));
  await f.reopen();
  assert.deepEqual((await f.store.session.fetch(taskQuery)).reverse(), rows);
  let revision = rows[0].revision;
  for (const status of statuses) await f.store.session.dispatch('moveTask', {id: ids[0], revision: revision++, status});
  for (const status of ['backlog', 'in_progress']) await assert.rejects(f.store.session.dispatch('moveTask', {id: ids[0], revision, status}));
});


test('unread and read session completions survive reopening the database', async t => {
  const f = await fixture(t), id = crypto.randomUUID();
  await f.store.transact(tx => tx.insert(sessions, {id, taskId: crypto.randomUUID(), kind: 'plan', state: 'stopped', snapshot: {title: 'Unread', description: '', revision: 1}, createdAt: '2026-10-07', updatedAt: '2026-10-07', endedAt: '', exitCode: 0, error: '', completedTurn: 'thread:turn-1'}));
  await f.reopen();
  assert.equal(sessionUnread((await f.store.session.fetch(sessionQuery))[0]), true);
  await f.store.session.dispatch('markSessionRead', {id, turnId: 'thread:turn-1'});
  await f.reopen();
  assert.equal(sessionUnread((await f.store.session.fetch(sessionQuery))[0]), false);
});
