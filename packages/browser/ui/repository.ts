import {folders, folderTabs, foldersQuery, folderTabsQuery} from './folder-model';
import {favorites, favoriteRow, favoritesQuery} from './favorite-model';
import {floatingWindows, floatingWindowsQuery, floatingSnapshotRow} from './floating-model';
import {bookmarks, bookmarkFolders, bookmarkFolderRow, bookmarkFoldersQuery, bookmarkSnapshotRow, bookmarksQuery} from './bookmark-model';
import {readLegacyHue} from './workspace-appearance';
import {hydb, memoryStorage, storageMutation, type Query} from '@438d/hydb';
import {hyapp, type GatewayClientTransport} from '@438d/hyapp';
import {clientCommands, principal, readPolicies, schema, createServerCommands, migrateSnapshot, snapshotBackupKey,
  tabs, tabsQuery, workspaces, workspaceQuery, preferences, preferencesQuery, preferenceSnapshotRow, preferenceDatabaseRow, SNAPSHOT_VERSION, type Snapshot} from './model';

export interface Persistence {
  read(): Promise<Snapshot | undefined>;
  write(snapshot: Snapshot): Promise<void>;
  lock<T>(operation: () => Promise<T>): Promise<T>;
}
export async function openBrowserPersistence(): Promise<Persistence> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('hydra-workspaces', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close other Hydra windows to upgrade workspace storage'));
  });
  db.onversionchange = () => db.close();
  return {
    read: () => new Promise((resolve, reject) => {
      const request = db.transaction('state').objectStore('state').get('profile');
      request.onsuccess = () => {
        try { resolve(request.result === undefined ? undefined : migrateSnapshot(request.result, readLegacyHue())); }
        catch (error) { reject(error); }
      };
      request.onerror = () => reject(request.error);
    }),
    write: snapshot => new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readwrite', {durability: 'strict'}), state = tx.objectStore('state');
      let refused: unknown;
      // The first write after an upgrade keeps the original beside it, atomically.
      const saved = state.get('profile');
      saved.onsuccess = () => {
        try {
          const backup = snapshotBackupKey(saved.result);
          if (backup) state.put(saved.result, backup);
          state.put(snapshot, 'profile');
        } catch (error) { refused = error; tx.abort(); }
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(refused || tx.error || new Error('Workspace write aborted'));
      tx.onerror = () => reject(tx.error);
    }),
    lock: operation => navigator.locks.request('hydra-workspace-writer', operation),
  };
}

async function materialize(snapshot: Snapshot) {
  const storage = await memoryStorage({schema});
  const mutations = [
    ...snapshot.workspaces.map(row => storageMutation.insert(workspaces, row)),
    ...snapshot.tabs.map(row => storageMutation.insert(tabs, {...row, customName: row.customName ?? null, parentTabId: row.parentTabId ?? null, temporary: row.temporary ?? null, windowId: row.windowId ?? null, pane: row.pane ?? null, panePosition: row.panePosition ?? null})),
    ...snapshot.folders.map(row => storageMutation.insert(folders, row)),
    ...snapshot.folderTabs.map(row => storageMutation.insert(folderTabs, row)),
    ...snapshot.preferences.map(row => storageMutation.insert(preferences, preferenceDatabaseRow(row))),
    ...snapshot.favorites.map(row => storageMutation.insert(favorites, row)),
    ...snapshot.floatingWindows.map(row => storageMutation.insert(floatingWindows, row)),
    ...snapshot.bookmarks.map(row => storageMutation.insert(bookmarks, row)),
    ...snapshot.bookmarkFolders.map(row => storageMutation.insert(bookmarkFolders, row)),
  ];
  if (mutations.length) await storage.commit({expectedVersion: 0, mutations});
  const database = await hydb.database({schema, storage});
  const gateway = hyapp.gateway({database, principal, registry: createServerCommands(snapshot), readPolicies});
  return {database, session: gateway.forPrincipal({scope: 'profile'})};
}

// HyDB's published persistent engines require Node. The WebUI instead stores
// versioned, atomic profile snapshots in IndexedDB and uses HyDB for queries and
// policy-checked commands. Web Locks serialize writers across browser windows.
// Publish only after durable commit; a failed command/write leaves the old view.
export async function openRepository(persistence: Persistence, notify = () => {}) {
  let current: Snapshot = await persistence.read() || {version: SNAPSHOT_VERSION, revision: 0, workspaces: [], tabs: [], preferences: [], folders: [], folderTabs: [], favorites: [], floatingWindows: [], bookmarks: [], bookmarkFolders: []};
  let view = await materialize(current);
  const listeners = new Set<() => void>();
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  };
  async function publish(snapshot: Snapshot, next: Awaited<ReturnType<typeof materialize>>) {
    const old = view;
    view = next;
    current = snapshot;
    for (const listener of listeners) listener();
    await old.database.close();
  }
  const transport: GatewayClientTransport = {
    fetch: query => view.session.fetch(query),
    subscribe(query, listener, onError) {
      let alive = true;
      let generation = 0;
      const update = () => {
        const token = ++generation;
        view.session.fetch(query).then(value => {
          if (alive && token === generation) listener(value);
        }).catch(error => { if (alive) onError?.(error); });
      };
      listeners.add(update);
      update();
      return () => { alive = false; listeners.delete(update); };
    },
    dispatch: request => serial(() => persistence.lock(async () => {
      const previous = await persistence.read() || current;
      const next = await materialize(previous);
      try {
        // HyApp checks command contracts and the local profile policy.
        const result = await next.session.dispatch(request.command as keyof ReturnType<typeof createServerCommands>, request.input as never);
        const snapshot: Snapshot = {version: SNAPSHOT_VERSION, revision: previous.revision + 1,
          workspaces: await next.database.fetch(workspaceQuery), tabs: (await next.database.fetch(tabsQuery)).map(({pane, panePosition, customName, ...row}) => ({...row, ...(customName == null ? {} : {customName}), ...(pane == null ? {} : {pane}), ...(panePosition == null ? {} : {panePosition})})),
          folders: await next.database.fetch(foldersQuery), folderTabs: await next.database.fetch(folderTabsQuery),
          preferences: (await next.database.fetch(preferencesQuery)).map(row => preferenceSnapshotRow(row)), favorites: (await next.database.fetch(favoritesQuery)).map(row => favoriteRow.parse(row)),
          floatingWindows: (await next.database.fetch(floatingWindowsQuery)).map(row => floatingSnapshotRow(row)),
          bookmarks: (await next.database.fetch(bookmarksQuery)).map(row => bookmarkSnapshotRow(row)),
          bookmarkFolders: (await next.database.fetch(bookmarkFoldersQuery)).map(row => bookmarkFolderRow.parse(row))};
        await persistence.write(snapshot);
        await publish(snapshot, next);
        notify();
        return {result, watermark: snapshot.revision};
      } catch (error) {
        await next.database.close();
        throw error;
      }
    })),
  };
  return {
    client: hyapp.gatewayClient({registry: clientCommands, transport}),
    snapshot: () => structuredClone(current),
    refresh: () => serial(async () => {
      const snapshot = await persistence.read();
      if (snapshot && snapshot.revision > current.revision) await publish(snapshot, await materialize(snapshot));
    }),
    close: async () => { await tail; listeners.clear(); await view.database.close(); },
  };
}
