// Saved shell data from every released snapshot version, upgraded straight to
// the current one. Never edit an old fixture: it stands for data on a user's disk.
import assert from 'node:assert/strict';
import test from 'node:test';
import {z} from 'zod';
import fixtures from './fixtures/snapshots.json';
import {SNAPSHOT_VERSION, UnreadableSnapshotError, currentSnapshotSchema, migrateSnapshot, snapshotBackupKey, type Snapshot} from '../ui/model';
import {openBrowserPersistence, openRepository, type Persistence} from '../ui/repository';

type Saved = Record<string, any> & {version: number};
const saved = fixtures as unknown as Record<string, Saved>;
const names = Object.keys(saved), latest = saved[`v${SNAPSHOT_VERSION}`];
const LEGACY_HUE = 145;

/** What the fixture's data must look like today; tables it predates are empty. */
function expected(name: string): Snapshot {
  const {version} = saved[name], since = (added: number, table: string) => version >= added ? latest[table] : [];
  return {...latest, version: SNAPSHOT_VERSION, revision: saved[name].revision,
    workspaces: version < 3 ? latest.workspaces.map((row: object) => ({...row, emoji: '', hue: LEGACY_HUE})) : latest.workspaces,
    tabs: saved[name].tabs,
    preferences: version === 1 ? [] : saved[name].preferences,
    folders: since(4, 'folders'), folderTabs: since(4, 'folderTabs'), favorites: since(6, 'favorites'), floatingWindows: since(8, 'floatingWindows'),
    bookmarks: since(9, 'bookmarks'),
    // Early version 9 had no folders, so its bookmarks are at the top level.
    ...(name === 'v9-before-bookmark-folders' ? {bookmarkFolders: [], bookmarks: latest.bookmarks.map((row: object) => ({...row, folderId: null}))} : {bookmarkFolders: since(9, 'bookmarkFolders')}),
  } as Snapshot;
}

/** The parts of IndexedDB the shell uses; an aborted transaction keeps nothing. */
function fakeIndexedDB(state: Map<string, unknown>) {
  const later = (run: () => void) => setTimeout(run);
  const db = {close() {}, transaction() {
    const pending = new Map<string, unknown>(), tx: any = {error: null, aborted: false, abort() {tx.aborted = true; later(() => tx.onabort?.());}, objectStore: () => ({
      get(key: string) {
        const request: any = {result: structuredClone(state.get(key))};
        later(() => {request.onsuccess?.(); if (!tx.aborted && tx.oncomplete) {for (const [name, value] of pending) state.set(name, value); tx.oncomplete();}});
        return request;
      },
      put(value: unknown, key: string) {pending.set(key, structuredClone(value));},
    })};
    return tx;
  }};
  return {open() {const request: any = {result: db}; later(() => request.onsuccess()); return request;}};
}
async function withBrowser(state: Map<string, unknown>, run: (persistence: Persistence) => Promise<void>) {
  const globals = {indexedDB: fakeIndexedDB(state), localStorage: {getItem: () => String(LEGACY_HUE)},
    navigator: {locks: {request: (_: string, operation: () => unknown) => operation()}}};
  const before = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, {configurable: true, value});
  try {await run(await openBrowserPersistence());}
  finally {for (const [name, value] of before) value ? Object.defineProperty(globalThis, name, value) : delete (globalThis as any)[name];}
}

test('every snapshot version has a fixture', () => {
  assert.deepEqual([...new Set(names.map(name => saved[name].version))], Array.from({length: SNAPSHOT_VERSION}, (_, index) => index + 1));
});

test('each version upgrades straight to the current one', () => {
  for (const name of names) {
    const input = structuredClone(saved[name]);
    assert.deepEqual(migrateSnapshot(input, LEGACY_HUE), expected(name), name);
    assert.deepEqual(input, saved[name], `${name} is not modified`);
  }
});

test('the first write after an upgrade keeps the original data beside it', async () => {
  for (const name of names) {
    const state = new Map<string, unknown>([['profile', structuredClone(saved[name])]]);
    await withBrowser(state, async persistence => {
      const repository = await openRepository(persistence);
      assert.deepEqual([...state], [['profile', saved[name]]], `${name}: opening writes nothing`);
      const id = latest.workspaces[0].id;
      for (const title of ['First', 'Second']) await repository.client.dispatch('putWorkspace', {...expected(name).workspaces[0], id, name: title});
      await repository.close();
    });
    assert.equal((state.get('profile') as Snapshot).version, SNAPSHOT_VERSION);
    const backup = name === `v${SNAPSHOT_VERSION}` ? [] : [`profile-backup-v${saved[name].version}`];
    assert.deepEqual([...state.keys()].filter(key => key !== 'profile'), backup, name);
    for (const key of backup) assert.deepEqual(state.get(key), saved[name], `${name}: later writes keep the original`);
  }
});

test('newer and unrecognized data is refused and never overwritten', async () => {
  for (const [value, message] of [[{...latest, version: SNAPSHOT_VERSION + 1, future: ['kept']}, /newer version of Hydra.*Nothing was changed/],
    [{...latest, version: 'x'}, /does not recognize/], [{...latest, version: 0}, /does not recognize/], [null, /does not recognize/]] as const) {
    assert.throws(() => migrateSnapshot(value), (error: Error) => error instanceof UnreadableSnapshotError && message.test(error.message));
    assert.throws(() => snapshotBackupKey(value), UnreadableSnapshotError);
    const state = new Map<string, unknown>([['profile', value]]);
    await withBrowser(state, async persistence => {
      await assert.rejects(openRepository(persistence), message);
      // A window opened before the newer version ran still holds older data.
      await assert.rejects(persistence.write(expected(`v${SNAPSHOT_VERSION}`)), message);
    });
    assert.deepEqual([...state], [['profile', value]]);
  }
});

// An older Hydra drops fields it does not know. If this fails, do not just update
// the list: raise SNAPSHOT_VERSION, add a migration and add a fixture.
test('the saved shape only changes with a new version', () => {
  const {properties} = z.toJSONSchema(currentSnapshotSchema, {io: 'input'}) as any;
  const shape = Object.fromEntries(Object.entries<any>(properties).filter(([, value]) => value.type === 'array')
    .map(([table, value]) => [table, Object.keys(value.items.properties).join(' ')]));
  assert.deepEqual({version: SNAPSHOT_VERSION, ...shape}, {
    version: 9,
    workspaces: 'id name position emoji hue',
    tabs: 'id workspaceId url title customName position parentTabId pane panePosition temporary windowId',
    preferences: 'id sidebarWidth readerContrast readerFont readerFontSize',
    folders: 'id workspaceId name position collapsed',
    folderTabs: 'id folderId',
    favorites: 'id workspaceId kind position',
    floatingWindows: 'id workspaceId url title pinnedTabId x y width height minimized z',
    bookmarks: 'url title createdAt folderId position',
    bookmarkFolders: 'id name position',
  });
});
