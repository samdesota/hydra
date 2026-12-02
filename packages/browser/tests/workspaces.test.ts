import {addressResults} from '../ui/address-results';
import {navigationUrl} from '../ui/navigation';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openRepository, type Persistence} from '../ui/repository';
import {migrateSnapshot, snapshotSchema, type Snapshot} from '../ui/model';
import {createController, type BrowserApi, type NativeTab} from '../ui/controller';
import {createTabFaviconCache} from '../ui/tab-favicon-state';
import {storedFaviconUrl, tabFaviconUrl, tabIconSpec} from '../ui/tab-icon-spec';

test('one resolver picks the icon for every kind of tab', () => {
  assert.deepEqual(tabIconSpec('hydra-app://notes'), {type: 'glyph', name: 'layers'});
  assert.deepEqual(tabIconSpec('hydra-app://notes', {appIcon: id => id === 'notes' ? {type: 'emoji', value: '🌱'} : undefined}), {type: 'emoji', value: '🌱'});
  const image = {type: 'image' as const, src: 'data:image/png;base64,aA=='};
  assert.deepEqual(tabIconSpec('hydra-app://notes', {appIcon: () => image}), image);
  const board = 'hydra-whiteboard://00000000-0000-4000-8000-000000000001', book = 'a'.repeat(64);
  assert.deepEqual(tabIconSpec('https://example.com/'), {type: 'web', url: 'https://example.com/'});
  assert.deepEqual(tabIconSpec(board), {type: 'glyph', name: 'grid'});
  assert.deepEqual(tabIconSpec(board, {boardEmoji: () => '🍕'}), {type: 'emoji', value: '🍕'});
  assert.deepEqual(tabIconSpec('chrome://hydra-agent/00000000-0000-4000-8000-000000000002'), {type: 'glyph', name: 'layers'});
  assert.deepEqual(tabIconSpec('hydra-agent://00000000-0000-4000-8000-000000000002'), {type: 'glyph', name: 'layers'});
  assert.deepEqual(tabIconSpec('hydra-books://library'), {type: 'emoji', value: '📚'});
  assert.deepEqual(tabIconSpec('hydra-books://library/highlights'), {type: 'glyph', name: 'highlight'});
  assert.deepEqual(tabIconSpec(`hydra-books://${book}`), {type: 'book', id: book});
});

test('history and bookmark rows use the profile favicon store, never a remote fallback', () => {
  const src = new URL(storedFaviconUrl('https://example.com/a?b=1')!);
  assert.equal(src.protocol + src.host, 'chrome:favicon2');
  assert.equal(src.searchParams.get('pageUrl'), 'https://example.com/a?b=1');
  assert.equal(src.searchParams.get('allowGoogleServerFallback'), '0');
  assert.equal(src.searchParams.get('forceEmptyDefaultFavicon'), '1');
  assert.equal(storedFaviconUrl('hydra-books://library'), undefined);
});

test('unloaded saved tabs fall back to the stored favicon after a restart', () => {
  assert.equal(tabFaviconUrl('https://example.com/', {faviconUrl: 'data:live'}), 'data:live');
  assert.equal(tabFaviconUrl('https://example.com/'), storedFaviconUrl('https://example.com/'));
  // A live page without an icon must not borrow another site's stored icon
  // for the same address; it shows the globe until its own icon arrives.
  assert.equal(tabFaviconUrl('http://127.0.0.1:4310/', {faviconUrl: ''}), undefined);
  assert.equal(tabFaviconUrl('chrome://newtab/'), undefined);
  assert.equal(tabFaviconUrl('hydra-books://library'), undefined);
});

test('same-site navigation retains the last real favicon until its replacement arrives', () => {
  const cache = createTabFaviconCache();
  const tab: NativeTab = {id: 'saved-tab', nativeId: '1:2', local: true, active: true,
    url: 'https://example.com/first', title: 'Page', faviconValid: true, faviconUrl: 'blue'};
  const update = (changes: Partial<NativeTab>) => cache.update([{...tab, ...changes}], [])[0].faviconUrl;
  assert.equal(update({}), 'blue');
  assert.equal(update({url: 'https://example.com/next', faviconValid: false, faviconUrl: ''}), 'blue');
  assert.equal(update({url: 'https://example.com/next', faviconValid: true, faviconUrl: 'red'}), 'red');
  assert.equal(update({url: 'https://example.com/no-icon', faviconValid: false, faviconUrl: ''}), 'red');
  assert.equal(update({url: 'https://other.example/next', faviconValid: false, faviconUrl: ''}), '');
  assert.equal(update({url: 'https://example.com/return', faviconValid: false, faviconUrl: ''}), '');
  assert.equal(update({}), 'blue');
  cache.update([], []);
  assert.equal(update({faviconValid: false, faviconUrl: ''}), '', 'closing clears retained images');
});

test('favicon retention stays separate for tabs and extension origins', () => {
  const cache = createTabFaviconCache();
  const tab: NativeTab = {id: 'one', nativeId: '1:2', local: true, active: true,
    url: 'chrome-extension://one/page.html', title: 'Extension', faviconValid: true, faviconUrl: 'icon'};
  cache.update([tab], []);
  const result = cache.update([{...tab, faviconValid: false, faviconUrl: '', url: 'chrome-extension://one/next.html'},
    {...tab, id: 'two', faviconValid: false, faviconUrl: ''}], []);
  assert.deepEqual(result.map(tab => tab.faviconUrl), ['icon', '']);
  assert.equal(cache.update([{...tab, url: 'chrome-extension://two/page.html', faviconValid: false, faviconUrl: ''}], [])[0].faviconUrl, '');
});

test('live favicons follow native tab identity and updates without persisting images', async () => {
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  const rows: NativeTab[] = [1, 2].map(index => ({id: crypto.randomUUID(), nativeId: `${index}:0`,
    local: true, active: index === 1, url: 'https://same.example/', title: 'Same page'}));
  let live: ReturnType<BrowserApi['tabs']['list']> = rows.map((row, index) => ({
    id: row.nativeId, isActive: row.active, favicon: {dataUrl: `data:image/png;base64,icon${index}`},
  }));
  const api: BrowserApi = {changes: new EventTarget(), tabs: {
    list: () => live, create: async () => { throw new Error('Unexpected create'); },
    activate: async () => {}, close: async () => {}, navigate: async () => {},
  }};
  const errors: unknown[] = [];
  const controller = await createController(repository, api, {
    snapshot: async () => rows, bind: async () => true, activate: async () => true,
  }, error => errors.push(error));
  try {
    assert.deepEqual(controller.state().native.map(tab => tab.faviconUrl), live.map(tab => tab.favicon?.dataUrl));
    const saved = repository.snapshot();
    live = [{id: rows[1].nativeId, isActive: false, favicon: {dataUrl: 'data:image/png;base64,new'}}];
    api.changes.dispatchEvent(new Event('change'));
    await controller.idle();
    assert.deepEqual(controller.state().native.map(tab => tab.faviconUrl), [undefined, 'data:image/png;base64,new']);
    assert.deepEqual(repository.snapshot(), saved, 'favicon changes must not write profile data');
    assert.deepEqual(errors, []);
  } finally {
    controller.dispose();
    await repository.close();
    if (previousStorage) Object.defineProperty(globalThis, 'sessionStorage', previousStorage);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('a page moved from another window is usable once its move resolves', async () => {
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  const id = crypto.randomUUID();
  let moved = false;
  let live: ReturnType<BrowserApi['tabs']['list']> = [];
  const api: BrowserApi = {changes: new EventTarget(), tabs: {
    list: () => live, create: async () => {throw new Error('Unexpected create');},
    activate: async () => {}, close: async () => {}, navigate: async () => {},
  }};
  const controller = await createController(repository, api, {
    snapshot: async () => [{id, nativeId: '17:2', local: moved, active: false, url: 'https://example.com/', title: 'Page'}],
    bind: async () => true, activate: async () => true,
    // The tab strip reports the new tab after the move's reply, as Chromium may.
    moveHere: async () => {
      moved = true;
      setTimeout(() => {live = [{id: '17:2', isActive: false}]; api.changes.dispatchEvent(new Event('change'));}, 20);
      return '17:2';
    },
  }, error => {throw error;}, () => false, {id: 'here', shouldClaim: () => true, live: () => true, isAdopter: () => false});
  try {
    assert.equal(await controller.ensureEmbeddedTab(id, 'https://example.com/', {claim: true}), '17:2');
    assert.ok(api.tabs.list().some(tab => tab.id === '17:2'), 'the tab API must know the moved tab');
    await controller.idle();
  } finally {
    controller.dispose();
    await repository.close();
    if (previousStorage) Object.defineProperty(globalThis, 'sessionStorage', previousStorage);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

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
const workspace = (name: string) => ({id: crypto.randomUUID(), name, position: '0000000000001024', emoji: '', hue: 250});

test('legacy profiles acquire preferences without losing workspace or tab data', async () => {
  const work = workspace('Existing');
  const tab = {id: crypto.randomUUID(), workspaceId: work.id, url: 'about:blank', title: 'Existing', position: '1'};
  const legacy = {version: 1, revision: 7, workspaces: [work], tabs: [tab]};
  const {storage} = persistence();
  await storage.write(snapshotSchema.parse(legacy));
  const repository = await openRepository(storage);
  assert.deepEqual(repository.snapshot().preferences, []);
  await repository.client.dispatch('setSidebarWidth', 300);
  assert.deepEqual(repository.snapshot().workspaces, [work]);
  assert.deepEqual(repository.snapshot().tabs, [{...tab, parentTabId: null, temporary: null, windowId: null}]);
  assert.equal(repository.snapshot().version, 9);
  assert.equal(repository.snapshot().revision, 8);
  await repository.close();
  const reopened = await openRepository(storage);
  assert.deepEqual(reopened.snapshot().preferences, [{id: 'profile', sidebarWidth: 300}]);
  await reopened.close();
});

test('latest sidebar default survives other windows writing workspace data', async () => {
  const {storage} = persistence();
  const left = await openRepository(storage), right = await openRepository(storage);
  await left.client.dispatch('setSidebarWidth', 280);
  await right.client.dispatch('putWorkspace', workspace('Other window'));
  await right.client.dispatch('setSidebarWidth', 360);
  await left.client.dispatch('putWorkspace', workspace('Original window'));
  await right.refresh();
  assert.deepEqual(left.snapshot(), right.snapshot());
  assert.deepEqual(left.snapshot().preferences, [{id: 'profile', sidebarWidth: 360}]);
  assert.equal(left.snapshot().workspaces.length, 2);
  await left.close(); await right.close();
  const reopened = await openRepository(storage);
  assert.deepEqual(reopened.snapshot().preferences, [{id: 'profile', sidebarWidth: 360}]);
  await reopened.close();
});

test('invalid or failed sidebar saves leave the persisted default unchanged', async () => {
  const disk = persistence();
  const repository = await openRepository(disk.storage);
  await repository.client.dispatch('setSidebarWidth', 300);
  const before = repository.snapshot();
  for (const value of [NaN, Infinity, 199, 481, 250.5]) {
    await assert.rejects(repository.client.dispatch('setSidebarWidth', value));
  }
  disk.fail();
  await assert.rejects(repository.client.dispatch('setSidebarWidth', 320), /Disk full/);
  assert.deepEqual(repository.snapshot(), before);
  assert.deepEqual(await disk.storage.read(), before);
  await repository.close();
});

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
  assert.deepEqual(reopened.snapshot().tabs, rows.map(row => ({...row, parentTabId: null, temporary: null, windowId: null})));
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


test('address input normalizes URLs and rejects unsupported protocols', () => {
  assert.equal(navigationUrl(' example.com/path?q=1 '), 'https://example.com/path?q=1');
  assert.equal(navigationUrl('localhost:8080/page'), 'https://localhost:8080/page');
  assert.equal(navigationUrl('example.com:8443'), 'https://example.com:8443/');
  assert.equal(navigationUrl('http://127.0.0.1:1234/page'), 'http://127.0.0.1:1234/page');
  assert.equal(navigationUrl('chrome://newtab/'), 'chrome://newtab/');
  assert.equal(navigationUrl('about:blank'), 'about:blank');
  for (const input of ['', 'not a host', 'javascript:alert(1)', 'data:text/html,hello', 'file:///tmp/test']) {
    assert.throws(() => navigationUrl(input));
  }
});

test('legacy workspace appearance preserves the old hue once and defaults invalid hues', () => {
  const row = {id: crypto.randomUUID(), name: 'Existing', position: '1'};
  for (const version of [1, 2]) {
    const legacy = {version, revision: 5, workspaces: [row], tabs: [], ...(version === 2 ? {preferences: [{id: 'profile', sidebarWidth: 300}]} : {})};
    const migrated = migrateSnapshot(legacy, '145');
    assert.deepEqual(migrated.workspaces, [{...row, emoji: '', hue: 145}]);
    assert.equal(migrated.version, 9);
    assert.equal(migrated.revision, 5);
    assert.deepEqual(migrateSnapshot(migrated, 300), migrated, 'legacy global hue no longer controls migrated workspaces');
    assert.equal(migrateSnapshot(legacy, 'bad').workspaces[0].hue, 250);
  }
});

test('workspace appearance stays independent across concurrent windows, renames and reopen', async () => {
  const {storage} = persistence();
  const left = await openRepository(storage), right = await openRepository(storage);
  const home = workspace('Home'), work = workspace('Work');
  await left.client.dispatch('putWorkspace', home);
  await left.client.dispatch('putWorkspace', work);
  await Promise.all([
    left.client.dispatch('updateWorkspace', {id: home.id, name: 'Love', emoji: '❤️', hue: 15}),
    right.client.dispatch('updateWorkspace', {id: work.id, name: 'Studio', emoji: '👩🏽‍💻', hue: 300}),
  ]);
  await left.client.dispatch('renameWorkspace', {id: work.id, name: 'Renamed'});
  await right.refresh();
  assert.deepEqual(left.snapshot(), right.snapshot());
  assert.deepEqual(left.snapshot().workspaces.find(row => row.id === home.id), {...home, name: 'Love', emoji: '❤️', hue: 15});
  assert.deepEqual(left.snapshot().workspaces.find(row => row.id === work.id), {...work, name: 'Renamed', emoji: '👩🏽‍💻', hue: 300});
  const reopened = await openRepository(storage);
  assert.deepEqual(reopened.snapshot(), left.snapshot());
  await left.close(); await right.close(); await reopened.close();
});

test('invalid, missing and failed appearance edits leave saved workspaces intact', async () => {
  const disk = persistence();
  const repository = await openRepository(disk.storage);
  const row = workspace('Saved');
  await repository.client.dispatch('putWorkspace', row);
  const before = repository.snapshot();
  for (const hue of [-1, 360, 1.5, NaN]) {
    await assert.rejects(repository.client.dispatch('updateWorkspace', {...row, hue}));
  }
  for (const emoji of ['text', '❤️❤️', '<img>', 'a'.repeat(65)]) {
    await assert.rejects(repository.client.dispatch('updateWorkspace', {...row, emoji}));
  }
  await assert.rejects(repository.client.dispatch('updateWorkspace', {...row, id: crypto.randomUUID()}), /no longer exists/);
  assert.deepEqual(repository.snapshot(), before);
  disk.fail();
  await assert.rejects(repository.client.dispatch('updateWorkspace', {...row, emoji: '❤️', hue: 15}), /Disk full/);
  assert.deepEqual(repository.snapshot(), before);
  assert.deepEqual(await disk.storage.read(), before);
  await repository.close();
});

test('chooser and shell initialize exactly one default workspace concurrently', async () => {
  const {storage} = persistence();
  const left = await openRepository(storage), right = await openRepository(storage);
  await Promise.all([left.client.dispatch('ensureWorkspace', workspace('Personal')),
    right.client.dispatch('ensureWorkspace', workspace('Personal'))]);
  await left.refresh();
  assert.equal(left.snapshot().workspaces.length, 1);
  await left.close(); await right.close();
});

test('external link assignment is durable before native insertion, with distinct duplicate URLs', async () => {
  const {openExternalLink} = await import('../ui/external-link');
  const {storage} = persistence();
  const repository = await openRepository(storage);
  const target = workspace('Work');
  await repository.client.dispatch('putWorkspace', target);
  for (let i = 0; i < 2; i++) {
    const request = {id: crypto.randomUUID(), url: 'https://example.com', remaining: 1};
    await openExternalLink(repository, request, target.id, async id => {
      const saved = (await storage.read())!.tabs.find(tab => tab.id === id);
      assert.equal(saved?.workspaceId, target.id);
      assert.equal(saved?.url, request.url);
      assert.equal(saved?.temporary, 1, 'external links are saved as temporary before native insertion');
      return true;
    });
  }
  assert.equal(repository.snapshot().tabs.length, 2);
  await repository.close();
});

test('external links reject stale workspaces and failed persistence before opening', async () => {
  const {openExternalLink} = await import('../ui/external-link');
  const disk = persistence();
  const repository = await openRepository(disk.storage);
  const target = workspace('Work');
  await repository.client.dispatch('putWorkspace', target);
  const request = {id: crypto.randomUUID(), url: 'https://example.com', remaining: 1};
  const open = async () => { assert.fail('Must not create a native tab'); return true; };
  await assert.rejects(openExternalLink(repository, request, crypto.randomUUID(), open), /Workspace/);
  disk.fail();
  await assert.rejects(openExternalLink(repository, request, target.id, open), /Disk full/);
  assert.equal(repository.snapshot().tabs.length, 0);
  await repository.close();
});

test('external link rejection rolls back the saved tab; uncertain transport failure keeps its identity', async () => {
  const {openExternalLink} = await import('../ui/external-link');
  const {storage} = persistence();
  const repository = await openRepository(storage);
  const target = workspace('Work');
  await repository.client.dispatch('putWorkspace', target);
  const request = {id: crypto.randomUUID(), url: 'https://example.com', remaining: 1};
  await assert.rejects(openExternalLink(repository, request, target.id, async () => false), /could not be opened/);
  assert.equal(repository.snapshot().tabs.length, 0);
  await assert.rejects(openExternalLink(repository, request, target.id, async () => { throw new Error('Disconnected'); }), /Disconnected/);
  assert.equal(repository.snapshot().tabs[0].id, request.id);
  await repository.close();
});

test('whiteboard tabs select, restore, move and close without native navigation', async () => {
  const {boardUrl} = await import('../../whiteboard/src/model');
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  const home = workspace('Home'), other = workspace('Other');
  await repository.client.dispatch('putWorkspace', home);
  await repository.client.dispatch('putWorkspace', other);
  const native: NativeTab = {id: crypto.randomUUID(), nativeId: '1:1', local: true, active: true, url: 'https://example.com', title: 'Example'};
  await repository.client.dispatch('putTabs', [{id: native.id, workspaceId: home.id, url: native.url, title: native.title, position: '1'}]);
  const api: BrowserApi = {changes: new EventTarget(), tabs: {list: () => [{id: native.nativeId, isActive: true}],
    create: async () => {throw new Error('Whiteboards must not create native tabs');},
    activate: async () => {}, close: async () => {throw new Error('Unexpected native close');}, navigate: async () => {throw new Error('Unexpected native navigation');}}};
  const bridge = {snapshot: async () => [native], bind: async () => true, activate: async () => true};
  let controller: Awaited<ReturnType<typeof createController>> | undefined;
  try {
    controller = await createController(repository, api, bridge, () => {});
    const board = await controller.createTab(boardUrl(crypto.randomUUID()), 'Whiteboard');
    assert.equal(controller.state().selectedId, board.id);
    await controller.reconcile();
    assert.equal(controller.state().selectedId, board.id, 'polling must not replace a selected board');
    controller.dispose();
    controller = await createController(repository, api, bridge, () => {});
    assert.equal(controller.state().selectedId, board.id, 'session restore preserves board selection');
    await controller.selectTab(native.id);
    assert.equal(controller.state().selectedId, native.id);
    await controller.selectTab(board.id);
    await controller.moveTab(board.id, other.id);
    await controller.selectWorkspace(other.id);
    assert.equal(controller.state().selectedId, board.id);
    await controller.closeTab(board.id);
    assert.ok(!repository.snapshot().tabs.some(row => row.id === board.id));
  } finally {
    controller?.dispose(); await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original); else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

for (const kind of ['whiteboard', 'app'] as const) test(`${kind} tabs persist and restore without creating or activating native pages`, async () => {
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  const web: NativeTab = {id: crypto.randomUUID(), nativeId: '1:0', local: true, active: true, url: 'https://example.com', title: 'Web'};
  let created = 0;
  const api: BrowserApi = {changes: new EventTarget(), tabs: {
    list: () => [{id: web.nativeId, isActive: true}],
    create: async () => {created++; throw new Error('Unexpected native page');},
    activate: async () => {}, close: async () => {}, navigate: async () => {},
  }};
  const bridge = {snapshot: async () => [web], bind: async () => true, activate: async () => true};
  let controller = await createController(repository, api, bridge, error => {throw error;});
  try {
    const agent = await controller.createTab(`hydra-${kind}://${kind === 'app' ? 'app-' : ''}${crypto.randomUUID()}`, `New ${kind}`);
    assert.equal(created, 0); assert.equal(controller.state().selectedId, agent.id);
    await controller.renameTab(agent.id, 'Review changes');
    await controller.reconcile(); assert.equal(controller.state().selectedId, agent.id);
    controller.dispose(); controller = await createController(repository, api, bridge, error => {throw error;});
    assert.equal(controller.state().selectedId, agent.id);
    assert.equal(repository.snapshot().tabs.find(tab => tab.id === agent.id)?.title, 'Review changes');
    // Internal pages switch sections in place; the route survives a restart.
    const library = await controller.createTab('hydra-books://library', 'Library');
    await controller.replaceInternalUrl(library.id, 'hydra-books://library/highlights', 'Highlights');
    controller.dispose(); controller = await createController(repository, api, bridge, error => {throw error;});
    assert.equal(controller.state().selectedId, library.id);
    assert.deepEqual((({url, title}) => ({url, title}))(repository.snapshot().tabs.find(tab => tab.id === library.id)!), {url: 'hydra-books://library/highlights', title: 'Highlights'});
    await assert.rejects(controller.replaceInternalUrl(web.id, 'hydra-books://library', 'Library'), /internal pages/);
    await assert.rejects(controller.replaceInternalUrl(library.id, 'https://example.com', 'Web'), /internal pages/);
    assert.equal(repository.snapshot().tabs.find(tab => tab.id === library.id)?.url, 'hydra-books://library/highlights');
    await controller.closeTab(library.id); await controller.selectTab(agent.id);
    await controller.closeTab(agent.id); assert.equal(controller.state().selectedId, web.id);
    assert.equal(created, 0);
  } finally {
    controller.dispose(); await repository.close();
    if (previousStorage) Object.defineProperty(globalThis, 'sessionStorage', previousStorage);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('launcher distinguishes URLs, short searches, and multiword agent prompts', async () => {
  const {address, agentIntent, launcherResults} = await import('../ui/new-tab-model');
  for (const value of ['example.com', 'localhost:3000', 'https://example.com/a?q=x', 'chrome://settings']) assert.ok(address(value), value);
  for (const value of ['whiteboa', 'two words', 'please help me', 'javascript:alert(1)']) assert.equal(address(value), undefined, value);
  assert.equal(agentIntent('  two   words  '), false);
  assert.equal(agentIntent('please help me'), true);
  const suggestions = [{kind: 'search' as const, title: 'Search engine', url: 'https://search.test/?q=hello'}];
  assert.equal(launcherResults('hello', suggestions)[0]?.kind, 'search');
  assert.equal(launcherResults('please help me', suggestions)[0]?.kind, 'agent');
  assert.ok(launcherResults('please help me', suggestions).some(r => r.kind === 'search'));
  assert.equal(launcherResults('whiteboa', suggestions)[0]?.kind, 'whiteboard');
  // "New agent" is a real result: typing it opens a blank agent instead of asking one.
  for (const query of ['new agent', 'New Agent', 'agent', 'new ag']) {
    const rows = launcherResults(query, suggestions);
    assert.equal(rows.find(r => r.kind === 'agent')?.id, 'new-agent', query);
    assert.equal(rows.some(r => r.id === 'agent'), false, query);
  }
  assert.deepEqual(launcherResults('new', suggestions).slice(0, 2).map(r => r.id), ['whiteboard', 'new-agent']);
  assert.equal(launcherResults('hello', suggestions).some(r => r.id === 'new-agent'), false);
  assert.equal(launcherResults('', suggestions).at(-1)?.id, 'new-agent');
  assert.equal(launcherResults('example.com', suggestions)[0]?.kind, 'url');
  const integration = {id: 'hydra.epub:book:1', integrationId: 'hydra.epub', title: 'A Book', detail: 'An Author · EPUB book', url: 'hydra-books://abc'};
  assert.equal(launcherResults('book', [], [integration])[0]?.title, 'A Book');
});

test('launcher offers the app manager and installed apps', async () => {
  const {launcherResults} = await import('../ui/new-tab-model');
  const apps = [{id: 'app-notes', manifest: {name: 'Notes', version: '1.2.0'}}, {id: 'app-timer', manifest: {name: 'Timer', version: '0.1.0'}}];
  const empty = launcherResults('', [], [], 'Search the web', apps);
  assert.deepEqual(empty.filter(r => r.kind === 'apps').map(r => r.title), ['Apps']);
  assert.deepEqual(empty.filter(r => r.kind === 'app').map(r => r.url), ['hydra-app://app-notes', 'hydra-app://app-timer']);
  assert.equal(launcherResults('app', [], [], 'Search the web', apps)[0]?.kind, 'apps');
  const notes = launcherResults('note', [], [], 'Search the web', apps);
  assert.deepEqual(notes.filter(r => r.kind === 'app' || r.kind === 'apps'), [{id: 'app:app-notes', kind: 'app', title: 'Notes', detail: 'App · 1.2.0', url: 'hydra-app://app-notes'}]);
  assert.equal(notes[0]?.kind, 'app');
});

test('launcher deduplicates history and bookmarks and ignores email addresses as folder mentions', async () => {
  const {folderMention, launcherResults, latestFolders} = await import('../ui/new-tab-model');
  assert.deepEqual(folderMention('help @hyd', 9), {start: 5, end: 9, query: 'hyd'});
  assert.equal(folderMention('mail me@host', 12), undefined);
  assert.equal(folderMention('help @hyd later', 15), undefined);
  const rows = launcherResults('project', [
    {kind: 'bookmark', title: 'Project', url: 'https://project.test/'},
    {kind: 'history', title: 'Project duplicate', url: 'https://project.test/'},
  ]);
  assert.equal(rows.filter(r => r.url).length, 1);
  assert.equal(rows[0]?.kind, 'bookmark');
  const session = (folders: string[]) => ({id: '', hostId: '', provider: '', model: '', title: '', folders, cursor: 0, activeTurn: ''});
  assert.deepEqual(latestFolders([session([]), session(['/older'])]), []);
  const latest = session(['/one', '/two']), defaults = latestFolders([latest]);
  defaults.pop();
  assert.deepEqual(latest.folders, ['/one', '/two']);
  assert.deepEqual(latestFolders([]), []);
});

test('launcher search stays available with the current query while suggestions refresh', async () => {
  const {launcherResults} = await import('../ui/new-tab-model');
  const stale = [{kind: 'search' as const, title: 'Search Google: old', url: 'https://www.google.com/search?q=old'}];
  for (const query of ['w', 'why', 'why doe', 'why do', '  café & tea  ']) {
    for (const suggestions of [[], stale]) {
      const searches = launcherResults(query, suggestions, [], 'Search Google').filter(row => row.kind === 'search');
      assert.deepEqual(searches, [{id: 'search', kind: 'search', title: `Search Google: ${query.trim()}`, detail: 'Search the web'}]);
    }
  }
  assert.equal(launcherResults(' ', stale).some(row => row.kind === 'search'), false);
  assert.equal(launcherResults('hello', [])[0]?.kind, 'search');
  assert.equal(launcherResults('please help me', [])[0]?.kind, 'agent');
  assert.equal(launcherResults('example.com', [])[0]?.kind, 'url');
  assert.equal(launcherResults('hello', [], [], 'Search DuckDuckGo')[0]?.title, 'Search DuckDuckGo: hello');
});

test('last tab closes without replacement, stays empty on reload, and can reopen', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  let native: NativeTab[] = [{id: crypto.randomUUID(), nativeId: '1:1', local: true,
    active: true, url: 'https://example.com', title: 'Example'}];
  let allowClose = false, created = 0;
  const api: BrowserApi = {changes: new EventTarget(), tabs: {
    list: () => native.map(tab => ({id: tab.nativeId, isActive: tab.active})),
    create: async (url = 'chrome://newtab/') => {
      created++;
      native = [{id: crypto.randomUUID(), nativeId: `1:${created + 1}`, local: true, active: true, url, title: 'New tab'}];
      return {id: native[0]!.nativeId};
    },
    activate: async () => {}, navigate: async () => {},
    close: async () => { if (allowClose) native = []; },
  }};
  const bridge = {snapshot: async () => native.map(tab => ({...tab})),
    bind: async (nativeId: string, id: string) => { native.find(tab => tab.nativeId === nativeId)!.id = id; return true; },
    activate: async () => true};
  let controller = await createController(repository, api, bridge, error => {throw error;});
  try {
    const {workspaceId, selectedId} = controller.state();
    await controller.closeTab(selectedId);
    assert.equal(controller.state().selectedId, selectedId, 'cancelled close keeps selection');
    assert.equal(repository.snapshot().tabs.length, 1);
    assert.equal(created, 0, 'cancelled close never creates a replacement');
    allowClose = true;
    await controller.closeTab(selectedId);
    assert.equal(created, 0);
    assert.equal(controller.state().selectedId, '');
    assert.equal(controller.state().workspaceId, workspaceId);
    assert.deepEqual(repository.snapshot().tabs, []);
    controller.dispose();
    controller = await createController(repository, api, bridge, error => {throw error;});
    assert.equal(controller.state().workspaceId, workspaceId);
    assert.equal(controller.state().selectedId, '');
    assert.equal(created, 0, 'empty startup does not synthesize a page');
    const reopened = await controller.createTab();
    assert.equal(created, 1);
    assert.equal(controller.state().selectedId, reopened.id);
    assert.equal(repository.snapshot().tabs.length, 1);
    // Native shortcuts and delayed beforeunload closures reconcile identically.
    native = [];
    await controller.reconcile();
    assert.equal(controller.state().selectedId, '');
    assert.deepEqual(repository.snapshot().tabs, []);
  } finally {
    controller.dispose(); await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('closing the final native tab preserves a selected internal tab', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  const web: NativeTab = {id: crypto.randomUUID(), nativeId: '1:1', local: true, active: true, url: 'https://example.com', title: 'Example'};
  let native = [web];
  const api: BrowserApi = {changes: new EventTarget(), tabs: {
    list: () => native.map(tab => ({id: tab.nativeId, isActive: tab.active})),
    create: async () => {throw new Error('Must not create a replacement page');},
    activate: async () => {}, navigate: async () => {}, close: async () => {native = [];},
  }};
  const bridge = {snapshot: async () => [...native], bind: async () => true, activate: async () => true};
  const controller = await createController(repository, api, bridge, error => {throw error;});
  try {
    const agent = await controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Agent');
    await controller.closeTab(web.id);
    assert.equal(controller.state().selectedId, agent.id);
    assert.deepEqual(repository.snapshot().tabs.map(tab => tab.id), [agent.id]);
    await controller.closeTab(agent.id);
    assert.equal(controller.state().selectedId, '');
    assert.deepEqual(repository.snapshot().tabs, []);
  } finally {
    controller.dispose(); await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

async function withCloseFixture(run: (fixture: {
  controller: Awaited<ReturnType<typeof createController>>;
  repository: Awaited<ReturnType<typeof openRepository>>;
  home: string; other: string; ids: string[]; foreign: string;
  closeNative: (id: string) => void;
  activateNative: (id: string) => void;
  allowClose: (allow: boolean) => void;
  restart: () => Promise<void>;
  observed: string[];
  closeRequests: string[];
  finishCloses: (keep?: string) => void;
}) => Promise<void>, options: {rejectClose?: boolean; delayedClose?: boolean; dropBeforeFallback?: boolean; expectedErrors?: string[]; createNative?: boolean} = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  const home = workspace('Home'), other = workspace('Other');
  await repository.client.dispatch('putWorkspace', home);
  await repository.client.dispatch('putWorkspace', other);
  let native: NativeTab[] = Array.from({length: 5}, (_, index) => ({
    id: crypto.randomUUID(), nativeId: `1:${index}`, local: true, active: index === 0,
    url: `https://example.com/${index}`, title: `Tab ${index}`,
  }));
  const ids = native.slice(0, 4).map(tab => tab.id), foreign = native[4].id;
  await repository.client.dispatch('putTabs', native.map((tab, index) => ({
    id: tab.id, url: tab.url, title: tab.title, workspaceId: index === 4 ? other.id : home.id, position: String(index),
  })));
  const changes = new EventTarget();
  let allowed = true;
  const closeRequests: string[] = [];
  const activate = (id: string) => { for (const tab of native) tab.active = tab.id === id; };
  const closeNative = (id: string) => {
    native = native.filter(tab => tab.id !== id);
    // Deliberately model Chromium choosing a tab in the other workspace.
    activate(foreign);
    changes.dispatchEvent(new Event('change'));
  };
  const api: BrowserApi = {changes, tabs: {
    list: () => native.map(tab => ({id: tab.nativeId, isActive: tab.active})),
    create: async url => {
      // Agent conversations are native pages (chrome://hydra-agent); tests opt in.
      if (!options.createNative) throw new Error('Unexpected native tab creation');
      const tab: NativeTab = {id: '', nativeId: `1:${native.length + 100}`, local: true, active: false, url, title: ''};
      native.push(tab);
      return {id: tab.nativeId};
    },
    activate: async id => {activate(native.find(tab => tab.nativeId === id)!.id);},
    close: async id => {
      const savedId = native.find(tab => tab.nativeId === id)!.id;
      closeRequests.push(savedId);
      if (allowed && !options.delayedClose) closeNative(savedId);
      if (options.rejectClose) throw new Error('Message pipe closed.');
    },
    navigate: async () => {},
  }};
  let fallbackSnapshots = 0;
  const bridge = {snapshot: async () => {
    if (options.dropBeforeFallback && !native.some(tab => tab.id === ids[0]) && native.some(tab => tab.id === ids[1]) && ++fallbackSnapshots === 2) {
      native = native.filter(tab => tab.id !== ids[1]);
    }
    return native.filter(tab => tab.id).map(tab => ({...tab}));
  }, bind: async (nativeId: string, id: string) => {
    const tab = native.find(row => row.nativeId === nativeId);
    if (tab) {tab.id = id; activate(id);}
    return true;
  }, activate: async () => true};
  const errors: unknown[] = [], observed: string[] = [];
  let controller = await createController(repository, api, bridge, error => errors.push(error));
  const observe = () => observed.push(controller.state().workspaceId);
  controller.changes.addEventListener('change', observe);
  const fixture = {controller, repository, home: home.id, other: other.id, ids, foreign, closeNative,
    activateNative: activate,
    allowClose: (allow: boolean) => {allowed = allow;}, observed, closeRequests,
    finishCloses: (keep?: string) => {for (const id of closeRequests) if (id !== keep) closeNative(id);},
    restart: async () => {
      controller.dispose();
      controller = await createController(repository, api, bridge, error => errors.push(error));
      controller.changes.addEventListener('change', observe);
      fixture.controller = controller;
    },
  };
  try { await run(fixture); await controller.idle(); assert.deepEqual(errors.map(String), options.expectedErrors || []); }
  finally {
    controller.dispose(); await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
}

for (const mode of ['parent', 'clear'] as const) {
  test(`${mode} finishes when native tabs disappear before close replies reject`, async () => {
    await withCloseFixture(async f => {
      const rows = f.repository.snapshot().tabs.filter(tab => f.ids.includes(tab.id));
      await f.repository.client.dispatch('putTabs', rows.map((tab, index) => ({
        ...tab, temporary: 1, parentTabId: index === 1 || (mode === 'parent' && index > 0) ? f.ids[0] : null,
      })));
      await f.controller.selectTab(f.ids[1]);
      if (mode === 'parent') await f.controller.closeTab(f.ids[0]);
      else await f.controller.clearTemporaryTabs();
      assert.deepEqual(f.repository.snapshot().tabs.map(tab => tab.id), [f.foreign]);
      assert.equal(f.controller.state().workspaceId, f.home);
      assert.equal(f.controller.state().selectedId, '');
    }, {rejectClose: true});
  });
}

for (const mode of ['parent', 'clear'] as const) {
  for (const canceled of [false, true]) {
    test(`${mode} requests every delayed close and preserves canceled tabs (${canceled})`, async () => {
      await withCloseFixture(async f => {
        const rows = f.repository.snapshot().tabs.filter(tab => f.ids.includes(tab.id));
        await f.repository.client.dispatch('putTabs', rows.map((tab, index) => ({
          ...tab, temporary: 1, parentTabId: index > 0 && (mode === 'parent' || index === 1) ? f.ids[0] : null,
        })));
        if (mode === 'parent') await f.controller.closeTab(f.ids[0]);
        else await f.controller.clearTemporaryTabs();
        assert.deepEqual(new Set(f.closeRequests), new Set(f.ids), 'one slow child must not abort the batch');
        assert.equal(f.repository.snapshot().tabs.length, 5, 'request acknowledgement is not closure');
        const keep = canceled ? f.ids[1] : undefined;
        f.finishCloses(keep);
        await f.controller.idle();
        assert.deepEqual(new Set(f.repository.snapshot().tabs.map(tab => tab.id)), new Set([f.foreign, ...(keep ? [keep] : [])]));
        if (keep) assert.equal(f.repository.snapshot().tabs.find(tab => tab.id === keep)?.parentTabId, null);
      }, {delayedClose: true});
    });
  }
}

test('a fallback that closes during selection is reconciled instead of reopened', async () => {
  await withCloseFixture(async f => {
    f.closeNative(f.ids[0]);
    await f.controller.idle();
    assert.equal(f.controller.state().selectedId, f.ids[2]);
    assert.ok(f.repository.snapshot().tabs.every(tab => !f.ids.slice(0, 2).includes(tab.id)));
  }, {dropBeforeFallback: true});
});

test('a rejected close of a still-live tab stops the group and preserves its records', async () => {
  await withCloseFixture(async f => {
    const child = f.repository.snapshot().tabs.find(tab => tab.id === f.ids[1])!;
    await f.repository.client.dispatch('putTabs', [{...child, parentTabId: f.ids[0]}]);
    f.allowClose(false);
    await assert.rejects(f.controller.closeTab(f.ids[0]), /Message pipe closed/);
    assert.equal(f.repository.snapshot().tabs.length, 5);
  }, {rejectClose: true, expectedErrors: ['Error: Message pipe closed.']});
});

for (const mode of ['sidebar', 'native', 'delayed'] as const) {
  test(`${mode} closes follow workspace history without emitting another workspace`, async () => {
    await withCloseFixture(async f => {
      const [first, second, third, unvisited] = f.ids;
      await f.controller.selectTab(second);
      await f.controller.selectTab(third);
      await f.controller.selectTab(first);
      await f.restart();
      for (const [closing, expected] of [[first, third], [third, second], [second, unvisited], [unvisited, '']]) {
        if (mode === 'sidebar') await f.controller.closeTab(closing);
        else {
          if (mode === 'delayed') {
            f.allowClose(false);
            await f.controller.closeTab(closing);
            assert.equal(f.controller.state().selectedId, closing, 'pending close preserves selection');
          }
          f.closeNative(closing);
        }
        await f.controller.idle();
        await f.controller.reconcile();
        await f.controller.reconcile();
        assert.equal(f.controller.state().workspaceId, f.home);
        assert.equal(f.controller.state().selectedId, expected);
        if (expected) assert.equal(f.controller.state().native.find(tab => tab.active)?.id, expected);
      }
      assert.ok(f.observed.every(id => id === f.home), 'never briefly publishes the foreign workspace');
      assert.deepEqual(f.repository.snapshot().tabs.map(tab => tab.id), [f.foreign]);
      // Explicit user navigation across workspaces still works after a close.
      await f.controller.selectWorkspace(f.other);
      assert.equal(f.controller.state().selectedId, f.foreign);
    });
  });
}

test('background closes and cancelled closes preserve selection and history', async () => {
  await withCloseFixture(async f => {
    const [first, second, third, background] = f.ids;
    await f.controller.selectTab(second);
    await f.controller.selectTab(third);
    await f.controller.selectTab(first);
    f.allowClose(false);
    await f.controller.closeTab(first);
    assert.equal(f.controller.state().selectedId, first);
    f.allowClose(true);
    await f.controller.closeTab(background);
    assert.equal(f.controller.state().selectedId, first);
    await f.controller.closeTab(first);
    assert.equal(f.controller.state().selectedId, third);
    assert.ok(f.observed.every(id => id === f.home));
  });
});

test('mixed internal and native tab history survives closes and excludes moved tabs', async () => {
  await withCloseFixture(async f => {
    const [first, second, third] = f.ids;
    const board = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Board');
    const agent = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Agent');
    await f.controller.selectTab(second);
    await f.controller.selectTab(board.id);
    await f.controller.selectTab(agent.id);
    await f.controller.selectTab(first);
    await f.controller.closeTab(first);
    assert.equal(f.controller.state().selectedId, agent.id);
    f.closeNative(second);
    await f.controller.idle();
    assert.equal(f.controller.state().selectedId, agent.id, 'native close preserves the displayed internal tab');
    await f.controller.closeTab(agent.id);
    assert.equal(f.controller.state().selectedId, board.id);
    await f.controller.selectTab(third);
    await f.controller.selectTab(board.id);
    await f.controller.moveTab(third, f.other);
    await f.controller.closeTab(board.id);
    assert.equal(f.controller.state().selectedId, f.ids[3], 'moved history entries cannot switch workspace');
    assert.ok(f.observed.every(id => id === f.home));
  });
});

test('reordering persists first, middle and last positions without changing tab content or other workspaces', async () => {
  const disk = persistence();
  let repository = await openRepository(disk.storage);
  const home = workspace('Home'), other = workspace('Other');
  await repository.client.dispatch('putWorkspace', home);
  await repository.client.dispatch('putWorkspace', other);
  const rows = ['https://example.com', 'chrome-extension://voice/index.html', `hydra-whiteboard://${crypto.randomUUID()}`,
    `hydra-whiteboard://${crypto.randomUUID()}`].map((url, index) => ({id: crypto.randomUUID(), workspaceId: home.id,
      title: `Tab ${index}`, url, position: String((index + 1) * 1024).padStart(16, '0')}));
  const unrelated = {...rows[0], id: crypto.randomUUID(), workspaceId: other.id};
  await repository.client.dispatch('putTabs', [...rows, unrelated]);
  const order = () => repository.snapshot().tabs.filter(tab => tab.workspaceId === home.id).map(tab => tab.id);
  const move = (index: number, before: number | null) => repository.client.dispatch('reorderTab', {
    workspaceId: home.id, id: rows[index].id, beforeId: before === null ? null : rows[before].id,
  });
  await move(3, 0);
  assert.deepEqual(order(), [rows[3].id, rows[0].id, rows[1].id, rows[2].id]);
  await move(3, 2);
  assert.deepEqual(order(), [rows[0].id, rows[1].id, rows[3].id, rows[2].id]);
  await move(0, null);
  const expected = [rows[1].id, rows[3].id, rows[2].id, rows[0].id];
  assert.deepEqual(order(), expected);
  await move(0, null);
  await move(1, 1);
  assert.deepEqual(order(), expected, 'no-op drops retain order');
  assert.deepEqual(repository.snapshot().tabs.find(tab => tab.id === unrelated.id), {...unrelated, parentTabId: null, temporary: null, windowId: null});
  for (const row of rows) {
    const saved = repository.snapshot().tabs.find(tab => tab.id === row.id)!;
    assert.deepEqual({...saved, position: row.position}, {...row, parentTabId: null, temporary: null, windowId: null});
  }
  await repository.close();
  repository = await openRepository(disk.storage);
  assert.deepEqual(order(), expected, 'order survives reopening storage');
  const before = repository.snapshot();
  await assert.rejects(repository.client.dispatch('reorderTab', {workspaceId: home.id, id: unrelated.id, beforeId: null}), /no longer exists/);
  await assert.rejects(repository.client.dispatch('reorderTab', {workspaceId: home.id, id: rows[0].id, beforeId: unrelated.id}), /Destination/);
  disk.fail();
  await assert.rejects(move(0, 1), /Disk full/);
  assert.deepEqual(repository.snapshot(), before, 'failed writes leave the full saved order intact');
  await repository.close();
});

test('reorder reads the locked latest rows and preserves concurrently updated titles and added tabs', async () => {
  const disk = persistence();
  const first = await openRepository(disk.storage);
  const home = workspace('Home');
  await first.client.dispatch('putWorkspace', home);
  const rows = [0, 1, 2].map(index => ({id: crypto.randomUUID(), workspaceId: home.id,
    title: `Tab ${index}`, url: 'about:blank', position: String(index + 1).padStart(16, '0')}));
  await first.client.dispatch('putTabs', rows.slice(0, 2));
  const stale = await openRepository(disk.storage);
  await first.client.dispatch('putTabs', [{...rows[0], title: 'Updated title'}, rows[2]]);
  await stale.client.dispatch('reorderTab', {workspaceId: home.id, id: rows[1].id, beforeId: rows[0].id});
  assert.deepEqual(stale.snapshot().tabs.map(tab => tab.id), [rows[1].id, rows[0].id, rows[2].id]);
  assert.equal(stale.snapshot().tabs.find(tab => tab.id === rows[0].id)?.title, 'Updated title');
  await first.close(); await stale.close();
});

test('embedded browsers bind before reconciliation and never replace the selected board', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  const owned = new Set<string>(), errors: unknown[] = [];
  let rows: NativeTab[] = [], creates = 0;
  const changes = new EventTarget();
  const api: BrowserApi = {changes, tabs: {
    list: () => rows.map(row => ({id: row.nativeId, isActive: row.active})),
    create: async (url = 'about:blank') => {
      const row = {id: crypto.randomUUID(), nativeId: `native:${++creates}`, local: true, active: true, url, title: 'Browser'};
      rows.push(row); changes.dispatchEvent(new Event('change')); return {id: row.nativeId};
    },
    activate: async () => {}, navigate: async () => {},
    close: async id => {rows = rows.filter(row => row.nativeId !== id); changes.dispatchEvent(new Event('change'));},
  }};
  const bridge = {snapshot: async () => structuredClone(rows), activate: async () => true,
    bind: async (nativeId: string, id: string) => {rows.find(row => row.nativeId === nativeId)!.id = id; return true;}};
  const controller = await createController(repository, api, bridge, error => errors.push(error), id => owned.has(id));
  try {
    const board = await controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Board');
    const cardId = crypto.randomUUID(); owned.add(cardId);
    const nativeId = await controller.ensureEmbeddedTab(cardId, 'https://example.com/');
    await controller.idle();
    assert.equal(controller.state().selectedId, board.id);
    assert.deepEqual(repository.snapshot().tabs.map(tab => tab.id), [board.id]);
    assert.equal(await controller.ensureEmbeddedTab(cardId, 'https://example.com/'), nativeId);
    assert.equal(creates, 1, 'remounting reuses the live page');
    await controller.closeEmbeddedTab(cardId); await controller.idle();
    assert.equal(rows.length, 0);
    assert.equal(controller.state().selectedId, board.id);
    assert.deepEqual(errors, []);
  } finally {
    controller.dispose(); await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('a live tab moves into a whiteboard card and back without reloading', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  const owned = new Set<string>(), errors: unknown[] = [];
  let rows: NativeTab[] = [], creates = 0;
  const changes = new EventTarget();
  const api: BrowserApi = {changes, tabs: {
    list: () => rows.map(row => ({id: row.nativeId, isActive: row.active})),
    create: async (url = 'about:blank') => {
      const row = {id: crypto.randomUUID(), nativeId: `native:${++creates}`, local: true, active: true, url, title: 'Browser'};
      rows.push(row); changes.dispatchEvent(new Event('change')); return {id: row.nativeId};
    },
    activate: async () => {}, navigate: async () => {},
    close: async id => {rows = rows.filter(row => row.nativeId !== id); changes.dispatchEvent(new Event('change'));},
  }};
  const bridge = {snapshot: async () => structuredClone(rows), activate: async () => true,
    bind: async (nativeId: string, id: string) => {rows.find(row => row.nativeId === nativeId)!.id = id; return true;}};
  const controller = await createController(repository, api, bridge, error => errors.push(error), id => owned.has(id));
  try {
    const board = await controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Board');
    const page = await controller.createTab('https://video.example/watch', 'Video', board.id);
    await controller.idle();
    const nativeId = rows.find(row => row.id === page.id)!.nativeId;
    rows.find(row => row.id === page.id)!.title = 'Live video';
    // Dropped on the board: the page takes the card's identity and its row leaves the sidebar.
    const cardId = crypto.randomUUID(); owned.add(cardId);
    assert.equal(await controller.embedTab(page.id, cardId), true);
    assert.deepEqual(repository.snapshot().tabs.map(tab => tab.id), [board.id]);
    assert.equal(await controller.ensureEmbeddedTab(cardId, 'https://video.example/watch'), nativeId);
    assert.equal(creates, 1, 'the card shows the same live page');
    // Opened as a tab: the live page becomes a subtab of the board under a new identity.
    const adopted = await controller.adoptEmbeddedTab(cardId, 'https://video.example/watch', 'New tab', board.id);
    assert.ok(adopted);
    assert.equal(adopted.nativeId, nativeId);
    assert.equal(rows.find(row => row.nativeId === nativeId)!.id, adopted.row.id);
    await controller.closeEmbeddedTab(cardId);
    await controller.selectTab(adopted.row.id);
    const saved = repository.snapshot().tabs.find(tab => tab.id === adopted.row.id)!;
    assert.equal(saved.parentTabId, board.id);
    assert.equal(saved.title, 'Live video');
    assert.equal(controller.state().selectedId, adopted.row.id);
    assert.equal(creates, 1);
    assert.equal(rows.length, 1, 'closing the departed card leaves the page open');
    // A card with no live page has nothing to adopt, and a tab with no live page reports it.
    assert.equal(await controller.adoptEmbeddedTab(crypto.randomUUID(), 'https://example.com/', 'Example'), undefined);
    const unloaded = {id: crypto.randomUUID(), workspaceId: board.workspaceId, url: 'https://example.com/', title: 'Unloaded', position: 'z', parentTabId: null, temporary: 0 as const, windowId: null};
    await repository.client.dispatch('putTabs', [unloaded]);
    assert.equal(await controller.embedTab(unloaded.id, crypto.randomUUID()), false);
    assert.deepEqual(errors, []);
  } finally {
    controller.dispose(); await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('whiteboard cards block autoplay before their page loads', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const repository = await openRepository(persistence().storage);
  const owned = new Set<string>(), errors: unknown[] = [], calls: string[] = [];
  let rows: NativeTab[] = [], creates = 0;
  const changes = new EventTarget();
  const api: BrowserApi = {changes, tabs: {
    list: () => rows.map(row => ({id: row.nativeId, isActive: row.active})),
    create: async (url = 'about:blank') => {
      calls.push(`create ${url}`);
      const row = {id: crypto.randomUUID(), nativeId: `native:${++creates}`, local: true, active: true, url, title: 'Browser'};
      rows.push(row); return {id: row.nativeId};
    },
    activate: async () => {}, navigate: async () => {throw new Error('Cards load through blockAutoplay');},
    close: async id => {calls.push(`close ${id}`); rows = rows.filter(row => row.nativeId !== id);},
  }};
  let blocked = true;
  const bridge = {snapshot: async () => structuredClone(rows), activate: async () => true,
    bind: async (nativeId: string, id: string) => {calls.push(`bind ${nativeId}`); rows.find(row => row.nativeId === nativeId)!.id = id; return true;},
    blockAutoplay: async (nativeId: string, url: string) => {calls.push(`block ${nativeId} ${url}`); return blocked;}};
  const controller = await createController(repository, api, bridge, error => errors.push(error), id => owned.has(id));
  try {
    const cardId = crypto.randomUUID(); owned.add(cardId);
    const nativeId = await controller.ensureEmbeddedTab(cardId, 'https://video.example/watch', {blockAutoplay: true});
    assert.deepEqual(calls, ['create about:blank', `bind ${nativeId}`, `block ${nativeId} https://video.example/watch`]);
    calls.length = 0;
    // A remounted (or session-restored) page keeps its tab; blocking is reasserted without a URL.
    assert.equal(await controller.ensureEmbeddedTab(cardId, 'https://video.example/watch', {blockAutoplay: true}), nativeId);
    assert.deepEqual(calls, [`block ${nativeId} `]);
    calls.length = 0;
    // Floating windows and conversations load directly.
    const floating = crypto.randomUUID(); owned.add(floating);
    const direct = await controller.ensureEmbeddedTab(floating, 'https://video.example/');
    assert.deepEqual(calls, ['create https://video.example/', `bind ${direct}`]);
    calls.length = 0;
    // A page that cannot be blocked is closed rather than left to autoplay.
    blocked = false;
    const failing = crypto.randomUUID(); owned.add(failing);
    await assert.rejects(controller.ensureEmbeddedTab(failing, 'https://video.example/other', {blockAutoplay: true}), /pause browser card media/);
    assert.deepEqual(calls.at(-1), `close native:${creates}`);
    assert.ok(!rows.some(row => row.id === failing));
    await controller.idle();
  } finally {
    controller.dispose(); await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('address suggestions prioritize explicit URLs and always offer Google search', () => {
  const rows = addressResults('example.com/path', [
    {kind: 'history', title: 'Duplicate', url: 'https://example.com/path'},
    {kind: 'history', title: 'Earlier visit', url: 'https://example.com/earlier'},
    {kind: 'search', title: 'Other provider', url: 'https://search.example/?q=test'},
  ]);
  assert.equal(rows[0].kind, 'url');
  assert.equal(rows[0].url, 'https://example.com/path');
  assert.equal(rows[1].url, 'https://www.google.com/search?q=example.com%2Fpath');
  assert.deepEqual(rows.map(row => row.kind), ['url', 'search', 'history']);
  assert.equal(addressResults('how to make coffee', [])[0].url, 'https://www.google.com/search?q=how%20to%20make%20coffee');
  assert.equal(addressResults('http://localhost:8000/a', [])[0].kind, 'url');
  assert.equal(addressResults('https://example.com/?q=two words', [])[0].kind, 'url');
});

test('address suggestions expose recent searches, deduplicate and reject unsafe history', () => {
  const history = {kind: 'history' as const, title: 'Search', url: 'https://www.google.com/search?q=coffee+beans'};
  const rows = addressResults('', [history, history, {kind: 'history', title: 'Unsafe', url: 'javascript:alert(1)'}]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'coffee beans');
  assert.match(rows[0].detail, /^Recent search/);
  assert.equal(addressResults('javascript:alert(1)', [])[0].kind, 'search');
  assert.deepEqual(addressResults('   ', []), []);
});

test('v3 profiles migrate losslessly and folders preserve membership through metadata updates and reopen', async () => {
  const disk = persistence(), home = workspace('Folders');
  const rows = ['First', 'Second', 'Third'].map((title, index) => ({id: crypto.randomUUID(), workspaceId: home.id, title, url: 'about:blank', position: String(index)}));
  const migrated = migrateSnapshot({version: 3, revision: 9, workspaces: [home], tabs: rows, preferences: []});
  assert.equal(migrated.version, 9); assert.deepEqual(migrated.tabs, rows); assert.deepEqual(migrated.folders, []);
  await disk.storage.write(migrated);
  const repo = await openRepository(disk.storage), folder = crypto.randomUUID();
  await repo.client.dispatch('createFolder', {id: folder, workspaceId: home.id, tabIds: [rows[0].id, rows[2].id], name: 'Reading'});
  await repo.client.dispatch('putTabs', [{...repo.snapshot().tabs.find(row => row.id === rows[0].id)!, title: 'Updated title'}]);
  await repo.client.dispatch('updateFolder', {id: folder, name: 'Research', collapsed: 1});
  assert.deepEqual(repo.snapshot().folderTabs.map(row => row.id).sort(), [rows[0].id, rows[2].id].sort());
  const expected = repo.snapshot(); await repo.close();
  const reopened = await openRepository(disk.storage); assert.deepEqual(reopened.snapshot(), expected); await reopened.close();
});

test('folder moves validate destinations, preserve concurrent edits, and move whole folders across workspaces', async () => {
  const disk = persistence(), left = await openRepository(disk.storage), right = await openRepository(disk.storage);
  const home = workspace('Home'), other = workspace('Other'), folder = crypto.randomUUID();
  await left.client.dispatch('putWorkspace', home); await left.client.dispatch('putWorkspace', other);
  const rows = ['A', 'B', 'C'].map((title, index) => ({id: crypto.randomUUID(), workspaceId: home.id, title, url: 'about:blank', position: String(index)}));
  await left.client.dispatch('putTabs', rows);
  await left.client.dispatch('createFolder', {id: folder, workspaceId: home.id, tabIds: [rows[0].id], name: 'Folder'});
  await right.client.dispatch('putTabs', [{...rows[1], title: 'Concurrent update'}]);
  await left.client.dispatch('moveSidebarItems', {ids: [rows[1].id, rows[2].id], workspaceId: home.id, folderId: folder, beforeId: rows[0].id});
  assert.deepEqual(left.snapshot().tabs.map(row => row.id), [rows[1].id, rows[2].id, rows[0].id]);
  assert.equal(left.snapshot().tabs[0].title, 'Concurrent update');
  const before = left.snapshot();
  await assert.rejects(left.client.dispatch('moveSidebarItems', {ids: [folder], workspaceId: home.id, folderId: folder, beforeId: null}), /nested/);
  await assert.rejects(left.client.dispatch('moveSidebarItems', {ids: [rows[0].id], workspaceId: other.id, folderId: folder, beforeId: null}), /Destination/);
  assert.deepEqual(left.snapshot(), before);
  await left.client.dispatch('moveSidebarItems', {ids: [rows[2].id], workspaceId: home.id, folderId: null, beforeId: folder});
  assert.equal(left.snapshot().folderTabs.some(row => row.id === rows[2].id), false);
  await left.client.dispatch('moveSidebarItems', {ids: [folder], workspaceId: other.id, folderId: null, beforeId: null});
  assert.equal(left.snapshot().folders[0].workspaceId, other.id);
  assert.deepEqual(left.snapshot().tabs.filter(row => row.workspaceId === other.id).map(row => row.id), [rows[1].id, rows[0].id]);
  await left.client.dispatch('removeTabs', [rows[0].id]);
  assert.equal(left.snapshot().folderTabs.some(row => row.id === rows[0].id), false);
  await left.client.dispatch('removeWorkspace', {id: other.id, targetId: home.id});
  assert.equal(left.snapshot().folders[0].workspaceId, home.id);
  assert.ok(left.snapshot().tabs.every(row => row.workspaceId === home.id));
  await left.close(); await right.close();
});

test('failed grouping leaves tabs, folder membership and published state intact', async () => {
  const disk = persistence(), repo = await openRepository(disk.storage), home = workspace('Home');
  await repo.client.dispatch('putWorkspace', home);
  const row = {id: crypto.randomUUID(), workspaceId: home.id, title: 'A', url: 'about:blank', position: '1'};
  await repo.client.dispatch('putTabs', [row]);
  const before = repo.snapshot();
  await assert.rejects(repo.client.dispatch('createFolder', {id: crypto.randomUUID(), workspaceId: home.id, tabIds: [crypto.randomUUID()], name: 'Stale'}));
  assert.deepEqual(repo.snapshot(), before);
  disk.fail();
  await assert.rejects(repo.client.dispatch('createFolder', {id: crypto.randomUUID(), workspaceId: home.id, tabIds: [row.id], name: 'Unsaved'}), /Disk full/);
  assert.deepEqual(repo.snapshot(), before); await repo.close();
});

test('removing a folder keeps its tabs in place, includes concurrent additions, and rolls back failed saves', async () => {
  const disk = persistence(), repo = await openRepository(disk.storage), other = await openRepository(disk.storage);
  const home = workspace('Home'), folder = crypto.randomUUID();
  await repo.client.dispatch('putWorkspace', home);
  const rows = ['Before', 'First', 'Second', 'After'].map((title, i) => ({id: crypto.randomUUID(), workspaceId: home.id, title, url: 'about:blank', position: String(i)}));
  await repo.client.dispatch('putTabs', rows);
  await repo.client.dispatch('createFolder', {id: folder, workspaceId: home.id, tabIds: [rows[1].id, rows[2].id], name: 'Folder'});
  const before = repo.snapshot();
  await assert.rejects(repo.client.dispatch('removeFolder', {id: folder, onlyIfEmpty: true}), /still open/);
  assert.deepEqual(repo.snapshot(), before);
  await other.client.dispatch('moveSidebarItems', {ids: [rows[3].id], workspaceId: home.id, folderId: folder, beforeId: null});
  await repo.client.dispatch('removeFolder', {id: folder});
  assert.deepEqual(repo.snapshot().tabs.map(row => row.id), rows.map(row => row.id));
  assert.deepEqual(repo.snapshot().folders, []); assert.deepEqual(repo.snapshot().folderTabs, []);
  await repo.client.dispatch('createFolder', {id: folder, workspaceId: home.id, tabIds: [rows[0].id], name: 'Again'});
  const saved = repo.snapshot(); disk.fail();
  await assert.rejects(repo.client.dispatch('removeFolder', {id: folder}), /Disk full/);
  assert.deepEqual(repo.snapshot(), saved);
  await repo.close(); await other.close();
});

test('removing a folder with close tabs closes native and internal tabs without affecting other tabs', async () => {
  await withCloseFixture(async f => {
    const folder = crypto.randomUUID(), internal = crypto.randomUUID();
    await f.repository.client.dispatch('putTabs', [{id: internal, workspaceId: f.home, url: 'hydra-whiteboard://' + crypto.randomUUID(), title: 'Agent', position: '99'}]);
    await f.repository.client.dispatch('createFolder', {id: folder, workspaceId: f.home, tabIds: [f.ids[0], internal], name: 'Close these'});
    await f.controller.removeFolder(folder, true);
    assert.equal(f.repository.snapshot().folders.length, 0);
    assert.equal(f.repository.snapshot().folderTabs.length, 0);
    assert.ok(!f.repository.snapshot().tabs.some(tab => [f.ids[0], internal].includes(tab.id)));
    assert.ok(f.repository.snapshot().tabs.some(tab => tab.id === f.ids[1]));
    assert.ok(!f.controller.state().native.some(tab => tab.id === f.ids[0]));
  });
});

test('cancelled native closure keeps the folder and its still-open tabs', async () => {
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {getItem: () => null, setItem: () => {}}});
  const repo = await openRepository(persistence().storage), home = workspace('Home'), folder = crypto.randomUUID(), id = crypto.randomUUID();
  await repo.client.dispatch('putWorkspace', home);
  const tab = {id, workspaceId: home.id, title: 'Unsaved page', url: 'https://example.com', position: '1'};
  await repo.client.dispatch('putTabs', [tab]);
  await repo.client.dispatch('createFolder', {id: folder, workspaceId: home.id, tabIds: [id], name: 'Unsaved'});
  const native = {id, nativeId: '1:1', local: true, active: true, url: tab.url, title: tab.title};
  const api: BrowserApi = {changes: new EventTarget(), tabs: {list: () => [{id: '1:1', isActive: true}], create: async () => ({id: '1:1'}), activate: async () => {}, close: async () => {}, navigate: async () => {}}};
  let controller: Awaited<ReturnType<typeof createController>> | undefined;
  try {
    controller = await createController(repo, api, {snapshot: async () => [native], bind: async () => true, activate: async () => true}, () => {});
    await assert.rejects(controller.removeFolder(folder, true), /still open/);
    assert.equal(repo.snapshot().folders[0].id, folder);
    assert.equal(repo.snapshot().folderTabs[0].id, id);
    assert.equal(repo.snapshot().tabs[0].id, id);
  } finally {
    controller?.dispose(); await repo.close();
    if (previousStorage) Object.defineProperty(globalThis, 'sessionStorage', previousStorage);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('nested grouping, moving trees, cycle rejection and removal preserve hierarchy and order', async () => {
  const disk = persistence(), repo = await openRepository(disk.storage), home = workspace('Home'), other = workspace('Other');
  await repo.client.dispatch('putWorkspace', home); await repo.client.dispatch('putWorkspace', other);
  const rows = ['A', 'B', 'C', 'D'].map((title, index) => ({id: crypto.randomUUID(), workspaceId: home.id, title, url: 'about:blank', position: String(index)}));
  await repo.client.dispatch('putTabs', rows);
  const outer = crypto.randomUUID(), inner = crypto.randomUUID(), deepest = crypto.randomUUID();
  await repo.client.dispatch('createFolder', {id: outer, workspaceId: home.id, tabIds: rows.slice(0, 3).map(row => row.id), name: 'Outer'});
  await repo.client.dispatch('createFolder', {id: inner, workspaceId: home.id, tabIds: rows.slice(0, 2).map(row => row.id), name: 'Inner'});
  await repo.client.dispatch('createFolder', {id: deepest, workspaceId: home.id, tabIds: [], parentId: inner, name: 'Deepest'});
  const parent = (id: string) => repo.snapshot().folderTabs.find(row => row.id === id)?.folderId;
  assert.equal(parent(inner), outer); assert.equal(parent(deepest), inner);
  assert.equal(parent(rows[0].id), inner); assert.equal(parent(rows[2].id), outer);
  const before = repo.snapshot();
  await assert.rejects(repo.client.dispatch('moveSidebarItems', {ids: [outer], workspaceId: home.id, folderId: deepest, beforeId: null}), /descendants/);
  assert.deepEqual(repo.snapshot(), before);
  await repo.client.dispatch('moveSidebarItems', {ids: [rows[3].id], workspaceId: home.id, folderId: deepest, beforeId: null});
  await repo.client.dispatch('moveSidebarItems', {ids: [outer, inner], workspaceId: other.id, folderId: null, beforeId: null});
  assert.ok(repo.snapshot().folders.every(row => row.workspaceId === other.id));
  assert.ok(repo.snapshot().tabs.every(row => row.workspaceId === other.id));
  assert.equal(parent(inner), outer); assert.equal(parent(deepest), inner);
  await repo.client.dispatch('removeFolder', {id: inner});
  assert.equal(parent(deepest), outer); assert.equal(parent(rows[0].id), outer);
  assert.equal(parent(rows[3].id), deepest);
  const reopened = await openRepository(disk.storage); assert.deepEqual(reopened.snapshot(), repo.snapshot());
  await reopened.close(); await repo.close();
});

test('grouping folders avoids duplicate descendants and supports moving nested folders back to root', async () => {
  const repo = await openRepository(persistence().storage), home = workspace('Home');
  await repo.client.dispatch('putWorkspace', home);
  const first = crypto.randomUUID(), second = crypto.randomUUID(), group = crypto.randomUUID(), child = crypto.randomUUID();
  for (const id of [first, second]) await repo.client.dispatch('createFolder', {id, workspaceId: home.id, tabIds: [], name: id});
  await repo.client.dispatch('createFolder', {id: child, workspaceId: home.id, tabIds: [], parentId: first, name: 'Child'});
  await repo.client.dispatch('createFolder', {id: group, workspaceId: home.id, tabIds: [first, child, second], name: 'Group'});
  assert.deepEqual(repo.snapshot().folderTabs.filter(row => row.folderId === group).map(row => row.id).sort(), [first, second].sort());
  await repo.client.dispatch('moveSidebarItems', {ids: [first], workspaceId: home.id, folderId: second, beforeId: null});
  assert.equal(repo.snapshot().folderTabs.find(row => row.id === first)?.folderId, second);
  await repo.client.dispatch('moveSidebarItems', {ids: [first], workspaceId: home.id, folderId: null, beforeId: group});
  assert.equal(repo.snapshot().folderTabs.some(row => row.id === first), false);
  assert.equal(repo.snapshot().folderTabs.find(row => row.id === child)?.folderId, first);
  await repo.client.dispatch('removeFolder', {id: first, onlyIfEmpty: true});
  assert.ok(!repo.snapshot().folders.some(row => [first, child].includes(row.id)));
  assert.ok(!repo.snapshot().folderTabs.some(row => [first, child].includes(row.id)));
  await repo.close();
});

test('closing a parent folder closes descendant tabs and removes all nested folders', async () => {
  await withCloseFixture(async f => {
    const outer = crypto.randomUUID(), inner = crypto.randomUUID();
    await f.repository.client.dispatch('createFolder', {id: outer, workspaceId: f.home, tabIds: [f.ids[0], f.ids[1]], name: 'Outer'});
    await f.repository.client.dispatch('createFolder', {id: inner, workspaceId: f.home, tabIds: [f.ids[0]], name: 'Inner'});
    await f.controller.removeFolder(outer, true);
    assert.equal(f.repository.snapshot().folders.length, 0);
    assert.equal(f.repository.snapshot().folderTabs.length, 0);
    assert.ok(!f.repository.snapshot().tabs.some(row => [f.ids[0], f.ids[1]].includes(row.id)));
  });
});

test('context moves append native, whiteboard and agent tabs and select them in the destination', async () => {
  await withCloseFixture(async f => {
    const board = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Board');
    const agent = await f.controller.createTab(`chrome://hydra-agent/${crypto.randomUUID()}`, 'Agent');
    const folder = await f.controller.createFolder([board.id, agent.id]);
    for (const id of [f.ids[1], board.id, agent.id]) {
      await f.controller.selectWorkspace(f.home);
      await f.controller.moveItemsToWorkspace([id], f.other);
      const state = f.repository.snapshot();
      assert.equal(f.controller.state().workspaceId, f.other);
      assert.equal(f.controller.state().selectedId, id);
      assert.equal(state.tabs.filter(tab => tab.workspaceId === f.other).at(-1)?.id, id);
      assert.ok(!state.folderTabs.some(row => row.id === id));
    }
    assert.ok(f.repository.snapshot().folders.some(row => row.id === folder && row.workspaceId === f.home));
    await f.restart();
    assert.equal(f.controller.state().selectedId, agent.id);
    assert.equal(f.controller.state().workspaceId, f.other);
  }, {createNative: true});
});

test('context moves transfer all selected tabs in order and retain the context tab after restart', async () => {
  await withCloseFixture(async f => {
    const ids = [f.ids[0], f.ids[1]];
    await f.controller.moveItemsToWorkspace(ids, f.other, ids[0]);
    const state = f.repository.snapshot();
    assert.deepEqual(state.tabs.filter(tab => tab.workspaceId === f.other)
      .sort((a, b) => a.position.localeCompare(b.position)).slice(-2).map(tab => tab.id), ids);
    assert.equal(state.tabs.find(tab => tab.id === f.ids[2])?.workspaceId, f.home);
    assert.equal(f.controller.state().workspaceId, f.other);
    assert.equal(f.controller.state().selectedId, ids[0]);
    await f.restart();
    assert.ok(f.repository.snapshot().tabs.filter(tab => ids.includes(tab.id)).every(tab => tab.workspaceId === f.other));
    assert.equal(f.controller.state().selectedId, ids[0]);
  });
});

test('context folder moves retain descendants and selection, reveal the selected tab, and append at root', async () => {
  await withCloseFixture(async f => {
    const outer = await f.controller.createFolder([f.ids[0], f.ids[1]]);
    const inner = await f.controller.createFolder([f.ids[0]], outer);
    await f.controller.updateFolder(inner, {name: 'Nested', collapsed: 1});
    await f.controller.selectTab(f.ids[0]);
    const before = f.repository.snapshot();
    await f.controller.moveItemsToWorkspace([outer], f.other);
    const state = f.repository.snapshot();
    assert.equal(f.controller.state().workspaceId, f.other);
    assert.equal(f.controller.state().selectedId, f.ids[0]);
    assert.deepEqual(state.folderTabs, before.folderTabs);
    assert.equal(state.folders.find(row => row.id === inner)?.collapsed, 0);
    assert.equal(state.folders.find(row => row.id === inner)?.name, 'Nested');
    assert.ok(state.folders.every(row => row.workspaceId === f.other));
    assert.ok(state.tabs.filter(row => [f.ids[0], f.ids[1]].includes(row.id)).every(row => row.workspaceId === f.other));
    assert.ok(state.folders.find(row => row.id === outer)!.position > state.tabs.find(row => row.id === f.foreign)!.position);
    await f.controller.selectWorkspace(f.home);
    const empty = await f.controller.createFolder([]);
    await f.controller.moveItemsToWorkspace([empty], f.other);
    assert.equal(f.controller.state().selectedId, f.ids[0], 'retain destination selection when moving an unrelated folder');
    await f.restart();
    assert.deepEqual(f.repository.snapshot().folderTabs, before.folderTabs);
  });
});

test('moving a nested empty folder detaches it and handles an empty destination', async () => {
  await withCloseFixture(async f => {
    const outer = await f.controller.createFolder([]);
    const inner = await f.controller.createFolder([], outer);
    const destination = await f.controller.createWorkspace('Empty');
    await f.controller.selectWorkspace(f.home);
    await f.controller.moveItemsToWorkspace([inner], destination.id);
    assert.equal(f.controller.state().workspaceId, destination.id);
    assert.equal(f.controller.state().selectedId, '');
    const state = f.repository.snapshot();
    assert.equal(state.folders.find(row => row.id === inner)?.workspaceId, destination.id);
    assert.equal(state.folders.find(row => row.id === outer)?.workspaceId, f.home);
    assert.ok(!state.folderTabs.some(row => row.id === inner));
    await f.controller.moveItemsToWorkspace([inner], destination.id);
    assert.deepEqual(f.repository.snapshot(), state, 'current workspace is a no-op');
  });
});

test('subtabs persist, reject invalid parents, and move with a parent inside a folder', async () => {
  const disk = persistence(), repository = await openRepository(disk.storage);
  const home = workspace('Home'), other = workspace('Other');
  await repository.client.dispatch('putWorkspace', home);
  await repository.client.dispatch('putWorkspace', other);
  const parent = {id: crypto.randomUUID(), workspaceId: home.id, url: `hydra-whiteboard://${crypto.randomUUID()}`, title: 'Board', position: '1'};
  const child = {id: crypto.randomUUID(), workspaceId: home.id, url: 'https://example.com/', title: 'Research', position: '2', parentTabId: parent.id};
  await repository.client.dispatch('putTabs', [parent, child]);
  for (const invalid of [{...child, parentTabId: child.id}, {...child, parentTabId: crypto.randomUUID()}, {...child, workspaceId: other.id}, {...parent, parentTabId: child.id}]) {
    await assert.rejects(repository.client.dispatch('putTabs', [invalid]), /parent/);
  }
  await assert.rejects(repository.client.dispatch('createFolder', {id: crypto.randomUUID(), workspaceId: home.id, tabIds: [child.id], name: 'Invalid'}), /parent/);
  const folder = crypto.randomUUID();
  await repository.client.dispatch('createFolder', {id: folder, workspaceId: home.id, tabIds: [parent.id], name: 'Project'});
  await repository.client.dispatch('moveSidebarItems', {ids: [folder], workspaceId: other.id, folderId: null, beforeId: null});
  assert.ok(repository.snapshot().tabs.every(tab => tab.workspaceId === other.id));
  await repository.close();
  const restored = await openRepository(disk.storage);
  assert.equal(restored.snapshot().tabs.find(tab => tab.id === child.id)?.parentTabId, parent.id);
  await restored.client.dispatch('removeTabs', [parent.id]);
  assert.equal(restored.snapshot().tabs.find(tab => tab.id === child.id)?.parentTabId, null, 'external parent removal preserves live children as top-level tabs');
  await restored.close();
});

test('sidebar stack selection restores recent members while explicit selection stays direct', async () => {
  await withCloseFixture(async f => {
    const [parent, first, second, outside] = f.ids;
    const children = f.repository.snapshot().tabs.filter(tab => [first, second].includes(tab.id));
    await f.repository.client.dispatch('putTabs', children.map(tab => ({...tab, parentTabId: parent})));
    await f.controller.selectStack(parent);
    assert.equal(f.controller.state().selectedId, parent, 'no child history falls back to parent');
    await f.controller.selectTab(first);
    await f.controller.selectTab(second);
    await f.controller.selectTab(outside);
    await f.restart();
    await f.controller.selectStack(parent);
    assert.equal(f.controller.state().selectedId, second, 'latest child is restored across controller restart');
    await f.controller.selectStack(first);
    assert.equal(f.controller.state().selectedId, first, 'explicit sidebar child stays direct');
    await f.controller.selectTab(parent);
    await f.controller.selectTab(outside);
    await f.controller.selectStack(parent);
    assert.equal(f.controller.state().selectedId, parent, 'explicit Home selection is remembered');
    await f.controller.selectTab(first);
    await f.controller.selectTab(second);
    await f.controller.selectTab(outside);
    await f.repository.client.dispatch('putTabs', [{...children[1], parentTabId: null}]);
    await f.controller.selectStack(parent);
    assert.equal(f.controller.state().selectedId, first, 'moved child is excluded');
    await f.controller.closeTab(first);
    await f.controller.selectTab(outside);
    await f.controller.selectStack(parent);
    assert.equal(f.controller.state().selectedId, parent, 'closed child is excluded');
  });
});

test('closing a subtab selects the last focused remaining member of its stack', async () => {
  await withCloseFixture(async f => {
    const [parent, first, second, outside] = f.ids;
    const children = f.repository.snapshot().tabs.filter(tab => [first, second].includes(tab.id));
    await f.repository.client.dispatch('putTabs', children.map(tab => ({...tab, parentTabId: parent})));
    await f.controller.selectTab(outside);
    await f.controller.selectTab(second);
    await f.controller.selectTab(parent);
    await f.controller.selectTab(outside);
    await f.controller.selectTab(first);
    await f.controller.closeTab(first);
    assert.equal(f.controller.state().selectedId, parent, 'parent was the stack member focused most recently');
    const third = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Third', parent);
    await f.controller.selectTab(second);
    await f.controller.selectTab(third.id);
    await f.controller.closeTab(third.id);
    assert.equal(f.controller.state().selectedId, second, 'last focused sibling beats the parent');
  });
});

test('subtab selection survives restart and parent closure respects cancellation', async () => {
  await withCloseFixture(async fixture => {
    const {controller, repository, ids} = fixture;
    const child = repository.snapshot().tabs.find(tab => tab.id === ids[1])!;
    await repository.client.dispatch('putTabs', [{...child, parentTabId: ids[0]}]);
    await controller.selectTab(child.id);
    await fixture.restart();
    assert.equal(fixture.controller.state().selectedId, child.id);
    fixture.allowClose(false);
    await fixture.controller.closeTab(ids[0]);
    assert.ok(repository.snapshot().tabs.some(tab => tab.id === ids[0]));
    assert.equal(repository.snapshot().tabs.find(tab => tab.id === child.id)?.parentTabId, ids[0]);
    fixture.allowClose(true);
    await fixture.controller.closeTab(child.id);
    assert.equal(fixture.controller.state().selectedId, ids[0]);
    const board = await fixture.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Board', ids[0]);
    const agent = await fixture.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Agent', ids[0]);
    await fixture.controller.closeTab(ids[0]);
    assert.ok(repository.snapshot().tabs.every(tab => ![ids[0], board.id, agent.id].includes(tab.id)));
  });
});

test('version 4 profiles migrate to subtab-aware storage without losing folder state', () => {
  const work = workspace('Existing'), id = crypto.randomUUID();
  const migrated = migrateSnapshot({version: 4, revision: 3, workspaces: [work], preferences: [],
    tabs: [{id, workspaceId: work.id, title: 'Tab', url: 'about:blank', position: '1'}],
    folders: [], folderTabs: []});
  assert.equal(migrated.version, 9);
  assert.equal(migrated.tabs[0].id, id);
  assert.equal(migrated.tabs[0].parentTabId ?? null, null);
});

test('promoting a subtab atomically replaces the parent and retains folder, selection and sibling order', async () => {
  await withCloseFixture(async f => {
    const parentId = f.ids[0];
    const folderId = await f.controller.createFolder([parentId]);
    const first = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'First', parentId);
    const second = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Second', parentId);
    const oldPosition = f.repository.snapshot().tabs.find(tab => tab.id === parentId)!.position;
    await f.controller.promoteSubtab(second.id, parentId);
    const state = f.repository.snapshot();
    assert.equal(state.tabs.find(tab => tab.id === second.id)?.parentTabId, null);
    assert.equal(state.tabs.find(tab => tab.id === second.id)?.position, oldPosition);
    assert.deepEqual(state.tabs.filter(tab => tab.parentTabId === second.id).map(tab => tab.id), [parentId, first.id]);
    assert.deepEqual(state.folderTabs.filter(row => row.folderId === folderId).map(row => row.id), [second.id]);
    assert.equal(f.controller.state().selectedId, second.id);
    await assert.rejects(f.repository.client.dispatch('promoteSubtab', {id: first.id, parentId}), /relationship changed/);
    await assert.rejects(f.repository.client.dispatch('promoteSubtab', {id: f.foreign, parentId: second.id}), /relationship changed/);
    await f.restart();
    assert.equal(f.repository.snapshot().tabs.find(tab => tab.id === parentId)?.parentTabId, second.id);
    assert.equal(f.controller.state().selectedId, second.id);
    await f.controller.promoteSubtab(parentId, second.id);
    assert.equal(f.repository.snapshot().tabs.find(tab => tab.id === parentId)?.parentTabId, null);
    assert.equal(f.repository.snapshot().folderTabs.find(row => row.id === parentId)?.folderId, folderId);
  });
});

test('page-opened native tabs join their source group without changing background selection', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const disk = persistence(), repository = await openRepository(disk.storage);
  const home = workspace('Home'), other = workspace('Other');
  await repository.client.dispatch('putWorkspace', home);
  await repository.client.dispatch('putWorkspace', other);
  const parent = {id: crypto.randomUUID(), workspaceId: home.id, url: 'https://example.com/', title: 'Source', position: '1'};
  const foreign = {...parent, id: crypto.randomUUID(), workspaceId: other.id, position: '2'};
  await repository.client.dispatch('putTabs', [parent, foreign]);
  const native = (id: string, active = false, sourceTabId?: string): NativeTab => ({id, nativeId: id, local: true, active, sourceTabId, url: 'https://example.com/link', title: 'Link'});
  let rows = [native(parent.id, true), native(foreign.id)];
  const errors: unknown[] = [];
  const api: BrowserApi = {changes: new EventTarget(), tabs: {
    list: () => rows.map(row => ({id: row.nativeId, isActive: row.active})),
    create: async () => {throw new Error('Unexpected create');},
    activate: async id => {rows.forEach(row => {row.active = row.id === id;});},
    close: async () => {}, navigate: async () => {},
  }};
  const bridge = {snapshot: async () => structuredClone(rows), bind: async () => true, activate: async () => true};
  const controller = await createController(repository, api, bridge, error => errors.push(error));
  try {
    const child = crypto.randomUUID(), grandchild = crypto.randomUUID(), unrelated = crypto.randomUUID(), foreignChild = crypto.randomUUID();
    // Reverse source order exercises several page opens within a single native snapshot.
    rows.push(native(grandchild, false, child), native(child, false, parent.id), native(unrelated), native(foreignChild, false, foreign.id));
    await controller.reconcile();
    let state = repository.snapshot();
    assert.equal(controller.state().selectedId, parent.id, 'background links retain focus');
    assert.equal(state.tabs.find(tab => tab.id === child)?.parentTabId, parent.id);
    assert.equal(state.tabs.find(tab => tab.id === grandchild)?.parentTabId, parent.id);
    assert.equal(state.tabs.find(tab => tab.id === unrelated)?.parentTabId, null, 'tabs without a page source stay top-level');
    assert.equal(state.tabs.find(tab => tab.id === foreignChild)?.workspaceId, other.id, 'source workspace wins over current selection');
    assert.equal(state.tabs.find(tab => tab.id === foreignChild)?.parentTabId, foreign.id);
    rows.forEach(row => {row.active = row.id === child;});
    await controller.reconcile();
    assert.equal(controller.state().selectedId, child, 'foreground links select their new subtab');
    await controller.promoteSubtab(child, parent.id);
    await controller.reconcile();
    assert.equal(repository.snapshot().tabs.find(tab => tab.id === child)?.parentTabId, null, 'source metadata never overwrites an existing relationship');
    await controller.splitTab(child);
    const openerPane = repository.snapshot().tabs.find(tab => tab.id === grandchild)?.pane;
    const later = crypto.randomUUID(); rows.push(native(later, false, grandchild));
    await controller.reconcile();
    state = repository.snapshot();
    assert.equal(state.tabs.find(tab => tab.id === later)?.parentTabId, child, 'links follow the current parent after promotion');
    assert.equal(state.tabs.find(tab => tab.id === later)?.pane, openerPane, 'rightmost background opener stays in its pane');
    const fromLeft = crypto.randomUUID(); rows.push(native(fromLeft, false, child));
    await controller.reconcile();
    assert.equal(repository.snapshot().tabs.find(tab => tab.id === fromLeft)?.pane, openerPane, 'left opener routes right independently of focus');
    assert.equal(controller.state().selectedId, child, 'background pane opens retain focus');
    const reopened = await openRepository(disk.storage);
    assert.equal(reopened.snapshot().tabs.find(tab => tab.id === later)?.parentTabId, child);
    await reopened.close();
    assert.deepEqual(errors, []);
  } finally {
    controller.dispose(); await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('subtabs can move to sidebar, nested folders and another parent atomically', async () => {
  await withCloseFixture(async f => {
    const parent = f.ids[0], target = f.ids[1];
    const child = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Movable', parent);
    const outer = await f.controller.createFolder([]);
    const inner = await f.controller.createFolder([], outer);
    await f.controller.placeTab({id: child.id, parentTabId: null, folderId: inner, beforeId: null});
    assert.equal(f.repository.snapshot().tabs.find(t => t.id === child.id)?.parentTabId, null);
    assert.equal(f.repository.snapshot().folderTabs.find(t => t.id === child.id)?.folderId, inner);
    assert.equal(f.controller.state().selectedId, child.id);
    await f.controller.placeTab({id: child.id, parentTabId: target, folderId: null, beforeId: null});
    assert.equal(f.repository.snapshot().tabs.find(t => t.id === child.id)?.parentTabId, target);
    assert.ok(!f.repository.snapshot().folderTabs.some(t => t.id === child.id));
    const before = f.repository.snapshot();
    for (const input of [
      {id: child.id, parentTabId: child.id, folderId: null, beforeId: null},
      {id: child.id, parentTabId: f.foreign, folderId: null, beforeId: null},
      {id: child.id, parentTabId: null, folderId: crypto.randomUUID(), beforeId: null},
      {id: child.id, parentTabId: null, folderId: null, beforeId: crypto.randomUUID()},
    ]) await assert.rejects(f.repository.client.dispatch('placeTab', input));
    assert.deepEqual(f.repository.snapshot(), before, 'invalid drops leave hierarchy unchanged');
    await f.controller.placeTab({id: child.id, parentTabId: null, folderId: null, beforeId: parent});
    const state = f.repository.snapshot();
    assert.equal(state.tabs.find(t => t.id === child.id)?.parentTabId, null);
    assert.ok(state.tabs.find(t => t.id === child.id)!.position < state.tabs.find(t => t.id === parent)!.position);
    await f.restart();
    assert.equal(f.controller.state().selectedId, child.id);
    assert.equal(f.repository.snapshot().tabs.find(t => t.id === child.id)?.parentTabId, null);
  });
});

test('shared moves reorder children, merge groups flat and preserve folder trees', async () => {
  await withCloseFixture(async f => {
    const parent=f.ids[0],target=f.ids[1];
    const first=await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`,'First',parent);
    const second=await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`,'Second',parent);
    const workspaceId=f.repository.snapshot().tabs.find(t=>t.id===parent)!.workspaceId;
    const move=(ids:string[],containerId:string|null,beforeId:string|null=null)=>f.controller.moveItems({kind:'move',ids,workspaceId,containerId,beforeId});
    const children=(id:string)=>f.repository.snapshot().tabs.filter(t=>t.parentTabId===id).map(t=>t.id);
    await move([second.id],parent,first.id);
    assert.deepEqual(children(parent),[second.id,first.id]);
    await move([parent],target);
    assert.deepEqual(children(target),[parent,second.id,first.id]);
    assert.deepEqual(children(parent),[], 'merging groups never creates nested tab parents');
    const folder=await f.controller.createFolder([]);
    await move([target],folder);
    assert.equal(f.repository.snapshot().folderTabs.find(t=>t.id===target)?.folderId,folder);
    assert.deepEqual(children(target),[parent,second.id,first.id]);
    const snapshot=f.repository.snapshot();
    for(const ids of [[folder],[target]]) await assert.rejects(f.repository.client.dispatch('moveItems',{kind:'move',ids,workspaceId,containerId:parent,beforeId:null}));
    assert.deepEqual(f.repository.snapshot(),snapshot,'invalid moves are atomic');
    await f.restart();
    assert.deepEqual(children(target),[parent,second.id,first.id]);
  });
});

test('shared move preview matches persistence without mutating its input', async () => {
  const {planMove}=await import('../ui/move-plan');
  await withCloseFixture(async f => {
    const parent=f.ids[0];
    const child=await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`,'Child',parent);
    const before=f.repository.snapshot(),copy=structuredClone(before);
    const intent={kind:'move' as const,ids:[child.id],workspaceId:before.tabs.find(t=>t.id===parent)!.workspaceId,containerId:null,beforeId:parent};
    const preview=planMove(before,intent);
    assert.deepEqual(before,copy);
    await f.controller.moveItems(intent);
    const persisted=f.repository.snapshot();
    assert.deepEqual([...preview.tabs].sort((a,b)=>a.id.localeCompare(b.id)),[...persisted.tabs].sort((a,b)=>a.id.localeCompare(b.id)));
    assert.deepEqual(preview.folderTabs,persisted.folderTabs);
  });
});

test('failed shared moves roll back every membership and position change', async () => {
  const disk=persistence(),repo=await openRepository(disk.storage),home=workspace('Home');
  await repo.client.dispatch('putWorkspace',home);
  const rows=['A','B'].map((title,i)=>({id:crypto.randomUUID(),workspaceId:home.id,title,url:'about:blank',position:String(i)}));
  await repo.client.dispatch('putTabs',rows);
  const before=repo.snapshot();disk.fail();
  await assert.rejects(repo.client.dispatch('moveItems',{kind:'move',ids:[rows[1].id],workspaceId:home.id,containerId:rows[0].id,beforeId:null}),/Disk full/);
  assert.deepEqual(repo.snapshot(),before);
  await repo.close();
});

test('sidebar sections: new tabs are temporary, whiteboards permanent, and drops choose a section', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  const disk = persistence(), repository = await openRepository(disk.storage);
  const home = workspace('Home'), other = workspace('Other');
  await repository.client.dispatch('putWorkspace', home);
  await repository.client.dispatch('putWorkspace', other);
  const legacy = {id: crypto.randomUUID(), workspaceId: home.id, url: 'https://kept.example/', title: 'Legacy', position: '0000000000000512'};
  const elsewhere = {id: crypto.randomUUID(), workspaceId: other.id, url: 'https://other.example/', title: 'Other', position: '1', temporary: 1};
  await repository.client.dispatch('putTabs', [legacy, elsewhere]);
  const rows: NativeTab[] = [];
  const closed: string[] = [];
  const api: BrowserApi = {changes: new EventTarget(), tabs: {
    list: () => rows.map(row => ({id: row.nativeId, isActive: row.active})),
    create: async url => {const id = `native-${rows.length}`; rows.push({id, nativeId: id, local: true, active: false, url: url || '', title: ''}); return {id};},
    activate: async id => {rows.forEach(row => {row.active = row.nativeId === id;});},
    close: async id => {closed.push(id); rows.splice(rows.findIndex(row => row.nativeId === id), 1);},
    navigate: async () => {},
  }};
  const bridge = {snapshot: async () => structuredClone(rows), activate: async () => true,
    bind: async (nativeId: string, id: string) => {const row = rows.find(row => row.nativeId === nativeId)!; row.id = id; return true;}};
  const errors: unknown[] = [];
  const controller = await createController(repository, api, bridge, error => errors.push(error));
  const tab = (id: string) => repository.snapshot().tabs.find(row => row.id === id)!;
  try {
    await controller.selectWorkspace(home.id);
    const page = await controller.createTab('https://page.example/', 'Page');
    const board = await controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Whiteboard', null, {permanent: true});
    const child = await controller.createTab('https://child.example/', 'Child', board.id);
    const linked = crypto.randomUUID();
    rows.push({id: linked, nativeId: linked, local: true, active: false, url: 'https://linked.example/', title: 'Linked'});
    await controller.reconcile();
    assert.equal(tab(page.id).temporary, 1, 'new tabs open in the temporary section');
    assert.equal(tab(board.id).temporary, 0, 'new whiteboards open in the permanent section');
    assert.equal(tab(child.id).temporary, 0, 'subtabs share their parent section');
    assert.equal(tab(linked).temporary, 1, 'native tabs without a source are temporary');
    assert.equal(tab(legacy.id).temporary, null, 'existing tabs stay permanent');

    // Dragging into the permanent section keeps the tab; the planner and server agree.
    await controller.moveItems({kind: 'move', ids: [page.id], workspaceId: home.id, containerId: null, beforeId: legacy.id, temporary: false});
    assert.equal(tab(page.id).temporary, 0);
    assert.ok(tab(page.id).position < tab(legacy.id).position, 'drops keep their position within the section');
    await controller.moveItems({kind: 'move', ids: [board.id], workspaceId: home.id, containerId: null, beforeId: null, temporary: true});
    assert.equal(tab(board.id).temporary, 1);
    assert.equal(tab(child.id).temporary, 1, 'subtabs follow a parent across the divider');
    const folder = await controller.createFolder([]);
    await assert.rejects(controller.moveItems({kind: 'move', ids: [folder], workspaceId: home.id, containerId: null, beforeId: null, temporary: true}), /permanent section/);
    await controller.moveItems({kind: 'move', ids: [linked], workspaceId: home.id, containerId: folder, beforeId: null});
    assert.equal(tab(linked).temporary, 0, 'folder contents are permanent');
    await controller.moveItems({kind: 'move', ids: [linked], workspaceId: home.id, containerId: null, beforeId: null});
    assert.equal(tab(linked).temporary, 0, 'moves without a section keep the current one');

    // Clear closes the workspace's temporary tabs with their subtabs and nothing else.
    await controller.clearTemporaryTabs();
    const remaining = repository.snapshot().tabs.map(row => row.id);
    assert.deepEqual(remaining.filter(id => [board.id, child.id].includes(id)), [], 'temporary tabs and subtabs close');
    assert.ok([page.id, legacy.id, linked, elsewhere.id].every(id => remaining.includes(id)), 'permanent and other-workspace tabs stay');
    assert.deepEqual(errors.map(String), ['Error: Folders stay in the permanent section'], 'only the rejected folder drop reports');
  } finally {
    controller.dispose();
    await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('grouping temporary tabs into a folder moves them to the permanent section', async () => {
  const {storage} = persistence(), repository = await openRepository(storage);
  const home = workspace('Home');
  await repository.client.dispatch('putWorkspace', home);
  const row = {id: crypto.randomUUID(), workspaceId: home.id, url: 'about:blank', title: 'Temp', position: '1', temporary: 1};
  await repository.client.dispatch('putTabs', [row]);
  await repository.client.dispatch('createFolder', {id: crypto.randomUUID(), workspaceId: home.id, tabIds: [row.id], name: 'Folder'});
  assert.equal(repository.snapshot().tabs[0].temporary, 0);
  await repository.close();
});

test('favorites: one list per workspace, planned like moves, and cleaned up on close', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  // Version 5 profiles gain an empty favorites list; shared version 6 favorites join a workspace.
  const legacy = migrateSnapshot({version: 5, revision: 2, workspaces: [], tabs: [], preferences: [], folders: [], folderTabs: []});
  assert.equal(legacy.version, 9); assert.deepEqual(legacy.favorites, []);
  const w1 = workspace('One'), w2 = workspace('Two');
  const shared = {id: crypto.randomUUID(), workspaceId: w2.id, url: 'https://shared.example/', title: 'Shared', position: '1'};
  const v6 = migrateSnapshot({version: 6, revision: 2, workspaces: [w1, w2], tabs: [shared], preferences: [], folders: [], folderTabs: [],
    favorites: [{id: shared.id, kind: 'tab', position: '1'}, {id: 'abcdefghijklmnopabcdefghijklmnop', kind: 'extension', position: '2'}]});
  assert.deepEqual(v6.favorites.map(row => [row.id, row.workspaceId]), [[shared.id, w2.id], [`${w1.id}/abcdefghijklmnopabcdefghijklmnop`, w1.id]]);
  const disk = persistence(), repository = await openRepository(disk.storage);
  const home = workspace('Home'), other = workspace('Other');
  await repository.client.dispatch('putWorkspace', home);
  await repository.client.dispatch('putWorkspace', other);
  const rows: NativeTab[] = [];
  const api: BrowserApi = {changes: new EventTarget(), tabs: {
    list: () => rows.map(row => ({id: row.nativeId, isActive: row.active})),
    create: async url => {const id = `native-${rows.length}`; rows.push({id, nativeId: id, local: true, active: false, url: url || '', title: ''}); return {id};},
    activate: async id => {rows.forEach(row => {row.active = row.nativeId === id;});},
    close: async id => {rows.splice(rows.findIndex(row => row.nativeId === id), 1);},
    navigate: async () => {},
  }};
  const bridge = {snapshot: async () => structuredClone(rows), activate: async () => true,
    bind: async (nativeId: string, id: string) => {const row = rows.find(row => row.nativeId === nativeId)!; row.id = id; return true;}};
  const errors: unknown[] = [];
  const controller = await createController(repository, api, bridge, error => errors.push(error));
  const favorites = () => repository.snapshot().favorites.map(row => row.id);
  try {
    await controller.selectWorkspace(home.id);
    const mail = await controller.createTab('https://mail.example/', 'Mail');
    const docs = await controller.createTab('https://docs.example/', 'Docs');
    const parent = await controller.createTab('https://parent.example/', 'Parent');
    await controller.createTab('https://child.example/', 'Child', parent.id);
    const folder = await controller.createFolder([docs.id]);

    const ext = 'abcdefghijklmnopabcdefghijklmnop';
    // Favoriting leaves folders and the temporary section; order follows beforeId within the workspace.
    await controller.moveItems({kind: 'favorite', id: mail.id, workspaceId: home.id, beforeId: null});
    await controller.moveItems({kind: 'favorite', id: docs.id, workspaceId: home.id, beforeId: mail.id});
    await controller.moveItems({kind: 'favorite', id: ext, workspaceId: home.id, extension: true, beforeId: null});
    assert.deepEqual(favorites(), [docs.id, mail.id, `${home.id}/${ext}`]);
    assert.ok(repository.snapshot().favorites.every(row => row.workspaceId === home.id));
    assert.equal(repository.snapshot().folderTabs.some(row => row.id === docs.id), false, 'favorites leave their folder');
    assert.equal(repository.snapshot().tabs.find(row => row.id === mail.id)!.temporary, 0);
    await assert.rejects(controller.moveItems({kind: 'favorite', id: parent.id, workspaceId: home.id, beforeId: null}), /subtabs/);
    await assert.rejects(controller.moveItems({kind: 'favorite', id: folder, workspaceId: home.id, beforeId: null}), /Folders/);

    // Another workspace has its own list; the same extension can be a favorite there too.
    await controller.moveItems({kind: 'favorite', id: ext, workspaceId: other.id, extension: true, beforeId: null});
    const listFor = (id: string) => repository.snapshot().favorites.filter(row => row.workspaceId === id).sort((a, b) => a.position.localeCompare(b.position)).map(row => row.id);
    assert.deepEqual(listFor(other.id), [`${other.id}/${ext}`]);
    assert.deepEqual(listFor(home.id), [docs.id, mail.id, `${home.id}/${ext}`], 'other workspaces keep their favorites');
    await controller.selectTab(mail.id);
    assert.equal(controller.state().workspaceId, home.id, 'a favorite tab belongs to its workspace');

    // Dragging a favorite into a workspace list removes it from favorites.
    await controller.moveItems({kind: 'move', ids: [mail.id], workspaceId: other.id, containerId: null, beforeId: null, temporary: false});
    assert.deepEqual(listFor(home.id), [docs.id, `${home.id}/${ext}`]);
    assert.equal(repository.snapshot().tabs.find(row => row.id === mail.id)!.workspaceId, other.id);
    await controller.moveItems({kind: 'unfavorite', id: `${home.id}/${ext}`});
    assert.deepEqual(listFor(home.id), [docs.id]);

    // Removing a workspace moves its favorite tabs to the destination's favorites.
    const spare = await controller.createWorkspace('Spare');
    const kept = await controller.createTab('https://kept.example/', 'Kept');
    await controller.moveItems({kind: 'favorite', id: kept.id, workspaceId: spare.id, beforeId: null});
    await controller.moveItems({kind: 'favorite', id: ext, workspaceId: spare.id, extension: true, beforeId: null});
    await controller.removeWorkspace(spare.id, home.id);
    assert.deepEqual(listFor(home.id), [docs.id, kept.id], 'tab favorites follow; extension favorites go');

    // Clear leaves favorites alone; closing a favorite tab removes the favorite.
    await controller.selectWorkspace(home.id);
    await controller.clearTemporaryTabs();
    assert.ok(repository.snapshot().tabs.some(row => row.id === docs.id), 'Clear keeps favorites');
    await controller.closeTab(docs.id);
    assert.deepEqual(listFor(home.id), [kept.id]);
    assert.deepEqual(errors.map(String), ['Error: Tabs with subtabs cannot be favorites', 'Error: Folders cannot be favorites']);
  } finally {
    controller.dispose();
    await repository.close();
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('dragging a pane divider resizes only its neighbours within minimum widths', async () => {
  const {paneFractions, paneOffsets, resizePanes} = await import('../ui/pane-sizes');
  const close = (actual: number[], expected: number[]) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${actual} ≈ ${expected}`));
  assert.deepEqual(paneFractions(undefined, 2), [0.5, 0.5]);
  assert.deepEqual(paneFractions([0.3, 0.7], 3), [1 / 3, 1 / 3, 1 / 3], 'a changed pane count resets to equal widths');
  close(resizePanes([0.5, 0.5], 0, 200, 1000), [0.7, 0.3]);
  close(resizePanes([0.5, 0.5], 0, 900, 1000), [0.76, 0.24]);
  close(resizePanes([0.5, 0.5], 0, -900, 1000), [0.24, 0.76]);
  close(resizePanes([0.25, 0.5, 0.25], 1, -100, 1000), [0.25, 0.4, 0.35]);
  close(resizePanes([0.5, 0.5], 0, 100, 400), [0.5, 0.5]);
  assert.deepEqual(resizePanes([0.5, 0.5], 1, 100, 1000), [0.5, 0.5], 'there is no divider after the last pane');
  close(paneOffsets([0.25, 0.4, 0.35]), [0, 0.25, 0.65]);
});

test('stack splits persist, route one pane right, and collapse empty panes after moves and closes', async () => {
  const {stackPanes, destinationPane} = await import('../ui/panes');
  await withCloseFixture(async f => {
    const parent = f.ids[0];
    const child = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Notes', parent);
    const last = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Details', parent);
    const grouped = () => stackPanes(f.repository.snapshot().tabs, parent).map(pane => pane.tabs.map(tab => tab.id));
    f.controller.focusNativeTab('1:0');
    assert.equal(f.controller.state().selectedId, parent, 'native focus replaces internal selection even when the native tab was already active');
    await f.controller.splitTab(child.id);
    assert.deepEqual(grouped(), [[child.id], [parent, last.id]]);
    assert.equal(destinationPane(f.repository.snapshot().tabs, child.id), 1);
    const local = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'From plus', child.id, {inSourcePane:true});
    assert.equal(local.pane, 0, 'explicit plus context keeps creation in the source pane');
    assert.equal(local.parentTabId, parent);
    await f.controller.closeTab(local.id);
    const opened = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Opened right', child.id);
    assert.equal(opened.parentTabId, parent);
    assert.equal(opened.pane, 1);
    await f.controller.splitTab(last.id);
    assert.deepEqual(grouped(), [[child.id], [last.id], [parent, opened.id]]);
    assert.equal(destinationPane(f.repository.snapshot().tabs, child.id), 1, 'immediate right, not rightmost');
    assert.equal(destinationPane(f.repository.snapshot().tabs, parent), 2, 'rightmost remains current');
    await f.controller.moveItems({kind:'pane', ids:[parent], parentId:parent, pane:0, beforeId:child.id});
    assert.deepEqual(grouped(), [[parent, child.id], [last.id], [opened.id]], 'home moves without its children');
    await f.controller.moveItems({kind:'pane', ids:[opened.id], parentId:parent, pane:0, beforeId:null});
    assert.deepEqual(grouped(), [[parent, child.id, opened.id], [last.id]], 'last tab leaving collapses its pane');
    await f.restart();
    assert.deepEqual(grouped(), [[parent, child.id, opened.id], [last.id]]);
    await f.controller.closeTab(last.id);
    assert.deepEqual(grouped(), [[parent, child.id, opened.id]]);
    await f.controller.promoteSubtab(child.id, parent);
    assert.deepEqual(stackPanes(f.repository.snapshot().tabs, child.id)[0].tabs.map(tab => tab.id), [parent, child.id, opened.id], 'promotion preserves pane order');
  });
});

test('pane drag preview matches commit and rejects stale destinations atomically', async () => {
  const {planMove} = await import('../ui/move-plan');
  await withCloseFixture(async f => {
    const parent=f.ids[0];
    const child=await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Notes', parent);
    await f.controller.splitTab(parent);
    const before=f.repository.snapshot(), copy=structuredClone(before);
    const intent={kind:'pane' as const, ids:[f.ids[1]], parentId:parent, pane:1, beforeId:child.id};
    const preview=planMove(before,intent);
    await f.controller.moveItems(intent);
    assert.deepEqual(before,copy);
    const sort=(tabs:typeof preview.tabs)=>[...tabs].sort((a,b)=>a.id.localeCompare(b.id));
    assert.deepEqual(sort(preview.tabs),sort(f.repository.snapshot().tabs));
    const unchanged=f.repository.snapshot();
    for(const invalid of [{...intent,pane:99},{...intent,beforeId:f.foreign}]) await assert.rejects(f.repository.client.dispatch('moveItems',invalid));
    assert.deepEqual(f.repository.snapshot(),unchanged);
  });
});


test('sidebar reordering preserves the home tab slot in a reordered pane', async () => {
  const {stackPanes} = await import('../ui/panes');
  await withCloseFixture(async f => {
    const parent = f.ids[0];
    const first = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'First', parent);
    const last = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Last', parent);
    await f.controller.moveItems({kind:'pane', ids:[first.id], parentId:parent, pane:0, beforeId:parent});
    await f.controller.moveItems({kind:'move', ids:[last.id], workspaceId:first.workspaceId, containerId:parent, beforeId:first.id});
    assert.deepEqual(stackPanes(f.repository.snapshot().tabs,parent)[0].tabs.map(tab=>tab.id), [last.id,parent,first.id]);
    assert.equal(f.repository.snapshot().tabs.find(tab=>tab.id===parent)?.parentTabId, null);
  });
});


test('split right isolates the chosen tab after its siblings and preserves neighboring panes', async () => {
  const {stackPanes} = await import('../ui/panes');
  await withCloseFixture(async f => {
    const parent = f.ids[0];
    const first = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'First', parent);
    const last = await f.controller.createTab(`hydra-whiteboard://${crypto.randomUUID()}`, 'Last', parent);
    await f.controller.splitTab(last.id, 'right');
    const panes = () => stackPanes(f.repository.snapshot().tabs,parent).map(pane=>pane.tabs.map(tab=>tab.id));
    assert.deepEqual(panes(), [[parent,first.id],[last.id]]);
    await f.controller.splitTab(parent, 'right');
    assert.deepEqual(panes(), [[first.id],[parent],[last.id]]);
    await f.restart();
    assert.deepEqual(panes(), [[first.id],[parent],[last.id]]);
  });
});

test('tab navigation reveals collapsed folder ancestors without reopening them on polling', async () => {
  await withCloseFixture(async f => {
    const [outside, target] = f.ids;
    const outer = await f.controller.createFolder([target]);
    const middle = await f.controller.createFolder([target], outer);
    const inner = await f.controller.createFolder([target], middle);
    const unrelated = await f.controller.createFolder([]);
    const collapsed = (id: string) => f.repository.snapshot().folders.find(folder => folder.id === id)!.collapsed;
    const collapse = async () => {
      for (const id of [outer, inner, unrelated]) await f.controller.updateFolder(id, {collapsed: 1});
    };
    const revealed = () => {
      for (const id of [outer, middle, inner]) assert.equal(collapsed(id), 0);
      assert.equal(collapsed(unrelated), 1);
    };
    await collapse();
    await f.controller.selectTab(target);
    revealed();
    await collapse();
    await f.controller.reconcile();
    assert.equal(collapsed(outer), 1, 'polling preserves manual collapse');
    await f.controller.selectTab(target);
    revealed();
    await f.controller.selectTab(outside);
    await collapse();
    f.activateNative(target);
    await f.controller.reconcile();
    revealed();
    await f.controller.selectTab(outside);
    await collapse();
    f.activateNative(target);
    f.controller.focusNativeTab('1:1');
    await f.controller.idle();
    revealed();
    const internal = await f.controller.createTab('hydra-whiteboard://' + crypto.randomUUID(), 'Internal');
    await f.controller.moveSidebarItems({ids: [internal.id], workspaceId: f.home, folderId: inner, beforeId: null});
    await f.controller.selectTab(outside);
    await collapse();
    await f.controller.selectTab(internal.id);
    revealed();
    await f.controller.updateFolder(inner, {collapsed: 1});
    await f.controller.selectWorkspace(f.other);
    await f.controller.selectWorkspace(f.home);
    revealed();
  });
});

test('agents read their stack layout and open panes right without moving focus', async () => {
  const {stackPanes} = await import('../ui/panes');
  const {agentLayoutCommands, STALE_LAYOUT} = await import('../ui/agent-layout');
  await withCloseFixture(async f => {
    const sessionId = crypto.randomUUID(), parent = f.ids[0];
    const agent = await f.controller.createTab(`chrome://hydra-agent/${sessionId}`, 'Agent', parent);
    const run = agentLayoutCommands(f.controller, () => f.repository.snapshot().tabs);
    const grouped = () => stackPanes(f.repository.snapshot().tabs, parent).map(pane => pane.tabs.map(tab => tab.id));
    const read = async () => await run({type: 'read', sessionId}) as any;
    let layout = await read();
    assert.equal(layout.conversationTabId, agent.id);
    assert.equal(layout.onScreen, true);
    const app = await run({type: 'open', sessionId, expected: layout.fingerprint, url: 'hydra-app://notes'}) as any;
    assert.deepEqual(grouped(), [[parent, agent.id], [app.opened]], 'default opens a new pane right of the conversation');
    assert.equal(f.controller.state().selectedId, agent.id, 'the conversation keeps focus');
    assert.equal(app.layout.panes[1].visibleTabId, app.opened, 'the opened tab is shown in its pane');
    const board = await run({type: 'open', sessionId, expected: app.layout.fingerprint, url: `hydra-whiteboard://${crypto.randomUUID()}`}) as any;
    assert.deepEqual(grouped(), [[parent, agent.id], [app.opened, board.opened]], 'an existing right pane is reused');
    assert.equal(board.layout.panes[1].visibleTabId, board.opened);
    const fresh = await run({type: 'open', sessionId, expected: board.layout.fingerprint, url: `hydra-whiteboard://${crypto.randomUUID()}`, pane: 'new'}) as any;
    assert.deepEqual(grouped(), [[parent, agent.id], [fresh.opened], [app.opened, board.opened]], 'new inserts directly right');
    // A URL change by anyone keeps the fingerprint; a structural change does not.
    await run({type: 'navigate', sessionId, tabId: app.opened, url: 'hydra-app://notes/today'});
    assert.equal((await read()).fingerprint, fresh.layout.fingerprint);
    await f.controller.splitTab(parent);
    await assert.rejects(run({type: 'open', sessionId, expected: fresh.layout.fingerprint, url: 'example.com'}), {message: STALE_LAYOUT});
    await assert.rejects(run({type: 'close', sessionId, expected: fresh.layout.fingerprint, tabId: board.opened}), {message: STALE_LAYOUT});
    layout = await read();
    await assert.rejects(run({type: 'close', sessionId, expected: layout.fingerprint, tabId: agent.id}), /own tab/);
    await assert.rejects(run({type: 'close', sessionId, expected: layout.fingerprint, tabId: parent}), /close this conversation/);
    await assert.rejects(run({type: 'close', sessionId, expected: layout.fingerprint, tabId: f.ids[1]}), /not in this conversation/);
    await assert.rejects(run({type: 'open', sessionId, expected: layout.fingerprint, url: 'javascript:alert(1)'}));
    await assert.rejects(run({type: 'open', sessionId, expected: layout.fingerprint, url: `hydra-agent://${crypto.randomUUID()}`}), /Unsupported/);
    await assert.rejects(run({type: 'open', sessionId, expected: layout.fingerprint, url: `chrome://hydra-agent/${crypto.randomUUID()}`}), /Only http/);
    await run({type: 'close', sessionId, expected: layout.fingerprint, tabId: fresh.opened});
    assert.ok(!grouped().flat().includes(fresh.opened));
    await assert.rejects(run({type: 'read', sessionId: crypto.randomUUID()}), /not open in a tab/);
  }, {createNative: true});
});

test('workspaces reorder before another workspace or to the end', async () => {
  const {storage} = persistence();
  const repository = await openRepository(storage);
  const rows = ['A', 'B', 'C', 'D'].map((name, i) => ({...workspace(name), position: String((i + 1) * 1024).padStart(16, '0')}));
  for (const row of rows) await repository.client.dispatch('putWorkspace', row);
  const names = () => [...repository.snapshot().workspaces].sort((a, b) => a.position.localeCompare(b.position)).map(row => row.name).join('');
  await repository.client.dispatch('reorderWorkspace', {id: rows[3].id, beforeId: rows[0].id});
  assert.equal(names(), 'DABC');
  await repository.client.dispatch('reorderWorkspace', {id: rows[3].id, beforeId: rows[2].id});
  assert.equal(names(), 'ABDC');
  await repository.client.dispatch('reorderWorkspace', {id: rows[0].id, beforeId: null});
  assert.equal(names(), 'BDCA');
  await assert.rejects(repository.client.dispatch('reorderWorkspace', {id: crypto.randomUUID(), beforeId: null}), /no longer exists/);
  await repository.close();
  const reopened = await openRepository(storage);
  assert.equal([...reopened.snapshot().workspaces].sort((a, b) => a.position.localeCompare(b.position)).map(row => row.name).join(''), 'BDCA');
  await reopened.close();
});

test('v7 profiles gain floating windows; windows save, merge edits and close with their tab', async () => {
  const {floatingOnScreen} = await import('../ui/floating-model');
  const home = workspace('Home'), other = workspace('Other');
  const tab = {id: crypto.randomUUID(), workspaceId: home.id, url: 'https://example.com/', title: 'Example', position: '1'};
  const v7 = {version: 7, revision: 3, workspaces: [home, other], tabs: [tab], preferences: [], folders: [], folderTabs: [], favorites: []};
  const migrated = migrateSnapshot(v7);
  assert.equal(migrated.version, 9); assert.deepEqual(migrated.floatingWindows, []); assert.deepEqual(migrated.tabs, [tab]);
  const {storage} = persistence();
  await storage.write(snapshotSchema.parse(v7));
  const repository = await openRepository(storage);
  const window = (values: Record<string, unknown> = {}) => ({id: crypto.randomUUID(), workspaceId: home.id, url: 'chrome://hydra-agent/' + crypto.randomUUID(), title: 'Agent session',
    pinnedTabId: null, x: 40, y: 40, width: 460, height: 640, minimized: 0, z: 1, ...values});
  const global = window(), pinned = window({url: 'https://example.org/', title: 'Example', pinnedTabId: tab.id, z: 2});
  await repository.client.dispatch('putFloatingWindow', global);
  await repository.client.dispatch('putFloatingWindow', pinned);
  await assert.rejects(repository.client.dispatch('putFloatingWindow', window({workspaceId: other.id, pinnedTabId: tab.id})), /no longer open in this workspace/);
  await assert.rejects(repository.client.dispatch('putFloatingWindow', window({width: 10})), 'windows have a minimum size');
  // Edits that race each other merge instead of overwriting.
  await Promise.all([repository.client.dispatch('patchFloatingWindow', {id: pinned.id, patch: {url: 'https://example.org/next'}}),
    repository.client.dispatch('patchFloatingWindow', {id: pinned.id, patch: {title: 'Next page'}})]);
  const saved = () => repository.snapshot().floatingWindows;
  assert.deepEqual(saved().find(row => row.id === pinned.id), {...pinned, url: 'https://example.org/next', title: 'Next page'});
  // Pinned windows show only while their tab is visible; minimized ones go to the taskbar.
  assert.deepEqual(floatingOnScreen(saved(), {workspaceId: home.id, visibleTabIds: []}).open.map(row => row.id), [global.id]);
  assert.deepEqual(floatingOnScreen(saved(), {workspaceId: home.id, visibleTabIds: [tab.id]}).open.map(row => row.id), [global.id, pinned.id]);
  assert.deepEqual(floatingOnScreen(saved(), {workspaceId: other.id, visibleTabIds: [tab.id]}).open, [], 'windows belong to one workspace');
  await repository.client.dispatch('patchFloatingWindow', {id: global.id, patch: {minimized: 1}});
  const minimized = floatingOnScreen(saved(), {workspaceId: home.id, visibleTabIds: []});
  assert.deepEqual([minimized.open.length, minimized.minimized.map(row => row.id)], [0, [global.id]]);
  // A pinned window follows its tab to another workspace, and closes with it.
  await repository.client.dispatch('moveItems', {kind: 'move', ids: [tab.id], workspaceId: other.id, containerId: null, beforeId: null});
  assert.equal(saved().find(row => row.id === pinned.id)?.workspaceId, other.id);
  await repository.client.dispatch('removeTabs', [tab.id]);
  assert.deepEqual(saved().map(row => row.id), [global.id]);
  await repository.close();
  const reopened = await openRepository(storage);
  assert.deepEqual(reopened.snapshot().floatingWindows, [{...global, minimized: 1}]);
  await reopened.client.dispatch('removeWorkspace', {id: home.id, targetId: other.id});
  assert.equal(reopened.snapshot().floatingWindows[0]?.workspaceId, other.id, 'windows move with a removed workspace');
  await reopened.close();
});

test('floating windows stay reachable inside the viewport', async () => {
  const {clampFloating, MIN_FLOATING_WIDTH} = await import('../ui/floating-model');
  const viewport = {width: 1200, height: 800};
  assert.deepEqual(clampFloating({x: 100, y: 100, width: 400, height: 300}, viewport), {x: 100, y: 100, width: 400, height: 300});
  assert.deepEqual(clampFloating({x: -5000, y: -40, width: 400, height: 300}, viewport), {x: 80 - 400, y: 0, width: 400, height: 300});
  assert.deepEqual(clampFloating({x: 5000, y: 5000, width: 10, height: 5000}, viewport), {x: 1200 - 80, y: 800 - 36, width: MIN_FLOATING_WIDTH, height: 800});
});

test('floating conversations learn their pin and what is on screen; they cannot change panes', async () => {
  const {agentLayoutCommands, describeFloatingContext, FLOATING_PANES} = await import('../ui/agent-layout');
  await withCloseFixture(async f => {
    const sessionId = crypto.randomUUID(), board = `hydra-whiteboard://${crypto.randomUUID()}`;
    const boardTab = await f.controller.createTab(board, 'Whiteboard', f.ids[0]);
    await f.controller.splitTab(boardTab.id);
    const row = {id: crypto.randomUUID(), workspaceId: f.home, url: `chrome://hydra-agent/${sessionId}`, title: 'Agent session', pinnedTabId: boardTab.id, x: 0, y: 0, width: 460, height: 640, minimized: 0, z: 1};
    const other = {...row, id: crypto.randomUUID(), url: 'https://example.org/', title: 'Example', pinnedTabId: null, z: 2};
    let windows = [row, other];
    const run = agentLayoutCommands(f.controller, () => f.repository.snapshot().tabs, () => windows);
    const context = await run({type: 'read', sessionId}) as any;
    assert.equal(context.floating, true);
    assert.deepEqual(context.pinnedTo, {tabId: boardTab.id, title: 'Whiteboard', url: board, kind: 'whiteboard', boardId: board.slice('hydra-whiteboard://'.length)});
    assert.equal(context.onScreen, true);
    assert.deepEqual(context.visibleTabs.map((tab: any) => [tab.tabId, tab.kind, !!tab.focused]), [[boardTab.id, 'whiteboard', true], [f.ids[0], 'web page', false]]);
    assert.deepEqual(context.otherFloatingWindows, [{title: 'Example', url: 'https://example.org/', kind: 'web page'}]);
    await assert.rejects(run({type: 'open', sessionId, expected: '', url: 'example.com'}), {message: FLOATING_PANES});
    // Switching to another tab hides the pinned window; unpinned it floats everywhere.
    await f.controller.selectTab(f.ids[1]);
    assert.equal((await run({type: 'read', sessionId}) as any).onScreen, false);
    windows = [{...row, pinnedTabId: null}, other];
    const unpinned = describeFloatingContext(f.repository.snapshot().tabs, windows, sessionId, {selectedId: f.ids[1], recentIds: [], current: true})!;
    assert.deepEqual([unpinned.pinnedTo, unpinned.onScreen, unpinned.visibleTabs.map(tab => tab.tabId)], [null, true, [f.ids[1]]]);
  });
});

test('floating windows resize from any edge, keeping the opposite sides fixed', async () => {
  const {resizeFrom, MIN_FLOATING_WIDTH, MIN_FLOATING_HEIGHT} = await import('../ui/floating-model');
  const viewport = {width: 1200, height: 800}, start = {x: 300, y: 200, width: 500, height: 400};
  assert.deepEqual(resizeFrom(start, 'e', 50, 999, viewport), {x: 300, y: 200, width: 550, height: 400});
  assert.deepEqual(resizeFrom(start, 'w', -50, 0, viewport), {x: 250, y: 200, width: 550, height: 400});
  assert.deepEqual(resizeFrom(start, 'n', 0, -40, viewport), {x: 300, y: 160, width: 500, height: 440});
  assert.deepEqual(resizeFrom(start, 'se', 20, 30, viewport), {x: 300, y: 200, width: 520, height: 430});
  assert.deepEqual(resizeFrom(start, 'nw', 1000, 1000, viewport), {x: 800 - MIN_FLOATING_WIDTH, y: 600 - MIN_FLOATING_HEIGHT, width: MIN_FLOATING_WIDTH, height: MIN_FLOATING_HEIGHT}, 'shrinking stops at the minimum without moving the far sides');
  assert.deepEqual(resizeFrom(start, 'n', 0, -500, viewport), {x: 300, y: 0, width: 500, height: 600}, 'the top edge stops at the viewport');
  assert.deepEqual(resizeFrom(start, 'e', 900, 0, viewport), {x: 300, y: 200, width: 900, height: 400}, 'the right edge stops at the viewport');
});


test('custom tab names survive stale title updates, clearing and reopening', async () => {
  const {storage} = persistence();
  const repository = await openRepository(storage), other = await openRepository(storage);
  const home = workspace('Names');
  await repository.client.dispatch('putWorkspace', home);
  const parent = {id: crypto.randomUUID(), workspaceId: home.id, title: 'Page title', url: 'https://example.com', position: '1', temporary: 0};
  const child = {...parent, id: crypto.randomUUID(), parentTabId: parent.id, position: '2', temporary: 1};
  await repository.client.dispatch('putTabs', [parent, child]);
  for (const tab of [parent, child]) {
    await repository.client.dispatch('setTabName', {id: tab.id, name: '  My name  '});
    await other.client.dispatch('putTabs', [{...tab, title: 'Updated page title'}]);
  }
  await repository.refresh();
  assert.ok(repository.snapshot().tabs.every(tab => tab.customName === 'My name' && tab.title === 'Updated page title'));
  const stale = repository.snapshot().tabs;
  await repository.client.dispatch('setTabName', {id: child.id, name: '   '});
  await other.client.dispatch('putTabs', stale);
  await repository.refresh();
  assert.equal(repository.snapshot().tabs.find(tab => tab.id === child.id)?.customName, undefined);
  await repository.close(); await other.close();
  const reopened = await openRepository(storage);
  assert.equal(reopened.snapshot().tabs.find(tab => tab.id === parent.id)?.customName, 'My name');
  assert.equal(reopened.snapshot().tabs.find(tab => tab.id === child.id)?.title, 'Updated page title');
  await reopened.close();
});

test('reader appearance is a profile preference that keeps the sidebar default', async () => {
  const {storage} = persistence();
  const left = await openRepository(storage), right = await openRepository(storage);
  await left.client.dispatch('setReaderAppearance', {contrast: 80, font: 'book', size: 22});
  assert.deepEqual(left.snapshot().preferences, [{id: 'profile', sidebarWidth: 224, readerContrast: 80, readerFont: 'book', readerFontSize: 22}]);
  await right.client.dispatch('setSidebarWidth', 300);
  await left.refresh();
  assert.deepEqual(left.snapshot().preferences, [{id: 'profile', sidebarWidth: 300, readerContrast: 80, readerFont: 'book', readerFontSize: 22}]);
  for (const value of [{contrast: 101, font: 'book', size: 19}, {contrast: 50, font: 'comic', size: 19}, {contrast: 20.5, font: 'serif', size: 19}, {contrast: 50, font: 'serif', size: 13}, {contrast: 50, font: 'serif', size: 31}, {contrast: 50, font: 'serif'}]) {
    await assert.rejects(left.client.dispatch('setReaderAppearance', value as never));
  }
  await left.close(); await right.close();
  const reopened = await openRepository(storage);
  assert.deepEqual(reopened.snapshot().preferences, [{id: 'profile', sidebarWidth: 300, readerContrast: 80, readerFont: 'book', readerFontSize: 22}]);
  await reopened.close();
});

test('v8 profiles gain bookmarks; bookmarks save once per URL and lead launcher suggestions', async () => {
  const {bookmarkSuggestions} = await import('../ui/bookmark-model');
  const {launcherResults} = await import('../ui/new-tab-model');
  const home = workspace('Home');
  const v8 = {version: 8, revision: 2, workspaces: [home], tabs: [], preferences: [], folders: [], folderTabs: [], favorites: [], floatingWindows: []};
  const migrated = migrateSnapshot(v8);
  assert.equal(migrated.version, 9); assert.deepEqual(migrated.bookmarks, []); assert.deepEqual(migrated.bookmarkFolders, []); assert.deepEqual(migrated.workspaces, [home]);
  const {storage} = persistence();
  await storage.write(snapshotSchema.parse(v8));
  const repository = await openRepository(storage);
  await repository.client.dispatch('addBookmark', {url: 'https://example.com/', title: 'Example'});
  await repository.client.dispatch('addBookmark', {url: 'https://docs.example.org/guide', title: 'Guide'});
  const first = repository.snapshot().bookmarks.find(row => row.url === 'https://example.com/')!;
  await repository.client.dispatch('addBookmark', {url: 'https://example.com/', title: 'Example Domain'});
  const saved = () => repository.snapshot().bookmarks;
  assert.equal(saved().length, 2, 'a URL is bookmarked at most once');
  assert.deepEqual(saved().find(row => row.url === 'https://example.com/'), {...first, title: 'Example Domain'}, 're-bookmarking keeps the date and refreshes the title');
  await assert.rejects(repository.client.dispatch('addBookmark', {url: '', title: 'Empty'}));
  await repository.close();
  const reopened = await openRepository(storage);
  assert.deepEqual(reopened.snapshot().bookmarks.map(row => row.url).sort(), ['https://docs.example.org/guide', 'https://example.com/']);
  await reopened.client.dispatch('removeBookmark', {url: 'https://docs.example.org/guide'});
  await reopened.client.dispatch('removeBookmark', {url: 'https://docs.example.org/guide'});
  assert.deepEqual(reopened.snapshot().bookmarks.map(row => row.url), ['https://example.com/']);
  await reopened.close();

  const rows = [{url: 'https://old.example/', title: 'Old notes', createdAt: 1, folderId: null, position: '1'}, {url: 'https://new.example/', title: 'New docs', createdAt: 2, folderId: null, position: '2'}];
  assert.deepEqual(bookmarkSuggestions(rows, '').map(row => row.url), ['https://new.example/', 'https://old.example/'], 'newest first');
  assert.deepEqual(bookmarkSuggestions(rows, 'NOTES').map(row => row.url), ['https://old.example/'], 'matches titles');
  assert.deepEqual(bookmarkSuggestions(rows, 'new.ex').map(row => row.url), ['https://new.example/'], 'matches addresses');
  const results = launcherResults('', [...bookmarkSuggestions(rows, ''), {kind: 'history', title: 'History', url: 'https://old.example/'}]);
  assert.deepEqual(results.filter(row => row.url?.includes('.example/')).map(row => row.kind), ['bookmark', 'bookmark'], 'a bookmark replaces its history row in the launcher');
});

test('bookmark folders: bookmarks reorder, move between folders, edit, and survive folder removal', async () => {
  const {inFolder} = await import('../ui/bookmark-model');
  const {storage} = persistence();
  const repository = await openRepository(storage);
  const dispatch = repository.client.dispatch;
  const order = (folderId: string | null) => inFolder(repository.snapshot().bookmarks, folderId).map(row => row.title);
  for (const title of ['A', 'B', 'C']) await dispatch('addBookmark', {url: `https://${title.toLowerCase()}.example/`, title});
  assert.deepEqual(order(null), ['A', 'B', 'C'], 'new bookmarks join the end of the top level');
  await dispatch('moveBookmarks', {urls: ['https://c.example/'], folderId: null, beforeUrl: 'https://a.example/'});
  assert.deepEqual(order(null), ['C', 'A', 'B']);
  await dispatch('moveBookmarks', {urls: ['https://c.example/'], folderId: null, beforeUrl: null});
  assert.deepEqual(order(null), ['A', 'B', 'C']);

  const work = crypto.randomUUID(), read = crypto.randomUUID();
  await dispatch('createBookmarkFolder', {id: work, name: 'Work'});
  await dispatch('createBookmarkFolder', {id: read, name: 'Reading'});
  await dispatch('moveBookmarkFolder', {id: read, beforeId: work});
  assert.deepEqual([...repository.snapshot().bookmarkFolders].sort((a, b) => a.position.localeCompare(b.position)).map(row => row.name), ['Reading', 'Work']);
  await dispatch('renameBookmarkFolder', {id: work, name: 'Projects'});
  assert.equal(repository.snapshot().bookmarkFolders.find(row => row.id === work)?.name, 'Projects');
  await assert.rejects(dispatch('renameBookmarkFolder', {id: work, name: '  '}), 'folders need a name');

  await dispatch('moveBookmarks', {urls: ['https://b.example/'], folderId: work, beforeUrl: null});
  await dispatch('addBookmark', {url: 'https://d.example/', title: 'D', folderId: work});
  assert.deepEqual([order(null), order(work)], [['A', 'C'], ['B', 'D']]);
  await assert.rejects(dispatch('addBookmark', {url: 'https://e.example/', title: 'E', folderId: crypto.randomUUID()}), /removed/);

  await dispatch('updateBookmark', {url: 'https://d.example/', title: 'Dee', newUrl: 'https://dee.example/'});
  assert.deepEqual(inFolder(repository.snapshot().bookmarks, work).map(row => [row.title, row.url]), [['B', 'https://b.example/'], ['Dee', 'https://dee.example/']], 'a new address keeps its place');
  await assert.rejects(dispatch('updateBookmark', {url: 'https://dee.example/', title: 'Dee', newUrl: 'https://a.example/'}), /already bookmarked/);

  await dispatch('removeBookmarkFolder', {id: work});
  assert.deepEqual(order(null), ['A', 'C', 'B', 'Dee'], "a removed folder's bookmarks move to the top level");
  assert.deepEqual(repository.snapshot().bookmarkFolders.map(row => row.name), ['Reading']);
  await repository.close();
  const reopened = await openRepository(storage);
  assert.deepEqual(inFolder(reopened.snapshot().bookmarks, null).map(row => row.title), ['A', 'C', 'B', 'Dee']);
  await reopened.close();
});

test('early v9 profiles without bookmark folders still open', async () => {
  const early = {version: 9, revision: 4, workspaces: [workspace('Home')], tabs: [], preferences: [], folders: [], folderTabs: [], favorites: [], floatingWindows: [],
    bookmarks: [{url: 'https://b.example/', title: 'B', createdAt: 2}, {url: 'https://a.example/', title: 'A', createdAt: 1}]};
  const migrated = migrateSnapshot(early);
  assert.deepEqual(migrated.bookmarkFolders, []);
  assert.deepEqual([...migrated.bookmarks].sort((a, b) => a.position.localeCompare(b.position)).map(row => [row.title, row.folderId]), [['A', null], ['B', null]]);
  const {storage} = persistence();
  await storage.write(migrated);
  const repository = await openRepository(storage);
  await repository.client.dispatch('addBookmark', {url: 'https://c.example/', title: 'C'});
  assert.equal(repository.snapshot().bookmarks.length, 3);
  await repository.close();
});

test('a page stays with the window showing it and goes to the most recently focused window that wants it', async () => {
  const {shouldClaim, isAdopter} = await import('../ui/window-presence');
  const window = (id: string, values: Partial<{startedAt: number; focusedAt: number; shown: string[]; wanted: string[]}> = {}) =>
    ({id, startedAt: 1, focusedAt: 1, shown: [], wanted: [], ...values});
  // The owner shows the page: nobody takes it.
  assert.equal(shouldClaim({self: window('b', {wanted: ['t']}), others: [window('a', {shown: ['t']})]}, 't'), false);
  // The owner stopped showing it: the only window that wants it takes it.
  assert.equal(shouldClaim({self: window('b', {wanted: ['t']}), others: [window('a')]}, 't'), true);
  // Two windows want it: only the most recently focused one takes it.
  const c = window('c', {focusedAt: 5, wanted: ['t']}), b = window('b', {focusedAt: 3, wanted: ['t']});
  assert.equal(shouldClaim({self: b, others: [c]}, 't'), false);
  assert.equal(shouldClaim({self: c, others: [b]}, 't'), true);
  // The oldest live window adopts a closed window's temporary tabs.
  assert.equal(isAdopter({self: window('b', {startedAt: 2}), others: [window('a', {startedAt: 1})]}), false);
  assert.equal(isAdopter({self: window('a', {startedAt: 1}), others: [window('b', {startedAt: 2})]}), true);
});

test('window presence announces what each window shows and forgets closed windows', async () => {
  const {createWindowPresence, PRESENCE_SETTLE} = await import('../ui/window-presence');
  let time = 1000;
  const now = () => time;
  const peers: {onmessage: ((event: MessageEvent) => void) | null}[] = [];
  const channel = () => {
    const self = {onmessage: null as ((event: MessageEvent) => void) | null, close() {},
      postMessage(data: unknown) {for (const peer of peers) if (peer !== self) queueMicrotask(() => peer.onmessage?.({data} as MessageEvent));}};
    peers.push(self); return self;
  };
  const a = createWindowPresence({id: 'a', channel: channel(), now, heartbeat: 60_000});
  const b = createWindowPresence({id: 'b', channel: channel(), now, heartbeat: 60_000});
  try {
    a.update({shown: ['t']}); b.update({wanted: ['t']});
    await new Promise(resolve => setTimeout(resolve, 0));
    time += PRESENCE_SETTLE;
    assert.equal(b.shouldClaim('t'), false, 'b took a page a shows');
    a.update({shown: []});
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(b.shouldClaim('t'), true, 'b did not take a page a let go');
    // A page being moved counts as shown before it arrives.
    a.announce('t');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(b.shouldClaim('t'), false);
    assert.equal(b.live('a'), true);
    a.dispose();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(b.live('a'), false, 'a closed window stays live');
  } finally {a.dispose(); b.dispose();}
});

test('temporary tabs keep the window they were opened or dropped in', async () => {
  const {planMove} = await import('../ui/move-plan');
  const {listedInWindow} = await import('../ui/model');
  const workspace = {id: crypto.randomUUID(), name: 'W', position: 'a', emoji: '', hue: 250};
  const parent = {id: crypto.randomUUID(), workspaceId: workspace.id, url: 'https://a.example/', title: 'A', position: 'a', temporary: 1, windowId: 'window-a'};
  const child = {id: crypto.randomUUID(), workspaceId: workspace.id, url: 'https://b.example/', title: 'B', position: 'b', parentTabId: parent.id, temporary: 1, windowId: 'window-a'};
  const kept = {id: crypto.randomUUID(), workspaceId: workspace.id, url: 'https://c.example/', title: 'C', position: 'c', temporary: 0};
  const state = {tabs: [parent, child, kept], folders: [], folderTabs: [], workspaces: [workspace], favorites: []};
  assert.equal(listedInWindow(parent, 'window-b'), false);
  assert.equal(listedInWindow(kept, 'window-b'), true, 'kept tabs are shared');
  assert.equal(listedInWindow({temporary: 1, windowId: null}, 'window-b'), true, 'unowned tabs are listed until adopted');
  // Dropping a kept tab into the temporary section gives it to the window it was dropped in.
  const dropped = planMove(state, {kind: 'move', ids: [kept.id], workspaceId: workspace.id, containerId: null, beforeId: null, temporary: true, windowId: 'window-b'});
  assert.equal(dropped.tabs.find(tab => tab.id === kept.id)!.windowId, 'window-b');
  // A promoted subtab keeps its stack's window.
  const promoted = planMove(state, {kind: 'promote', id: child.id, parentId: parent.id});
  assert.equal(promoted.tabs.find(tab => tab.id === child.id)!.windowId, 'window-a');
});
