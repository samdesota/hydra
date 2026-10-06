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

test('removing a workspace atomically moves tabs, including a concurrent window write', async () => {
  const {storage} = persistence();
  const left = await openRepository(storage), right = await openRepository(storage);
  const source = workspace('Source'), target = workspace('Target');
  await left.client.dispatch('putWorkspace', source);
  await left.client.dispatch('putWorkspace', target);
  const original = {id: crypto.randomUUID(), workspaceId: source.id, url: 'https://example.com', title: 'Keep me', position: '1'};
  const concurrent = {...original, id: crypto.randomUUID(), title: 'Other window', position: '2'};
  await left.client.dispatch('putTabs', [original]);
  await right.client.dispatch('putTabs', [concurrent]);
  // Left has not refreshed its view; removal must enumerate inside the disk lock.
  await left.client.dispatch('removeWorkspace', {id: source.id, targetId: target.id});
  await assert.rejects(right.client.dispatch('renameWorkspace', {id: source.id, name: 'Stale rename'}), /no longer exists/);
  assert.equal(left.snapshot().workspaces.length, 1);
  assert.equal(left.snapshot().workspaces[0].id, target.id);
  assert.deepEqual(left.snapshot().tabs.map(row => row.id).sort(), [original.id, concurrent.id].sort());
  assert.ok(left.snapshot().tabs.every(row => row.workspaceId === target.id && row.url === original.url));
  await right.refresh();
  assert.deepEqual(left.snapshot(), right.snapshot());
  const reopened = await openRepository(storage);
  assert.deepEqual(reopened.snapshot(), left.snapshot());
  await left.close(); await right.close(); await reopened.close();
});

test('workspace removal rejects invalid destinations and protects the final workspace', async () => {
  const {storage} = persistence();
  const repository = await openRepository(storage);
  const source = workspace('Only workspace');
  await repository.client.dispatch('putWorkspace', source);
  const before = repository.snapshot();
  await assert.rejects(repository.client.dispatch('removeWorkspace', {id: source.id, targetId: source.id}), /at least one/);
  await assert.rejects(repository.client.dispatch('removeWorkspace', {id: source.id, targetId: crypto.randomUUID()}), /Destination/);
  assert.deepEqual(repository.snapshot(), before);
  await repository.close();
});

test('a failed workspace removal leaves both the workspace and its tabs unchanged', async () => {
  const disk = persistence();
  const repository = await openRepository(disk.storage);
  const source = workspace('Source'), target = workspace('Target');
  await repository.client.dispatch('putWorkspace', source);
  await repository.client.dispatch('putWorkspace', target);
  await repository.client.dispatch('putTabs', [{id: crypto.randomUUID(), workspaceId: source.id, url: 'about:blank', title: 'Keep me', position: '1'}]);
  const before = repository.snapshot();
  disk.fail();
  await assert.rejects(repository.client.dispatch('removeWorkspace', {id: source.id, targetId: target.id}), /Disk full/);
  assert.deepEqual(repository.snapshot(), before);
  assert.deepEqual(await disk.storage.read(), before);
  await repository.close();
});
