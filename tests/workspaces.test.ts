import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openRepository, type Persistence} from '../ui/repository';
import type {Snapshot} from '../ui/model';

function persistence() {
  let snapshot: Snapshot | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  let fail = false;
  const storage: Persistence = {
    read: async () => snapshot && structuredClone(snapshot),
    write: async next => { if (fail) throw new Error('Disk full'); snapshot = structuredClone(next); },
    lock: operation => { const next = tail.then(operation); tail = next.catch(() => {}); return next; },
  };
  return {storage, fail: () => { fail = true; }};
}
const workspace = (name: string) => ({id: crypto.randomUUID(), name, position: '0000000000001024'});

test('workspace and duplicate-URL tab identities survive reopen', async () => {
  const {storage} = persistence();
  const repository = await openRepository(storage);
  const work = workspace('Work');
  await repository.client.dispatch('putWorkspace', work);
  const rows = [1, 2].map(position => ({id: crypto.randomUUID(), workspaceId: work.id,
    url: 'https://example.com', title: 'Same title', position: String(position)}));
  await repository.client.dispatch('putTabs', rows);
  await repository.client.dispatch('putWorkspace', {...work, name: 'Renamed'});
  await repository.client.dispatch('putTabs', rows.map(row => ({...row, title: 'Updated'})));
  rows.forEach(row => row.title = 'Updated');
  await repository.close();
  const reopened = await openRepository(storage);
  assert.deepEqual(reopened.snapshot().tabs, rows);
  assert.equal(reopened.snapshot().workspaces[0].name, 'Renamed');
  await reopened.close();
});

test('concurrent windows merge writes under the profile lock', async () => {
  const {storage} = persistence();
  const left = await openRepository(storage);
  const right = await openRepository(storage);
  await Promise.all([left.client.dispatch('putWorkspace', workspace('Left')),
    right.client.dispatch('putWorkspace', workspace('Right'))]);
  await left.refresh();
  await right.refresh();
  assert.equal(left.snapshot().workspaces.length, 2);
  assert.deepEqual(left.snapshot(), right.snapshot());
  await left.close(); await right.close();
});

test('failed persistence does not publish an uncommitted view', async () => {
  const disk = persistence();
  const repository = await openRepository(disk.storage);
  await repository.client.dispatch('putWorkspace', workspace('Saved'));
  const before = repository.snapshot();
  disk.fail();
  await assert.rejects(repository.client.dispatch('putWorkspace', workspace('Lost')), /Disk full/);
  assert.deepEqual(repository.snapshot(), before);
  await repository.close();
});

test('invalid workspace references fail without changing persisted state', async () => {
  const {storage} = persistence();
  const repository = await openRepository(storage);
  await assert.rejects(repository.client.dispatch('putTabs', [{id: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(), url: 'about:blank', title: 'Invalid', position: '1'}]));
  assert.equal(repository.snapshot().tabs.length, 0);
  assert.equal(await storage.read(), undefined);
  await repository.close();
});
