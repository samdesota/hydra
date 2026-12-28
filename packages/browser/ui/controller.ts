import {destinationPane, placeInPane, stackId, paneId, stackPanes, type PanePlacement} from './panes';
import {appIdFromUrl} from '../../app-kit/src/tabs';
import type {MoveIntent} from './move-plan';
import {folderTree} from './folder-tree';
import type {SidebarMove, TabPlacement} from './folder-model';
import {matchIntegrationTab} from '../../integrations/src/bundled';
import {DEFAULT_HUE} from './workspace-appearance';
import {isTemporary, listedInWindow, nextPosition, type SavedTab, type Workspace} from './model';
import type {openRepository} from './repository';
import {createTabFaviconCache} from './tab-favicon-state';
import {isFavoriteTab} from './favorite-model';

const isInternalTab = (url: string) => !!(matchIntegrationTab(url) || appIdFromUrl(url));

export interface NativeTab {
  id: string; nativeId: string; local: boolean; active: boolean; url: string; title: string;
  sourceTabId?: string;
  backgroundColor?: string;
  faviconUrl?: string;
  faviconValid?: boolean;
}
export interface BrowserApi {
  changes: EventTarget;
  tabs: {
    list(): {id: string; isActive: boolean; favicon?: {dataUrl: string}}[];
    create(url?: string): Promise<{id: string}>;
    activate(id: string): Promise<void>;
    close(id: string): Promise<void>;
    closeMany?(ids: string[]): Promise<void>;
    navigate(id: string, url: string): Promise<void>;
  };
}
export interface NativeBridge {
  snapshot(): Promise<NativeTab[]>;
  bind(nativeId: string, id: string): Promise<boolean>;
  activate(id: string): Promise<boolean>;
  /** Media in the tab starts only from a user gesture; a nonempty `url` then replaces its blank page. */
  blockAutoplay?(nativeId: string, url: string): Promise<boolean>;
  /** Moves the live page from another window into this one, keeping its state; resolves its native id here. */
  moveHere?(id: string): Promise<string>;
}
/** How this window relates to the profile's other windows (ui/window-presence.ts). */
export interface WindowContext {
  id: string;
  /** Whether to take a page another window owns; false while that window shows it. */
  shouldClaim(id: string): boolean;
  /** Whether a window is still open. */
  live(windowId: string): boolean;
  /** Whether this window adopts temporary tabs left by closed windows. */
  isAdopter(): boolean;
  /** Announces a page about to move here, and notes one that left. */
  announce?(id: string): void;
  departed?(id: string): void;
}
const singleWindow: WindowContext = {id: '', shouldClaim: () => true, live: () => true, isAdopter: () => false};
/** The page is open in another window, which shows it; the user can bring it here. */
export class TabElsewhereError extends Error {
  constructor() {super('This tab is open in another window.'); this.name = 'TabElsewhereError';}
}
export async function createController(
    repository: Awaited<ReturnType<typeof openRepository>>, api: BrowserApi,
    bridge: NativeBridge, report: (error: unknown) => void, isEmbedded: (id: string) => boolean = () => false,
    windows: WindowContext = singleWindow) {
  let native: NativeTab[] = [];
  const me = windows.id || null;
  // Temporary tabs of other windows are not listed here (ui/model.ts).
  const listed = (tab: SavedTab) => listedInWindow(tab, windows.id);
  async function moveHere(id: string) {
    if (!bridge.moveHere) throw new Error('Rebuild Hydra to move tabs between windows.');
    windows.announce?.(id);
    const nativeId = await bridge.moveHere(id);
    await arrived(nativeId);
    native = (await bridge.snapshot()).filter(tab => !isEmbedded(tab.id));
    return nativeId;
  }
  // The tab strip announces a moved-in tab on its own channel, which can lag
  // the move's reply; the tab API rejects ids it has not heard of yet.
  function arrived(nativeId: string, timeout = 3000) {
    const known = () => api.tabs.list().some(tab => tab.id === nativeId);
    if (known()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const done = () => {clearTimeout(timer); api.changes.removeEventListener('change', check);};
      const check = () => {if (known()) {done(); resolve();}};
      const timer = setTimeout(() => {done(); reject(new Error('The moved tab did not appear in this window'));}, timeout);
      api.changes.addEventListener('change', check);
    });
  }
  const faviconCache = createTabFaviconCache();
  // Tabs created here whose native tab has not appeared yet. They are live
  // pages, not unloaded ones, so the shell must not show stored icons for them.
  const opening = new Set<string>();
  let previous = new Set<string>();
  // Every page this window rendered at the last reconcile, including cards.
  let rendered = new Set<string>();
  let localUrls: string[] = [];
  let lastActive = '';
  let workspaceId = sessionStorage.getItem('hydra.workspace') || '';
  let selections: Record<string, string> = {};
  try { selections = JSON.parse(sessionStorage.getItem('hydra.selections') || '{}'); } catch {}
  let history: Record<string, string[]> = {};
  try { history = JSON.parse(sessionStorage.getItem('hydra.tabHistory') || '{}'); } catch {}
  const changes = new EventTarget();
  let tail = Promise.resolve();
  let disposed = false, switching = false;
  const emit = () => changes.dispatchEvent(new Event('change'));
  const queued = <T>(action: () => Promise<T>) => {
    const result = tail.then(action);
    // A page shown by another window is an expected state, which callers render.
    tail = result.then(() => {}, error => {if (!(error instanceof TabElsewhereError)) report(error);});
    return result;
  };
  // Favorite tabs belong to their workspace and are never cleared as temporary tabs.
  const favorite = (id: string) => isFavoriteTab(repository.snapshot().favorites, id);
  const remember = () => {
    const state = repository.snapshot();
    for (const id of Object.keys(history)) if (!state.workspaces.some(row => row.id === id)) delete history[id];
    for (const workspace of state.workspaces) {
      const ids = new Set(state.tabs.filter(tab => tab.workspaceId === workspace.id).map(tab => tab.id));
      const recent = (history[workspace.id] || []).filter(id => ids.has(id));
      const selected = selections[workspace.id];
      history[workspace.id] = selected && ids.has(selected)
        ? [selected, ...recent.filter(id => id !== selected)] : recent;
    }
    sessionStorage.setItem('hydra.tabHistory', JSON.stringify(history));
    sessionStorage.setItem('hydra.workspace', workspaceId);
    sessionStorage.setItem('hydra.selections', JSON.stringify(selections));
    emit();
  };
  async function revealFolders(id: string) {
    const state = repository.snapshot();
    const ancestors = new Set(folderTree(state).ancestors(id));
    for (const folder of state.folders) {
      if (folder.collapsed && ancestors.has(folder.id)) {
        await repository.client.dispatch('updateFolder', {id: folder.id, collapsed: 0});
      }
    }
  }
  async function reconcile(closed: string[] = []) {
    await repository.refresh();
    const instances = await bridge.snapshot();
    for (const id of rendered) if (instances.some(tab => tab.id === id && !tab.local)) windows.departed?.(id);
    rendered = new Set(instances.filter(tab => tab.local).map(tab => tab.id));
    localUrls = instances.filter(tab => tab.local).map(tab => tab.url);
    native = instances.filter(tab => !isEmbedded(tab.id));
    // Chromium supplies rasterized page and extension icons. Keep them live,
    // outside the persisted workspace records, and match by native identity.
    native = faviconCache.update(native, api.tabs.list());
    let state = repository.snapshot();
    for (const id of opening) if (native.some(tab => tab.id === id) || !state.tabs.some(tab => tab.id === id)) opening.delete(id);
    if (!state.workspaces.length) {
      await repository.client.dispatch('ensureWorkspace', {id: crypto.randomUUID(), name: 'Personal', position: nextPosition([])});
      state = repository.snapshot();
    }
    if (!state.workspaces.some(row => row.id === workspaceId)) {
      const activeId = native.find(tab => tab.local && tab.active)?.id;
      const active = state.tabs.find(tab => tab.id === activeId);
      workspaceId = active?.workspaceId || state.workspaces[0]!.id;
      if (active) selections[workspaceId] = active.id;
    }
    for (const id of Object.keys(selections)) if (!state.workspaces.some(row => row.id === id)) delete selections[id];
    const known = new Map(state.tabs.map(row => [row.id, row]));
    let position = nextPosition([...state.tabs, ...state.folders]);
    const updates: SavedTab[] = [];
    // Resolve new opener chains before writing, even if the native snapshot
    // lists a newly opened child before its source page.
    const pending = new Map(native.filter(tab => tab.local && !known.has(tab.id)).map(tab => [tab.id, tab]));
    const resolving = new Set<string>();
    const resolve = (id: string): SavedTab | undefined => {
      if (known.has(id)) return known.get(id);
      const tab = pending.get(id);
      if (!tab || resolving.has(id)) return undefined;
      resolving.add(id);
      const source = tab.sourceTabId ? resolve(tab.sourceTabId) : undefined;
      const parent = source ? known.get(source.parentTabId || source.id) : undefined;
      const row: SavedTab = {id, workspaceId: source?.workspaceId || workspaceId,
        url: tab.url || 'about:blank', title: tab.title || 'New tab', position,
        parentTabId: parent && parent.id !== id ? parent.id : null,
        ...(source ? {pane: destinationPane([...known.values()], source.id)} : {}),
        // New native tabs are temporary unless they join a permanent tab group.
        temporary: parent && parent.id !== id ? (isTemporary(parent) ? 1 : 0) : 1,
        windowId: parent && parent.id !== id ? parent.windowId ?? null : me};
      position = nextPosition([{position}]);
      resolving.delete(id); known.set(id, row); updates.push(row);
      return row;
    };
    // A temporary stack belongs to the window rendering it. Stacks left by a
    // closed window, or saved before windows had their own, go to the adopter.
    const claimed = new Set<string>();
    if (me) for (const row of state.tabs) {
      if (!isTemporary(row) || row.windowId === me) continue;
      const here = native.some(tab => tab.id === row.id && tab.local);
      const orphan = (!row.windowId || !windows.live(row.windowId)) && !native.some(tab => tab.id === row.id);
      if (here || (orphan && windows.isAdopter())) claimed.add(stackId(row));
    }
    for (const tab of native) {
      const saved = state.tabs.find(row => row.id === tab.id);
      if (!saved) {if (tab.local) resolve(tab.id); continue;}
      const row = {...saved, url: tab.url || saved.url, title: tab.title || saved.title, ...(claimed.has(stackId(saved)) ? {windowId: me} : {})};
      if (JSON.stringify(row) !== JSON.stringify(saved)) updates.push(row);
    }
    for (const saved of state.tabs) {
      if (claimed.has(stackId(saved)) && saved.windowId !== me && !updates.some(row => row.id === saved.id)) updates.push({...saved, windowId: me});
    }
    if (updates.length) await repository.client.dispatch('putTabs', updates);
    // Absence at startup is not closure: native session restore can still be
    // running, or the saved tab may simply have no local instance yet.
    const selectedBefore = selections[workspaceId];
    const selectedRow = state.tabs.find(tab => tab.id === selectedBefore);
    const parentBefore = selectedRow?.parentTabId;
    const removed = [...new Set([...closed, ...[...previous].filter(id => !native.some(row => row.id === id))])];
    if (removed.length) await repository.client.dispatch('removeTabs', removed);
    const savedTabs = repository.snapshot().tabs;
    for (const [workspace, id] of Object.entries(selections)) {
      if (!savedTabs.some(tab => tab.id === id && tab.workspaceId === workspace)) delete selections[workspace];
    }
    // Pages that moved to another window leave this window's selection alone;
    // Chromium's replacement activation is not the user choosing a tab.
    const departed = [...previous].some(id => native.some(row => row.id === id && !row.local));
    previous = new Set(native.filter(tab => tab.local).map(tab => tab.id));
    const active = native.find(tab => tab.local && tab.active);
    if (departed) {lastActive = active?.id || ''; remember(); return;}
    if (removed.length) {
      // Chromium's fallback ignores workspace membership. Consume that native
      // activation before selecting our own fallback, including shortcut and
      // delayed beforeunload closes observed by the change listener or polling.
      lastActive = active?.id || '';
      const remaining = savedTabs.filter(tab => tab.workspaceId === workspaceId && listed(tab));
      const samePane = selectedRow && stackPanes(state.tabs, selectedBefore).length > 1 ? remaining.filter(tab => stackId(tab) === stackId(selectedRow) && paneId(tab) === paneId(selectedRow)) : [];
      const recentIn = (tabs: SavedTab[]) => (history[workspaceId] || []).map(id => tabs.find(tab => tab.id === id)).find(Boolean);
      const paneFallback = recentIn(samePane) || samePane[0];
      // Closing a stack member returns to the stack's last focused remaining member.
      const stackFallback = selectedRow ? recentIn(remaining.filter(tab => stackId(tab) === stackId(selectedRow))) : undefined;
      const target = remaining.find(tab => tab.id === selectedBefore) || (removed.includes(selectedBefore)
        ? paneFallback || stackFallback || remaining.find(tab => tab.id === parentBefore) || recentIn(remaining) || remaining[0]
        : undefined);
      // A native fallback can finish closing between this snapshot and select.
      // Never recreate it just because the second snapshot no longer finds it.
      if (target) await select(target.id, !native.some(tab => tab.id === target.id));
      else remember();
      return;
    }
    if (active && active.id !== lastActive) {
      const saved = repository.snapshot().tabs.find(tab => tab.id === active.id);
      const selected = state.tabs.find(row => row.id === selections[workspaceId]);
      const restoringInternal = !lastActive && selected && isInternalTab(selected.url);
      if (saved && !restoringInternal) {
        if (workspaceId !== saved.workspaceId || selections[workspaceId] !== active.id) await revealFolders(active.id);
        workspaceId = saved.workspaceId;
        selections[workspaceId] = active.id;
      }
    }
    lastActive = active?.id || '';
    remember();
  }
  async function select(id: string, restoreMissing = true) {
    const saved = repository.snapshot().tabs.find(row => row.id === id);
    if (!saved) throw new Error('Tab no longer exists');
    await revealFolders(id);
    if (isInternalTab(saved.url)) {
      workspaceId = saved.workspaceId;
      selections[workspaceId] = id;
      remember();
      return;
    }
    native = (await bridge.snapshot()).filter(tab => !isEmbedded(tab.id));
    const existing = native.find(row => row.id === id);
    if (existing) {
      // A page shown by another window stays there behind a placeholder until
      // the user brings it here or that window stops showing it.
      if (existing.local) await api.tabs.activate(existing.nativeId);
      else if (windows.shouldClaim(id)) await api.tabs.activate(await moveHere(id));
    } else if (restoreMissing) {
      const created = await api.tabs.create(saved.url);
      await bridge.bind(created.id, id);
    } else {
      selections[saved.workspaceId] = id;
      await reconcile();
      return;
    }
    workspaceId = saved.workspaceId;
    selections[workspaceId] = id;
    await reconcile();
    remember();
  }
  async function requestCloseTabs(ids: string[]) {
    const state = repository.snapshot(), tree = folderTree(state);
    const targets = new Set(ids.flatMap(id => [...tree.subtree(id)]));
    const instances = (await bridge.snapshot()).filter(tab => !isEmbedded(tab.id));
    const closing = instances.filter(tab => targets.has(tab.id));
    if (closing.some(tab => !tab.local)) throw new Error('Close these tabs in their owning window');
    // The native reply acknowledges the request, not completion of unload.
    // Submit every target together so a still-closing child cannot stop its
    // parent or the rest of Clear. Native events reconcile delayed closures;
    // canceled tabs remain saved until they actually disappear.
    const results = api.tabs.closeMany
      ? await Promise.allSettled([api.tabs.closeMany(closing.map(tab => tab.nativeId))])
      : await Promise.allSettled(closing.map(tab => api.tabs.close(tab.nativeId)));
    const absent = state.tabs.filter(tab => targets.has(tab.id) && !instances.some(row => row.id === tab.id)).map(tab => tab.id);
    await reconcile(absent);
    const failed = results.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected' && native.some(tab => targets.has(tab.id))) throw failed.reason;
  }
  const closeTab = (id: string) => requestCloseTabs([id]);
  function newTabRow(url: string, title: string, parentTabId: string | null, {permanent = false, inSourcePane = false} = {}): SavedTab {
    const state = repository.snapshot(), source = state.tabs.find(tab => tab.id === parentTabId);
    const parent = source && state.tabs.find(tab => tab.id === stackId(source));
    const temporary = parent ? isTemporary(parent) : !permanent;
    return {id: crypto.randomUUID(), workspaceId: parent?.workspaceId || workspaceId, url, title, parentTabId: parent?.id || null, ...(source ? {pane: inSourcePane ? paneId(source) : destinationPane(state.tabs, source.id)} : {}), temporary: temporary ? 1 : 0,
      windowId: parent ? parent.windowId ?? null : temporary ? me : null, position: nextPosition([...state.tabs, ...state.folders])};
  }
  await reconcile();
  const onNativeChange = () => { void queued(reconcile).catch(report); };
  api.changes.addEventListener('change', onNativeChange);
  const timer = setInterval(() => { if (!disposed) onNativeChange(); }, 1500);
  return {
    changes,
    // `switching`: a workspace switch was announced before its native tab finished activating.
    // `localUrls`: every page this window holds, including cards and floating windows.
    state: () => ({workspaceId, localUrls: [...localUrls], selectedId: selections[workspaceId] || '', native: [...native], opening: [...opening], switching, recentIds: [...(history[workspaceId] || [])]}),
    /** The tab each workspace last had selected (for previews of other workspaces). */
    selectionFor: (id: string) => selections[id] || '',
    /** Recently selected tabs of a workspace, newest first. */
    historyFor: (id: string) => [...(history[id] || [])],
    idle: () => tail,
    reconcile: () => queued(reconcile),
    selectTab: (id: string) => queued(() => select(id)),
    /** Sidebar parents reopen the last active member; explicit subtabs select directly. */
    selectStack: (id: string) => queued(() => {
      const tabs = repository.snapshot().tabs;
      const parent = tabs.find(tab => tab.id === id);
      const members = new Set(tabs.filter(tab => tab.workspaceId === parent?.workspaceId && stackId(tab) === id).map(tab => tab.id));
      const recent = parent && !parent.parentTabId
        ? history[parent.workspaceId]?.find(candidate => members.has(candidate)) : undefined;
      return select(recent || id);
    }),
    // Surface focus already activates Chromium; reflect it without activating again.
    focusNativeTab: (nativeId: string) => {
      const instance = native.find(tab => tab.nativeId === nativeId && tab.local);
      const tab = instance && repository.snapshot().tabs.find(tab => tab.id === instance.id);
      if (!tab || selections[workspaceId] === tab.id) return;
      workspaceId = tab.workspaceId; selections[workspaceId] = tab.id; remember();
      void queued(async () => {await revealFolders(tab.id); emit();}).catch(report);
    },
    splitTab: (id: string, direction: 'left' | 'right' = 'left') => queued(async () => {
      await repository.client.dispatch('moveItems', {kind: 'split', id, direction});
      await select(id);
    }),
    ensureVisibleTabs: (ids: string[]) => queued(async () => {
      const selected = selections[workspaceId];
      const instances = await bridge.snapshot();
      let restored = false;
      for (const id of ids) {
        const tab = repository.snapshot().tabs.find(tab => tab.id === id);
        if (!tab || isInternalTab(tab.url) || instances.some(row => row.id === id)) continue;
        const created = await api.tabs.create(tab.url);
        if (!await bridge.bind(created.id, id)) {await api.tabs.close(created.id); throw new Error('Could not restore pane tab');}
        restored = true;
      }
      // Creating a native tab activates it; that is not the user choosing it,
      // so an internal selection (e.g. a conversation) keeps focus.
      if (restored) lastActive = (await bridge.snapshot()).find(tab => tab.local && tab.active)?.id || lastActive;
      if (restored && selected) await select(selected);
    }),
    selectWorkspace: (id: string) => queued(async () => {
      const state = repository.snapshot();
      if (!state.workspaces.some(row => row.id === id)) throw new Error('Workspace no longer exists');
      workspaceId = id;
      const target = state.tabs.find(tab => tab.id === selections[id] && tab.workspaceId === id) || state.tabs.find(tab => tab.workspaceId === id && listed(tab));
      // Show the workspace now; the native page follows once its tab has activated.
      if (target) selections[id] = target.id;
      switching = !!target; emit();
      try {if (target) await select(target.id); else remember();} finally {switching = false; emit();}
    }),
    createWorkspace: (name: string, appearance: Pick<Workspace, 'emoji' | 'hue'> = {emoji: '', hue: DEFAULT_HUE}) => queued(async () => {
      const row = {id: crypto.randomUUID(), name, ...appearance, position: nextPosition(repository.snapshot().workspaces)};
      await repository.client.dispatch('putWorkspace', row);
      workspaceId = row.id;
      remember();
      return row;
    }),
    updateWorkspace: (id: string, values: Pick<Workspace, 'name' | 'emoji' | 'hue'>) => queued(async () => {
      await repository.client.dispatch('updateWorkspace', {id, ...values});
      emit();
    }),
    reorderWorkspace: (id: string, beforeId: string | null) => queued(async () => {
      await repository.client.dispatch('reorderWorkspace', {id, beforeId});
      emit();
    }),
    renameWorkspace: (id: string, name: string) => queued(async () => {
      await repository.client.dispatch('renameWorkspace', {id, name});
      emit();
    }),
    removeWorkspace: (id: string, targetId: string) => queued(async () => {
      const wasSelected = workspaceId === id;
      const selected = selections[id];
      await repository.client.dispatch('removeWorkspace', {id, targetId});
      delete selections[id];
      if (wasSelected) {
        workspaceId = targetId;
        const rows = repository.snapshot().tabs.filter(tab => tab.workspaceId === targetId && listed(tab));
        const target = rows.find(tab => tab.id === selected) || rows.find(tab => tab.id === selections[targetId]) || rows[0];
        if (target) await select(target.id);
      }
      await reconcile();
      remember();
    }),
    // Share the reconciliation queue so native create events cannot publish a
    // card's transient tab identity into the sidebar before it is bound.
    // `blockAutoplay` (whiteboard cards): no video plays until the user interacts with it.
    // The page opens blank and loads `url` only once blocking is installed, so its
    // first document already has the policy. A page that loaded without it (restored
    // after a restart) reloads once natively.
    // A card's page open in another window is not duplicated: it moves here
    // when `claim` asks or that window no longer shows it, else TabElsewhereError.
    ensureEmbeddedTab: (id: string, url: string, {blockAutoplay = false, claim = false} = {}) => queued(async () => {
      const block = blockAutoplay && bridge.blockAutoplay;
      const instance = (await bridge.snapshot()).find(tab => tab.id === id);
      if (instance && !instance.local && !claim && !windows.shouldClaim(id)) throw new TabElsewhereError();
      const existing = instance && (instance.local ? instance.nativeId : await moveHere(id));
      if (existing) {
        if (block && !await block(existing, '')) throw new Error('Could not pause browser card media');
        return existing;
      }
      const created = await api.tabs.create(block ? 'about:blank' : url);
      try {
        if (!await bridge.bind(created.id, id)) throw new Error('Could not bind browser card');
        if (block && !await block(created.id, url)) throw new Error('Could not pause browser card media');
      } catch (error) {await api.tabs.close(created.id); throw error;}
      return created.id;
    }),
    closeEmbeddedTab: (id: string) => queued(async () => {
      const existing = (await bridge.snapshot()).find(tab => tab.id === id && tab.local);
      if (existing) await api.tabs.close(existing.nativeId);
    }),
    // A whiteboard card takes over a sidebar tab's live page, keeping its state
    // and history: the page gets the card's identity and the tab row goes away.
    // The caller registers `cardId` as embedded first. Resolves false when the
    // tab has no live page, which leaves the row for the caller to close.
    embedTab: (tabId: string, cardId: string) => queued(async () => {
      const instance = (await bridge.snapshot()).find(tab => tab.id === tabId);
      if (!instance) return false;
      if (!instance.local) throw new Error('This tab is open in another window. Move it from there.');
      if (!await bridge.bind(instance.nativeId, cardId)) throw new Error('Could not move the tab onto the whiteboard');
      await reconcile([tabId]);
      return true;
    }),
    // The reverse: a card's live page becomes a regular tab (placed like
    // createTab). Resolves the new row, or undefined when the card has no live
    // page here; the caller then opens its URL instead.
    adoptEmbeddedTab: (cardId: string, url: string, title: string, parentTabId: string | null = null) => queued(async () => {
      const instance = (await bridge.snapshot()).find(tab => tab.id === cardId && tab.local);
      if (!instance) return undefined;
      const row = newTabRow(instance.url || url, instance.title || title, parentTabId);
      // Save the row before binding so a reconcile in between cannot list the page as a new tab.
      await repository.client.dispatch('putTabs', [row]);
      if (!await bridge.bind(instance.nativeId, row.id)) {
        await repository.client.dispatch('removeTabs', [row.id]);
        throw new Error('Could not open the card as a tab');
      }
      return {row, nativeId: instance.nativeId};
    }),
    // New tabs open in the temporary section; `permanent` (whiteboards) skips it.
    // Subtabs share their parent's section; pane plus buttons explicitly stay in the source pane.
    createTab: (url = 'chrome://newtab/', title = 'New tab', parentTabId: string | null = null, {permanent = false, inSourcePane = false} = {}) => queued(async () => {
      const row = newTabRow(url, title, parentTabId, {permanent, inSourcePane});
      opening.add(row.id); emit();
      try {
        await repository.client.dispatch('putTabs', [row]);
        await select(row.id);
      } catch (error) { opening.delete(row.id); throw error; }
      return row;
    }),
    // Opens a tab in the source's stack. Unless focused, it becomes its pane's
    // visible tab without moving the selection. `guard` runs inside the queue
    // so a check of the current layout cannot race another change; when it
    // fails nothing opens and the result is undefined (not a user-facing error).
    openInPane: (url: string, title: string, sourceId: string, placement: PanePlacement = 'right', {focus = false, guard}: {focus?: boolean; guard?: () => boolean} = {}) => queued(async () => {
      await repository.refresh();
      if (guard && !guard()) return undefined;
      const state = repository.snapshot(), source = state.tabs.find(tab => tab.id === sourceId);
      if (!source) throw new Error('Tab no longer exists');
      const parent = state.tabs.find(tab => tab.id === stackId(source))!;
      const placed = placeInPane(state.tabs, sourceId, placement);
      const shifted = placed.tabs.filter((tab, index) => tab !== state.tabs[index]);
      const row: SavedTab = {id: crypto.randomUUID(), workspaceId: parent.workspaceId, url, title, parentTabId: parent.id, pane: placed.pane,
        temporary: isTemporary(parent) ? 1 : 0, windowId: parent.windowId ?? null, position: nextPosition([...state.tabs, ...state.folders])};
      opening.add(row.id); emit();
      try {
        await repository.client.dispatch('putTabs', [...shifted, row]);
        if (focus) await select(row.id);
        else {
          const recent = history[row.workspaceId] ||= [];
          recent.splice(selections[row.workspaceId] ? 1 : 0, 0, row.id);
          remember();
        }
      } catch (error) { opening.delete(row.id); throw error; }
      return row;
    }),
    // Web tabs load through the native API when live; others load when shown.
    navigateTab: (id: string, url: string) => queued(async () => {
      const row = repository.snapshot().tabs.find(tab => tab.id === id);
      if (!row) throw new Error('Tab no longer exists');
      if (isInternalTab(row.url) !== isInternalTab(url)) throw new Error('This tab cannot switch between a Hydra page and a web page; open a new tab instead.');
      const live = isInternalTab(url) ? undefined : (await bridge.snapshot()).find(tab => tab.id === id && tab.local);
      if (live) await api.tabs.navigate(live.nativeId, url);
      else if (row.url !== url) await repository.client.dispatch('putTabs', [{...row, url}]);
      emit();
    }),
    // Internal pages (no native tab) may change their own route in place, e.g.
    // a section within the Library. Web tabs navigate through the native API.
    replaceInternalUrl: (id: string, url: string, title: string) => {
      const internal = (key: string) => {const row = repository.snapshot().tabs.find(tab => tab.id === key); return row && isInternalTab(row.url) && isInternalTab(url) ? row : undefined;};
      if (!internal(id)) return Promise.reject(new Error('Only internal pages can change their route in place.'));
      return queued(async () => {
        const row = internal(id);
        if (row && (row.url !== url || row.title !== title)) await repository.client.dispatch('putTabs', [{...row, url, title}]);
        emit();
      });
    },
    setTabName: (id: string, name: string) => queued(async () => {
      await repository.client.dispatch('setTabName', {id, name});
      emit();
    }),
    renameTab: (id: string, title: string) => queued(async () => {
      const row = repository.snapshot().tabs.find(tab => tab.id === id);
      if (row && row.title !== title) await repository.client.dispatch('putTabs', [{...row, title}]);
      emit();
    }),
    removeFolder: (id: string, closeTabs: boolean) => queued(async () => {
      await repository.refresh();
      if (closeTabs) {
        const state = repository.snapshot(), descendants = folderTree(state).subtree(id);
        const members = state.tabs.filter(row => descendants.has(row.id));
        const currentNative = await bridge.snapshot();
        if (members.some(member => currentNative.some(tab => tab.id === member.id && !tab.local))) {
          throw new Error('Some tabs are open in another window. Remove this folder there, or keep its tabs.');
        }
        await requestCloseTabs(members.map(tab => tab.id));
        if (repository.snapshot().tabs.some(row => descendants.has(row.id))) {
          throw new Error('Some tabs are still open or closing. The folder has been kept.');
        }
      }
      await repository.client.dispatch('removeFolder', {id, onlyIfEmpty: closeTabs});
      remember();
    }),
    createFolder: (tabIds: string[], parentId: string | null = null) => queued(async () => {
      const id = crypto.randomUUID();
      await repository.client.dispatch('createFolder', {id, workspaceId, tabIds, parentId, name: 'New folder'});
      emit(); return id;
    }),
    updateFolder: (id: string, values: {name?: string; collapsed?: number}) => queued(async () => {
      await repository.client.dispatch('updateFolder', {id, ...values}); emit();
    }),
    moveItems: (input: MoveIntent) => queued(async () => {
      const selected=selections[workspaceId];
      await repository.client.dispatch('moveItems', input.kind === 'move' && input.temporary && me ? {...input, windowId: me} : input);
      const moved=repository.snapshot().tabs.find(row=>row.id===selected);
      if(moved&&moved.workspaceId!==workspaceId){workspaceId=moved.workspaceId;selections[workspaceId]=selected;}
      remember();
    }),
    moveSidebarItems: (input: SidebarMove) => queued(async () => {
      await repository.client.dispatch('moveSidebarItems', input); remember();
    }),
    placeTab: (input: TabPlacement) => queued(async () => {
      await repository.client.dispatch('placeTab', input); remember();
    }),
    promoteSubtab: (id: string, parentId: string) => queued(async () => {
      await repository.client.dispatch('promoteSubtab', {id, parentId});
      remember();
    }),
    reorderTab: (id: string, beforeId: string | null, sourceWorkspace = workspaceId) => queued(async () => {
      await repository.client.dispatch('reorderTab', {workspaceId: sourceWorkspace, id, beforeId});
      emit();
    }),
    moveItemsToWorkspace: (ids: string[], target: string, contextId = ids[0]) => queued(async () => {
      await repository.refresh();
      const state = repository.snapshot(), tree = folderTree(state);
      if (!ids.length) return;
      if (ids.some(id => !tree.byId.has(id)) || !state.workspaces.some(row => row.id === target)) throw new Error('Missing tab or workspace');
      const roots = tree.roots(ids).filter(id => tree.byId.get(id)!.workspaceId !== target);
      if (!roots.length) return;
      const selected = selections[workspaceId];
      const moved = new Set(roots.flatMap(id => [...tree.subtree(id)]));
      const targetTab = moved.has(contextId) && state.tabs.some(row => row.id === contextId) ? contextId
        : moved.has(selected) ? selected : selections[target];
      await repository.client.dispatch('moveSidebarItems', {ids: roots, workspaceId: target, folderId: null, beforeId: null});
      const tabs = repository.snapshot().tabs;
      for (const [workspace, tabId] of Object.entries(selections)) {
        if (!tabs.some(tab => tab.id === tabId && tab.workspaceId === workspace)) delete selections[workspace];
      }
      workspaceId = target;
      const next = tabs.find(tab => tab.id === targetTab && tab.workspaceId === target) || tabs.find(tab => tab.workspaceId === target && listed(tab));
      if (next) await select(next.id);
      else remember();
    }),
    moveTab: (id: string, target: string) => queued(async () => {
      const state = repository.snapshot();
      const row = state.tabs.find(tab => tab.id === id);
      if (!row || !state.workspaces.some(workspace => workspace.id === target)) throw new Error('Missing tab or workspace');
      await repository.client.dispatch('putTabs', [{...row, workspaceId: target, position: nextPosition([...state.tabs, ...state.folders])}]);
      if (selections[workspaceId] === id) delete selections[workspaceId];
      remember();
    }),
    closeTab: (id: string) => queued(() => closeTab(id)),
    /** Brings a page open in another window here. The selected tab is activated. */
    claimTab: (id: string) => queued(async () => {
      const instance = (await bridge.snapshot()).find(tab => tab.id === id);
      if (!instance) return;
      const nativeId = instance.local ? instance.nativeId : await moveHere(id);
      if (selections[workspaceId] === id) await api.tabs.activate(nativeId);
      await reconcile();
    }),
    /** Takes the visible pages other windows no longer show (window-presence.ts decides). */
    claimVisible: (ids: string[]) => queued(async () => {
      const instances = await bridge.snapshot();
      let moved = false;
      for (const id of ids) {
        if (!instances.some(tab => tab.id === id && !tab.local) || !windows.shouldClaim(id)) continue;
        const nativeId = await moveHere(id);
        if (selections[workspaceId] === id) await api.tabs.activate(nativeId);
        moved = true;
      }
      if (moved) await reconcile();
    }),
    // Close every root tab in this window's temporary section of the current workspace, with its subtabs.
    clearTemporaryTabs: () => queued(async () => {
      await repository.refresh();
      const state = repository.snapshot(), tree = folderTree(state);
      const targets = state.tabs.filter(tab => tab.workspaceId === workspaceId && !tree.parent(tab.id) && isTemporary(tab) && listed(tab) && !favorite(tab.id));
      const ids = new Set(targets.flatMap(tab => [...tree.subtree(tab.id)]));
      if ((await bridge.snapshot()).some(tab => ids.has(tab.id) && !tab.local)) throw new Error('Some temporary tabs are open in another window. Close them there first.');
      await requestCloseTabs(targets.map(tab => tab.id));
    }),

    dispose() { disposed = true; clearInterval(timer); api.changes.removeEventListener('change', onNativeChange); },
  };
}
