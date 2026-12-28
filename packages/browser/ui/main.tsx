import {TabName} from './tab-name';
import {stackId, stackPanes, visibleInPane} from './panes';
import {agentLayoutCommands, isPageCommand, startAgentLayoutHost, type PageCommand} from './agent-layout';
import {agentBrowserCommands, createBrowserControlState, createPermissionQueue, isBrowserCommand, shellToken, type AppTabs} from './agent-browser';
import {AgentControlIcon, AgentControlPill, AgentPermissionDialog} from './agent-browser-ui';
import {createTabAttention} from './tab-attention';
import {createAgentActivity} from './agent-activity';
import {createIntegrationViews} from './integrations';
import {matchIntegrationTab} from '../../integrations/src/bundled';
import {createCardDrag, type CardDragItem, type CardDropPoint, type PlacedCard} from '../../integrations/src/card-drag';
import type {IntegrationHost} from '../../integrations/src/ui';
import {WhiteboardPicker} from './whiteboard-picker';
import {AppFrame, type AppEvents, type AppFrameControl} from '../../app-kit/src/frame';
import {appIdFromUrl, appUrl, parseAppUrl} from '../../app-kit/src/tabs';
import {contributionRouteFor} from '../../app-kit/src/protocol';
import type {IntegrationLauncherResult} from '../../integrations/src/registry';
import type {CardContribution} from '../../whiteboard/src/editor';
import {boardRpc} from '../../whiteboard/src/bridge';
import type {Installed} from './apps-panel';
import {AppsPanel} from './apps-panel';
import {BookmarksPage} from './bookmarks-page';
import {bookmarksManagerUrl} from './bookmark-url';
import {SettingsPanel} from './settings-panel';
import {prepareStartupTheme, syncStartupTheme} from './startup-theme';
import {createItemDrag} from './item-drag';
import {ItemMoveDialog} from './item-move-dialog';
import {checkSpelling} from '../../agents/src/spelling';
import {foldersQuery, folderTabsQuery} from './folder-model';
import {boardIdFromUrl, boardUrl, type Card} from '../../whiteboard/src/model';
import {WhiteboardBrowser} from './whiteboard-browser';
import {WhiteboardEditor} from '../../whiteboard/src/editor';
import {setTrackpadFingers, trackpadFingers} from '../../whiteboard/src/trackpad-mode';
import {openRepository as openWhiteboards} from '../../whiteboard/src/repository';
import {openBrowserPersistence as openWhiteboardPersistence} from '../../whiteboard/src/persistence';
import {AGENT_PAGE_TITLE, agentIdFromUrl, agentPageTitle, agentTabUrl, migrateAgentUrl} from '../../agents/src/tabs';
import {api as agentApi, configureAgentTransport, browserAgentTransport} from '../../agents/src/client';
import {linkDescription, linkPage} from '../../agents/src/link-preview';
import {BROWSER_SIZE, type LinkPreviewHost} from '../../whiteboard/src/link-card';
import {For, Show, createEffect, createMemo, createResource, createSignal, onCleanup, onMount, type Accessor} from 'solid-js';
import {render} from 'solid-js/web';
import {createGatewayQuery} from '@438d/hyapp/solid';
// These modules are served by Chromium; keep them external to the npm bundle.
// @ts-ignore Chromium-provided bridge
import {sendWithPromise, addWebUiListener, removeWebUiListener} from 'chrome://resources/js/cr.js';
// @ts-ignore Chromium-provided native capabilities
import {loadTimeData} from 'chrome://resources/js/load_time_data.js';
// @ts-ignore Local Chromium adapter
import {connect, diagnostic} from './api.js';
// @ts-ignore Local Chromium adapter
import {createLayout} from './layout.js';
import {createController, type NativeTab} from './controller';
import {createWindowPresence, windowIdentity} from './window-presence';
import {TabElsewhere} from './tab-elsewhere';
import {storedFaviconUrl, tabFaviconUrl} from './tab-icon-spec';
import {FloatingLayer} from './floating-windows';
import {clampFloating, floatingOnScreen, floatingSnapshotRow, floatingWindowsQuery, nextFloatingZ, type FloatingPatch, type FloatingWindow} from './floating-model';
import {openBrowserPersistence, openRepository} from './repository';
import {listedInWindow, preferencesQuery, tabsQuery, workspaceQuery, type Workspace, type SavedTab} from './model';
import {defaultReaderAppearance, readerAppearanceSchema, type ReaderAppearance} from '../../epub/src/model';
import {CaptureWidget} from '../../factory/widget/capture-widget';
declare const __FACTORY_DEV__: boolean;
import {WhiteboardIconPicker} from './whiteboard-icon-picker';
import {EmojiPicker} from './emoji-picker';
import {agentPages, createAgentThemePublisher} from './agent-page-theme';
import {DEFAULT_HUE} from './workspace-appearance';
import {WorkspaceBar} from './workspace-bar';
import {createWorkspaceSwipe} from './workspace-swipe';
import {FavoritesGrid} from './favorites-grid';
import {SidebarMenu} from './sidebar-menu';
import {createExtensionHost} from './extensions';
import {createExtensionMenu} from './extension-menu';
import {installTooltips} from './tooltip';
import {createShortcutRegistry} from './shortcuts';
import {createSidebarCollapse} from './sidebar-collapse';
import {favoriteExtensionId, favoritesQuery} from './favorite-model';
import {bookmarkFoldersQuery, bookmarkSuggestions, bookmarksQuery} from './bookmark-model';
import type {BookmarkControls} from './bookmark-popover';
import {SidebarResizer} from './sidebar-resizer';
import {PaneResizer} from './pane-resizer';
import {paneFractions, paneOffsets} from './pane-sizes';
import {SubtabBar} from './subtab-bar';
import {createKeptViews} from './kept-views';
import {SidebarTabs} from './sidebar-tabs';
import {TabIcon, TabIconContext} from './tab-icon';
import {NewTabPopup, type LaunchPlacement} from './new-tab-popup';
import type {Suggestion} from './new-tab-model';
import {NavigationBar} from './navigation-bar';
import {Button, Dialog, Field, HuePicker, Icon, IconButton, Input, Segmented, Select, createTheme, type ThemeMode} from './design-system';

window.addEventListener('error', event => diagnostic('error', {message: event.message}));
window.addEventListener('unhandledrejection', event => diagnostic('rejection', {message: String(event.reason?.stack || event.reason)}));
// Chromium reports touchpad pinch as ctrl+wheel and zooms the whole shell
// viewport unless cancelled. Cancel only the default so canvas and image-viewer
// handlers still receive the event; embedded pages zoom in their own viewport.
window.addEventListener('wheel', event => {if (event.ctrlKey) event.preventDefault();}, {capture: true, passive: false});

async function start() {
  prepareStartupTheme();
  if (location.pathname === '/external-link-chooser') {
    const {startExternalLinkChooser} = await import('./external-link-chooser');
    return startExternalLinkChooser();
  }
  if (location.pathname === '/app-preview-host') {
    const {startAppPreviewHost} = await import('./app-preview-host');
    return startAppPreviewHost();
  }
  // The shell is a fixed viewport; only its nested lists and embedded pages scroll.
  for (const element of [document.documentElement, document.body]) {
    element.style.overflow = 'clip';
    element.style.overscrollBehavior = 'none';
    element.style.height = '100%';
    element.style.margin = '0';
  }
  const app = document.querySelector('webui-browser-app') as any;
  // Hide before upgrading the upstream element: its controls render while our
  // native connections, repositories and stylesheet are still loading. Opacity
  // preserves surface layout and cannot be overridden by visible descendants.
  app.style.opacity = '0';
  app.inert = true;
  // @ts-ignore Chromium-generated module
  await import('../webui_browser.js');
  await app.updateComplete;
  const {api, region} = await connect(app);
  const layout = createLayout(api, region);
  const agentTransport = browserAgentTransport(message => sendWithPromise('hydraAgentRequest', message),
    loadTimeData.valueExists('hydraAgentWorker') && loadTimeData.getBoolean('hydraAgentWorker'));
  configureAgentTransport(agentTransport);
  const appRpc = boardRpc(agentTransport, '/apps');
  const appEvents: AppEvents = receive => {
    const listener = addWebUiListener('hydra-app-event', (json: string) => receive(JSON.parse(json)));
    return () => removeWebUiListener(listener);
  };
  const previewSource = (code: string) => 'chrome-untrusted://hydra-whiteboard-preview/?' + encodeURIComponent(code);
  // Installed apps use a separate isolated source with a normal web network policy.
  const appSource = (code: string) => 'chrome-untrusted://hydra-app/?' + encodeURIComponent(code);
  const channel = new BroadcastChannel('hydra-workspaces');
  const repository = await openRepository(await openBrowserPersistence(), () => channel.postMessage('changed'));
  // Raw-byte channel for board files: range reads by capability URL and staged uploads.
  const boardFiles = loadTimeData.valueExists('hydraBoardFiles') && loadTimeData.getBoolean('hydraBoardFiles') ? {
    url: (boardId: string, sha256: string, byteSize: number) => sendWithPromise('hydraBoardFileUrl', boardId, sha256, byteSize) as Promise<string>,
    releaseUrl: loadTimeData.valueExists('hydraReleaseBoardFiles') ? (url: string) => {void sendWithPromise('hydraReleaseBoardFileUrl', url);} : undefined,
    stage: async (uploadId: string, offset: number, data: ArrayBuffer) => {await sendWithPromise('hydraStageFile', uploadId, offset, data);},
  } : undefined;
  const whiteboards = await openWhiteboards(agentTransport, await openWhiteboardPersistence(), undefined, boardFiles);
  const [boardRevision, setBoardRevision] = createSignal(0);
  whiteboards.subscribe(() => setBoardRevision(value => value + 1));
  const [error, setError] = createSignal('');
  const report = (cause: unknown) => { setError(String(cause)); diagnostic('workspace-error', {message: String(cause)}); };
  // Earlier builds drew conversations inside the shell under hydra-agent://.
  // They are native pages now (ui/agent-page.tsx); rewrite saved addresses
  // before the controller opens native tabs for them.
  const legacyAgentTabs = repository.snapshot().tabs.flatMap(tab => {const url = migrateAgentUrl(tab.url); return url ? [{...tab, url}] : [];});
  if (legacyAgentTabs.length) await repository.client.dispatch('putTabs', legacyAgentTabs);
  for (const row of repository.snapshot().floatingWindows) {
    const url = migrateAgentUrl(row.url);
    if (url) await repository.client.dispatch('patchFloatingWindow', {id: row.id, patch: {url}});
  }
  // Browser and conversation cards (and floating windows) own embedded native tabs.
  // Retain ownership after deletion until native closure has completed, so a
  // delayed close/beforeunload cannot promote a card into a sidebar tab.
  // Floating windows that show web pages own embedded tabs the same way (ui/floating-windows.tsx).
  const browserCards = new Set([...whiteboards.browserCardIds(), ...repository.snapshot().floatingWindows.map(row => row.id)]);
  // Windows share saved tabs; each live page renders in one window at a time (ui/window-presence.ts).
  const presence = createWindowPresence({id: windowIdentity(sessionStorage), channel: new BroadcastChannel('hydra-windows')});
  window.addEventListener('focus', () => presence.focus());
  window.addEventListener('pagehide', () => presence.dispose());
  const controller = await createController(repository, api, {
    snapshot: () => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>,
    bind: (nativeId, id) => sendWithPromise('hydraBindTab', nativeId, id),
    activate: id => sendWithPromise('hydraActivateTab', id),
    blockAutoplay: (nativeId, url) => sendWithPromise('hydraBlockAutoplay', nativeId, url),
    moveHere: id => sendWithPromise('hydraMoveTabHere', id),
  }, report, id => browserCards.has(id), {id: presence.id, shouldClaim: presence.shouldClaim, live: presence.live, isAdopter: presence.isAdopter,
    announce: presence.announce, departed: presence.departed});
  // Cards and floating windows tell other windows which pages they render.
  const embeddedPresence = new Map<string, 'shown' | 'wanted'>();
  const [embeddedRevision, setEmbeddedRevision] = createSignal(0);
  const cardPresence = {changes: presence.changes, mark(id: string, state: 'shown' | 'wanted' | null) {
    if ((embeddedPresence.get(id) ?? null) === state) return;
    if (state) embeddedPresence.set(id, state); else embeddedPresence.delete(id);
    setEmbeddedRevision(value => value + 1);
  }};
  // A closed window's temporary tabs need an adopter; pages it showed may now come here.
  presence.changes.addEventListener('change', () => {void controller.reconcile().catch(report);});
  // Diff only whiteboard cards: floating windows close their tabs themselves.
  let previousBrowserCards = new Set(whiteboards.browserCardIds());
  whiteboards.subscribe(() => {
    const current = new Set(whiteboards.browserCardIds());
    for (const id of current) browserCards.add(id);
    for (const id of previousBrowserCards) if (!current.has(id)) void controller.closeEmbeddedTab(id).catch(report);
    previousBrowserCards = current;
  });
  channel.onmessage = () => { void controller.reconcile().catch(report); };
  // Web link card previews. A pasted URL without a suitable image is loaded in a
  // short-lived hidden tab, owned like a browser card, for a screenshot thumbnail.
  const linkPreview: LinkPreviewHost = {
    describe: page => linkDescription(page),
    async page(url, cardId) {
      if (cardId) return linkPage(url, cardId);
      const fetched = await linkPage(url).catch(() => undefined);
      if (fetched?.image) return fetched;
      const id = crypto.randomUUID();
      browserCards.add(id);
      try {
        await controller.ensureEmbeddedTab(id, url, {blockAutoplay: true});
        const live = await linkPage(url, id, {hidden: true});
        return {...fetched, ...live, title: live.title || fetched?.title, description: fetched?.description || live.description, url};
      } catch (error) {if (fetched) return fetched; throw error;}
      finally {await controller.closeEmbeddedTab(id).catch(report); browserCards.delete(id);}
    },
  };
  // Tab conversations open and read panes beside themselves through the agent worker.
  // Agents also ask here to describe, load and open tabs they control, and for the user's permission.
  const agentWorker = loadTimeData.valueExists('hydraAgentWorker') && loadTimeData.getBoolean('hydraAgentWorker');
  const browserPermissions = createPermissionQueue();
  // App tab views live in the Shell component; it installs them here once mounted.
  let appTabs: AppTabs | undefined;
  const appTabsUnavailable = () => Promise.reject(new Error('Hydra is still starting. Try again in a moment.'));
  shellToken();
  async function openAgent(id: string, parentTabId: string | null = null, inSourcePane = false) {
    const existing = repository.snapshot().tabs.find(tab => agentIdFromUrl(tab.url) === id);
    if (existing) await controller.selectTab(existing.id);
    else await controller.createTab(agentTabUrl(id), AGENT_PAGE_TITLE, parentTabId, {inSourcePane});
  }
  // Conversation pages run in their own renderer; the worker relays what they
  // need from a window (agents/server/agent-page.mjs).
  async function pageCommands(command: PageCommand) {
    if (command.type === 'pageFlush') {await whiteboards.flush(); return null;}
    // Open another conversation beside the one that asked: its tab, the tab
    // its floating window is pinned to, or the board tab holding its card.
    const state = repository.snapshot(), from = command.sessionId;
    const tab = state.tabs.find(row => agentIdFromUrl(row.url) === from);
    const pinned = state.floatingWindows.find(row => agentIdFromUrl(row.url) === from)?.pinnedTabId;
    const board = !tab && !pinned ? whiteboards.snapshot().find(row => row.cards.some(card => card.sessionId === from)) : undefined;
    const boardTab = board && state.tabs.find(row => boardIdFromUrl(row.url) === board.id);
    await openAgent(command.id, tab?.id ?? pinned ?? boardTab?.id ?? null);
    return null;
  }
  if (agentWorker) {
    const floatingRows = () => repository.snapshot().floatingWindows;
    const layoutCommands = agentLayoutCommands(controller, () => repository.snapshot().tabs, floatingRows);
    const browserCommands = agentBrowserCommands(controller, () => repository.snapshot().tabs, () => repository.snapshot().workspaces, browserPermissions.ask,
      {control: tabId => appTabs ? appTabs.control(tabId) : appTabsUnavailable(), navigate: (tabId, route) => appTabs ? appTabs.navigate(tabId, route) : appTabsUnavailable()}, floatingRows, {
        boards: whiteboards.snapshot,
        // A page that is already live (here, parked, or in another window) stays as it is.
        async load(cardId, url) {
          const native = await sendWithPromise('hydraNativeTabs') as NativeTab[];
          if (!native.some(tab => tab.id === cardId)) await controller.ensureEmbeddedTab(cardId, url, {blockAutoplay: true});
        },
      });
    startAgentLayoutHost((path, body) => agentTransport.request(path, body), appEvents, command => isPageCommand(command) ? pageCommands(command) : isBrowserCommand(command) ? browserCommands(command) : layoutCommands(command));
  }
  // One shortcut table per window, mirrored into the native one (patch 0036).
  const shortcuts = createShortcutRegistry({target: window, native: list => sendWithPromise('hydraSetShortcuts', list)
    .then((ok: boolean) => {if (!ok) report(new Error('The browser rejected the keyboard shortcuts.'));}, report)});
  Object.defineProperty(window, 'hydra', {value: Object.freeze({...api, layout,
    shortcuts: {register: shortcuts.register, rebind: shortcuts.rebind, list: shortcuts.list, display: shortcuts.display},
    apps: {request: appRpc}, workspaces: controller, whiteboards: {snapshot: whiteboards.snapshot, client: whiteboards.client, refresh: whiteboards.refresh, uploadFile: whiteboards.uploadFile, uploadBlob: whiteboards.uploadBlob, fileUrl: whiteboards.fileUrl, native: whiteboards.native, readFile: whiteboards.readFile, importBoard: whiteboards.importBoard}, database: {snapshot: repository.snapshot, client: repository.client},
  })});
  const style = document.createElement('link');
  style.rel = 'stylesheet'; style.href = 'hydra/shell.css';
  await new Promise<void>((resolve, reject) => {
    style.onload = () => resolve(); style.onerror = () => reject(new Error('Shell stylesheet failed to load'));
    app.shadowRoot.append(style);
  });
  const mount = document.createElement('div');
  mount.id = 'hydra-shell'; app.shadowRoot.append(mount);
  // App views live here while their card or tab is not shown (ui/kept-views.tsx).
  // It sits inside #hydra-shell so parked views inherit the same styles.
  const parkedViews = document.createElement('div');
  parkedViews.className = 'kept-views-parking'; parkedViews.setAttribute('aria-hidden', 'true');
  // Hydra's own bookmarks (ui/bookmark-model.ts) lead; native search adds history
  // and the web search row. Chromium bookmarks are not used, even from older builds.
  const searchAddresses = async (query: string) => {
    if (!loadTimeData.valueExists('hydraLauncherSearch') || !loadTimeData.getBoolean('hydraLauncherSearch'))
      throw new Error('Rebuild Hydra to enable bookmark, history, and web search.');
    const native = await (sendWithPromise('hydraLauncherSearch', query) as Promise<Suggestion[]>);
    return [...bookmarkSuggestions(repository.snapshot().bookmarks, query), ...native.filter(row => row.kind !== 'bookmark')];
  };
  const act = (action: () => unknown) => { setError(''); Promise.resolve().then(action).catch(report); };
  // Reveal the shell once the sidebar has its data, so rows like the divider and New tab don't shift after startup.
  let markSidebarLoaded!: () => void;
  const sidebarLoaded = new Promise<void>(resolve => {markSidebarLoaded = resolve;});
  function Shell() {
    const activity = createAgentActivity(agentApi);
    // Floating windows (ui/floating-windows.tsx), shown by workspace and pin below.
    const floatingQuery = createGatewayQuery(repository.client, floatingWindowsQuery);
    const allFloating = createMemo(() => (floatingQuery.data() || []).map(row => floatingSnapshotRow(row)));
    const floatingSession = (row: FloatingWindow) => agentIdFromUrl(row.url);
    const browserControl = agentWorker ? createBrowserControlState((path, body) => agentTransport.request(path, body), appEvents) : {get: () => undefined, release: async () => {}};
    const tabSessions = (tab: SavedTab) => {
      const session = agentIdFromUrl(tab.url);
      if (session) return [session];
      // Conversations floating on a tab count toward its activity.
      const pinned = allFloating().filter(row => row.pinnedTabId === tab.id).flatMap(row => floatingSession(row) || []);
      const board = boardIdFromUrl(tab.url);
      boardRevision();
      return [...pinned, ...(board ? (whiteboards.get(board)?.cards || []).filter(card => card.kind === 'conversation' && card.sessionId).map(card => card.sessionId!) : [])];
    };
    const unread = createTabAttention({tabs: () => tabs.data() || [], selected: () => selection().selectedId,
      sessions: tabSessions, completed: activity.completed, ready: activity.ready});
    const tabWorking = (tab: SavedTab) => tabSessions(tab).some(id => activity.active().has(id));
    const folders = createGatewayQuery(repository.client, foldersQuery);
    const memberships = createGatewayQuery(repository.client, folderTabsQuery);
    const selectedApp = () => appIdFromUrl(tabs.data()?.find(tab => tab.id === selection().selectedId)?.url || '');
    // Keyed by tab, not app: two tabs of one app keep separate routes.
    const appTab = (tabId: string) => parseAppUrl(tabs.data()?.find(tab => tab.id === tabId)?.url || '');
    // An app's route lives in its tab URL, so switching away and back restores it.
    const saveAppRoute = (tabId: string, id: string, route: string) => {
      const tab = repository.snapshot().tabs.find(row => row.id === tabId);
      if (tab && appIdFromUrl(tab.url) === id) act(() => controller.replaceInternalUrl(tabId, appUrl(id, route), tab.title));
    };
    const [appsOpen, setAppsOpen] = createSignal(false);
    const [manageAppId, setManageAppId] = createSignal('');
    const [installedApps, {refetch: refreshApps}] = createResource(() => appRpc<Installed[]>({type: 'list'}));
    const installedApp = (url: string) => installedApps()?.find(app => app.id === appIdFromUrl(url));
    const stopAppUpdates = appEvents(event => {if (event.appId) void refreshApps();});
    onCleanup(stopAppUpdates);
    const manageApp = (url: string) => {setManageAppId(appIdFromUrl(url) || ''); setAppsOpen(true);};
    // Installed modules contribute launcher rows and whiteboard add-card items.
    // Each opens one of the module's own routes; `{uuid}` makes it a new resource.
    const launcherContributions = (query: string): IntegrationLauncherResult[] => {
      const value = query.trim().toLowerCase();
      return (installedApps() || []).flatMap(installed => (installed.manifest.contributes?.launcher || [])
        .filter(item => !value || `${item.title} ${item.detail || ''} ${installed.manifest.name}`.toLowerCase().includes(value))
        .map(item => ({id: `${installed.id}:${item.id}`, integrationId: installed.id, title: item.title, detail: item.detail || installed.manifest.name, url: appUrl(installed.id, contributionRouteFor(item.route))})));
    };
    const cardContributions = (): CardContribution[] => (installedApps() || []).flatMap(installed => (installed.manifest.contributes?.boardMenu || []).map(item => ({
      id: `${installed.id}:${item.id}`, title: item.title,
      card: () => ({kind: 'app' as const, content: appUrl(installed.id, contributionRouteFor(item.route)), width: item.width ?? 720, height: item.height ?? 480}),
    })));
    // App cards and app tabs keep one running AppFrame each, so switching tabs or
    // boards does not reload them. Keys include the app id so a changed app restarts.
    type KeptApp = {id: string; route?: string; onRoute: (route: string) => void; onName?: (name: string) => void; openLink: (url: string) => void};
    const appNames = new Map<string, string>();
    // Agents controlling app tabs act through each running view's control.
    const appControls = new Map<string, AppFrameControl>();
    const keptApps = createKeptViews<KeptApp>(parkedViews, (key, props) => <AppFrame id={props().id} route={props().route}
      onRoute={route => props().onRoute(route)} onName={name => {appNames.set(key, name); props().onName?.(name);}}
      rpc={appRpc} events={appEvents} previewSource={appSource} openLink={url => props().openLink(url)} control={control => appControls.set(key, control)}/>);
    const keptApp = (key: string, props: KeptApp) => {
      // The app reports its name once on open; replay it to a remounted card.
      const name = appNames.get(key); if (name) props.onName?.(name);
      return keptApps.view(key, props);
    };
    const appCardKey = (cardId: string, url: string) => `card:${cardId}:${appIdFromUrl(url)}`;
    const appTabKey = (tabId: string, id: string) => `tab:${tabId}:${id}`;
    const appFloatingKey = (windowId: string, id: string) => `float:${windowId}:${id}`;
    createEffect(() => {
      const rows = tabs.data(); boardRevision();
      if (!rows) return;
      const keys = new Set([...rows.flatMap(tab => {const id = appIdFromUrl(tab.url); return id ? [appTabKey(tab.id, id)] : [];}),
        ...whiteboards.appCards().map(card => appCardKey(card.id, card.url)),
        ...allFloating().flatMap(row => {const id = appIdFromUrl(row.url); return id ? [appFloatingKey(row.id, id)] : [];})]);
      keptApps.retain(keys);
      for (const key of appNames.keys()) if (!keys.has(key)) appNames.delete(key);
      for (const key of appControls.keys()) if (!keys.has(key)) appControls.delete(key);
    });
    const appTabProps = (tabId: string, id: string): KeptApp => ({id, get route() {return appTab(tabId)?.route;}, onRoute: route => saveAppRoute(tabId, id, route),
      openLink: url => act(() => controller.createTab(url, 'New tab', tabId))});
    const appTabOf = (tabId: string) => {
      const tab = repository.snapshot().tabs.find(row => row.id === tabId), id = tab && appIdFromUrl(tab.url);
      if (!tab || !id) throw new Error('That tab is not an app tab.');
      return {tab, id};
    };
    appTabs = {
      async control(tabId) {
        const {id} = appTabOf(tabId), key = appTabKey(tabId, id);
        // An app tab the user has not opened yet starts parked, off screen.
        keptApps.ensure(key, appTabProps(tabId, id));
        // Wait until the app has rendered, not just connected, so the first
        // snapshot is not of an empty page. A busy app gets 5 s past connecting.
        let connected: number | undefined;
        for (const started = Date.now(); Date.now() - started < 20_000; await new Promise(resolve => setTimeout(resolve, 100))) {
          const control = appControls.get(key);
          if (!control?.running()) continue;
          connected ??= Date.now();
          if (control.settled() || Date.now() - connected > 5000) return control;
        }
        throw new Error('The app did not start. Read apps_logs for its errors.');
      },
      async navigate(tabId, route) {
        const {tab, id} = appTabOf(tabId);
        await controller.replaceInternalUrl(tabId, appUrl(id, route), tab.title);
      },
    };
    onCleanup(() => {appTabs = undefined;});
    // Conversations are Hydra pages with no history or address to show, so they fill their pane to the top.
    const hasNavigationBar = (tab: NativeTab | undefined) => !!tab && !agentIdFromUrl(tab.url);
    const selectedAgent = () =>agentIdFromUrl(tabs.data()?.find(tab => tab.id === selection().selectedId)?.url || '');
    const [settingsOpen, setSettingsOpen] = createSignal(false);
    const [newTabOpen, setNewTabOpen] = createSignal(false);
    const [newTabParent, setNewTabParent] = createSignal<string | null>(null);
    const [newTabSource, setNewTabSource] = createSignal<string | null>(null);
    const [newTabInSourcePane, setNewTabInSourcePane] = createSignal(false);
    // Where the launcher opens its result: a tab, or a floating window pinned to
    // the tab focused when it opened (launchTarget) or floating over every tab.
    const [launchPlacement, setLaunchPlacement] = createSignal<LaunchPlacement>('tab');
    const [launchTarget, setLaunchTarget] = createSignal<string | null>(null);
    function openFloatingLauncher() {
      openNewTab();
      setLaunchPlacement(launchTarget() ? 'pinned' : 'floating');
    }
    function openNewTab(source: string | null = null, inSourcePane = false) {
      setLaunchPlacement('tab'); setLaunchTarget(selection().selectedId || null);
      setNewTabInSourcePane(inSourcePane);
      const tab = repository.snapshot().tabs.find(tab => tab.id === source);
      setNewTabSource(source); setNewTabParent(tab ? stackId(tab) : null); setNewTabOpen(true);
    }
    const creationSource = () => {
      const source = repository.snapshot().tabs.find(tab => tab.id === newTabSource());
      return source && stackId(source) === newTabParent() ? source.id : newTabParent();
    };
    const creationInSourcePane = () => newTabInSourcePane() && creationSource() === newTabSource();
    const boardTitle = (url: string) => { if (appIdFromUrl(url)) return installedApp(url)?.manifest.name; boardRevision(); const id = boardIdFromUrl(url); return id ? whiteboards.title(id) : undefined; };
    // A conversation page reports its address as its title until it loads.
    const realTabTitle = (tab: SavedTab) => boardTitle(tab.url) || (agentIdFromUrl(tab.url) ? agentPageTitle(tab.title, tab.url) || AGENT_PAGE_TITLE : tab.title) || 'New tab';
    const displayTabTitle = (tab: SavedTab) => tab.customName || realTabTitle(tab);
    async function saveTabName(tab: SavedTab, name: string) {
      const board = boardIdFromUrl(tab.url), app = appIdFromUrl(tab.url), session = agentIdFromUrl(tab.url);
      if (board || app || session) {
        if (!name) return; // Underlying items retain their current name when cleared.
        if (board) await whiteboards.change({type: 'rename', id: board, title: name});
        else if (app) {await appRpc({type: 'update', id: app, name}); await refreshApps();}
        else {
          await agentApi(`/sessions/${session}/title`, {title: name});
          for (const row of repository.snapshot().tabs.filter(row => agentIdFromUrl(row.url) === session)) await controller.renameTab(row.id, name);
        }
      } else await controller.setTabName(tab.id, name);
    }
    const iconContext = {appIcon: (id: string) => {const app = installedApps()?.find(app => app.id === id); return app?.icon ?? app?.manifest.icon;}, boardEmoji: (id: string) => {boardRevision(); return whiteboards.summary(id)?.emoji;}};
    // A tab being opened counts as live, so it never shows a stored icon.
    const liveTab = (id: string) => selection().native.find(native => native.id === id) || (selection().opening.includes(id) ? {} : undefined);
    const renderTabIcon = (tab: SavedTab) => <TabIcon url={tab.url} favicon={tabFaviconUrl(tab.url, liveTab(tab.id))}/>;
    const selectedBoard = () => boardIdFromUrl(tabs.data()?.find(tab => tab.id === selection().selectedId)?.url || '');
    async function createWhiteboard(parentTabId: string | null = null, inSourcePane = false) {
      const id = crypto.randomUUID();
      await whiteboards.change({type: 'create', id});
      await controller.createTab(boardUrl(id), 'Whiteboard', parentTabId, {permanent: true, inSourcePane});
    }
    const selectedInternal = () => {
      const url = tabs.data()?.find(tab => tab.id === selection().selectedId)?.url || '';
      return matchIntegrationTab(url) ? url : '';
    };
    // Whiteboard services shared by every integration (integrations/src/ui.ts).
    const cardDrag = createCardDrag({layer: () => mount});
    const boardChoices = () => {
      boardRevision();
      const state = repository.snapshot(), open = new Set(state.tabs.filter(tab => tab.workspaceId === selection().workspaceId).map(tab => boardIdFromUrl(tab.url)));
      return whiteboards.snapshot().map(board => ({id: board.id, title: board.title, open: open.has(board.id)}));
    };
    async function placeCard(boardId: string, card: PlacedCard) {
      const id = boardId || crypto.randomUUID();
      if (!boardId) await whiteboards.change({type: 'create', id});
      const existing = whiteboards.get(id)?.cards || [];
      await whiteboards.change({type: 'putCard', id, card: {id: crypto.randomUUID(), kind: 'integration', content: card.content, width: card.width, height: card.height,
        x: existing.length ? Math.max(...existing.map(card => card.x + card.width)) + 40 : 60, y: 60}});
      if (!repository.snapshot().tabs.some(tab => tab.url === boardUrl(id))) await controller.createTab(boardUrl(id), whiteboards.title(id) || 'Whiteboard', null, {permanent: !boardId});
    }
    // Tabs dragged from the sidebar or a subtab bar become whiteboard cards.
    // The sidebar drag covers the window with its own layer, so look beneath it.
    const boardAt = (point: CardDropPoint) => cardDrag.targetAt(point, element => !!element.closest('.item-drag-layer'));
    function cardForTab(tab: SavedTab): Omit<CardDragItem, 'title'> | undefined {
      const session = agentIdFromUrl(tab.url);
      if (session) return {kind: 'conversation', sessionId: session, content: '', width: 520, height: 600};
      if (appIdFromUrl(tab.url)) return {kind: 'app', content: tab.url, width: 720, height: 480};
      // Whiteboards, books and other Hydra pages stay tabs.
      if (matchIntegrationTab(tab.url)) return undefined;
      try {if (['http:', 'https:', 'about:', 'chrome:', 'chrome-extension:'].includes(new URL(tab.url).protocol)) return {kind: 'browser', content: tab.url, ...BROWSER_SIZE};}
      catch {/* Not a page a card can show. */}
    }
    const draggableTab = (ids: string[]) => {
      const tab = ids.length === 1 ? repository.snapshot().tabs.find(row => row.id === ids[0]) : undefined;
      return tab && cardForTab(tab) ? tab : undefined;
    };
    // Cards whose page moved in live from a tab. Blocking autoplay on a loaded
    // page reloads it, so these keep the page as the user left it.
    const movedPages = new Set<string>();
    async function dropTabOnBoard(tabId: string, point: CardDropPoint) {
      const tab = repository.snapshot().tabs.find(row => row.id === tabId), card = tab && cardForTab(tab), target = boardAt(point);
      if (!tab || !card || !target) return;
      const item: CardDragItem = {...card, id: crypto.randomUUID(), title: tab.title};
      // Apps and conversations reopen in their card from their address.
      if (card.kind !== 'browser') {await target.drop(item, point); await controller.closeTab(tabId); return;}
      // A web page moves live: its native tab takes the card's identity before the card asks for it.
      browserCards.add(item.id!); movedPages.add(item.id!);
      const moved = await controller.embedTab(tabId, item.id!);
      try {await target.drop(item, point);}
      catch (error) {
        const restored = moved && await controller.adoptEmbeddedTab(item.id!, tab.url, tab.title, tab.parentTabId);
        if (restored) await controller.selectTab(restored.row.id);
        throw error;
      }
      if (!moved) await controller.closeTab(tabId);
    }
    // A card opens as a regular tab beside the board's tab. Moving takes it off the board, and a live web page keeps its state;
    // otherwise the card stays and the tab loads a fresh copy.
    async function openCardAsTab(card: Card, boardId: string, parentTabId: string | null, move: boolean) {
      const remove = () => move ? whiteboards.change({type: 'removeCard', id: boardId, cardId: card.id}) : undefined;
      if (card.kind === 'conversation' && card.sessionId) {await openAgent(card.sessionId, parentTabId); await remove(); return;}
      if (card.kind === 'app') {await controller.createTab(card.content, installedApp(card.content)?.manifest.name || 'App', parentTabId); await remove(); return;}
      if (card.kind !== 'browser') return;
      if (!move) {await controller.createTab(card.content, 'New tab', parentTabId); return;}
      const adopted = await controller.adoptEmbeddedTab(card.id, card.content, 'New tab', parentTabId);
      if (!adopted) {await controller.createTab(card.content, 'New tab', parentTabId); await remove(); return;}
      // Removing the card parks its page; then return it to the tab layout, which skips embedded pages.
      await remove();
      await new Promise(resolve => requestAnimationFrame(resolve));
      const view = api.tabs.surface(adopted.nativeId);
      if (view) {api.tabs.park(adopted.nativeId); delete view.dataset.hydraEmbedded; view.inert = false; view.removeAttribute('style');}
      await controller.selectTab(adopted.row.id);
    }
    const integrationHost: IntegrationHost = {cardDrag, boards: boardChoices, placeCard,
      BoardPicker: props => <WhiteboardPicker {...props} boards={boardChoices()}/>};
    // Book reader contrast, font and size live in the profile's HyDB preferences row.
    const preferenceRows = createGatewayQuery(repository.client, preferencesQuery);
    const readerAppearance = createMemo((): ReaderAppearance => {
      const row = preferenceRows.data()?.find(item => item.id === 'profile');
      // Each unset or invalid field falls back to its own default.
      const pick = <K extends keyof ReaderAppearance>(key: K, value: unknown) => {
        const parsed = readerAppearanceSchema.shape[key].safeParse(value); return (parsed.success ? parsed.data : defaultReaderAppearance[key]) as ReaderAppearance[K];
      };
      return {contrast: pick('contrast', row?.readerContrast), font: pick('font', row?.readerFont), size: pick('size', row?.readerFontSize)};
    }, defaultReaderAppearance, {equals: (a, b) => a.contrast === b.contrast && a.font === b.font && a.size === b.size});
    const bookmarkRows = createGatewayQuery(repository.client, bookmarksQuery), bookmarkFolderRows = createGatewayQuery(repository.client, bookmarkFoldersQuery);
    // The bookmark manager is a single tab: reuse an open one.
    const openBookmarks = () => act(async () => {
      const existing = repository.snapshot().tabs.find(tab => tab.url === bookmarksManagerUrl && tab.workspaceId === selection().workspaceId);
      if (existing) await controller.selectTab(existing.id); else await controller.createTab(bookmarksManagerUrl, 'Bookmarks');
    });
    const makeIntegrationViews = (source: () => string, replace?: (url: string, title: string) => unknown) => createIntegrationViews({
      agentRequest: agentApi, readerAppearance, setReaderAppearance: value => act(() => repository.client.dispatch('setReaderAppearance', value)),
      replace: (url, title) => act(() => replace ? replace(url, title) : controller.replaceInternalUrl(source(), url, title)),
      open: (url, title, matches = (tabUrl: string) => tabUrl === url) => act(async () => {
        const existing = repository.snapshot().tabs.find(tab => matches(tab.url));
        if (existing) await controller.selectTab(existing.id); else await controller.createTab(url, title, source());
      }),
      host: integrationHost,
      bookmarks: () => <BookmarksPage bookmarks={bookmarkRows.data() || []} folders={bookmarkFolderRows.data() || []} dispatch={repository.client.dispatch}
        open={(url, title) => controller.createTab(url, title || 'New tab', source())}/>,
      whiteboard: id => <div class="whiteboard-host"><WhiteboardEditor cardDrag={cardDrag} contributions={cardContributions} manageApp={manageApp} appIcon={url => <TabIcon url={url}/>} chooseApp={() => {setManageAppId(''); setAppsOpen(true);}} app={props => keptApp(appCardKey(props.cardId, props.url), {id: appIdFromUrl(props.url)!, get route() {return parseAppUrl(props.url)?.route;}, onName: props.onName,
        onRoute: route => props.onNavigate(appUrl(appIdFromUrl(props.url)!, route)), openLink: url => act(() => controller.createTab(url, 'New tab', source()))})} checkSpelling={checkSpelling} integration={integrationViews.card} icon={props => <WhiteboardIconPicker value={props.value()} onChange={props.onChange}/>} openLink={url => act(() => controller.createTab(url, 'New tab', source()))} id={id} repository={whiteboards} linkPreview={agentWorker ? linkPreview : undefined} browser={props => {const cardId = props.card().id; return <WhiteboardBrowser {...props} control={browserControl.get(cardId) && <AgentControlPill control={browserControl.get(cardId)!} stop={() => act(() => browserControl.release(cardId))}/>} search={searchAddresses} api={api.tabs} changes={api.changes}
        ensure={(id, url, claim) => controller.ensureEmbeddedTab(id, url, {blockAutoplay: !movedPages.has(id), claim})} presence={cardPresence} snapshot={() => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>}/>;}} conversation={(card, boardId) => <WhiteboardBrowser bare card={() => ({id: card.id, content: agentTabUrl(card.sessionId!, {boardId, cardId: card.id})}) as never} active={() => true} onNavigate={() => {}}
          onTitle={value => {const title = agentPageTitle(value, agentTabUrl(card.sessionId!)); if (title && whiteboards.get(boardId)?.cards.find(item => item.id === card.id)?.content !== title) void whiteboards.change({type: 'patchCard', id: boardId, cardId: card.id, patch: {content: title}}).catch(() => {});}}
          search={searchAddresses} api={api.tabs} changes={api.changes} ensure={(id, url, claim) => controller.ensureEmbeddedTab(id, url, {claim})} presence={cardPresence} snapshot={() => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>}/>} previewSource={code => 'chrome-untrusted://hydra-whiteboard-preview/?' + encodeURIComponent(code)}
          openAsTab={(card, move) => act(() => openCardAsTab(card, id, source() || null, move))}/></div>,
    });
    const integrationViews = makeIntegrationViews(() => selection().selectedId);
    // Global shortcuts work from pages and apps too (ui/shortcuts.ts).
    for (const definition of [
      {id: 'new-tab', keys: 'Meta+KeyT', label: 'New tab', focusShell: true, run: () => openNewTab()},
      {id: 'bookmarks', keys: 'Meta+Alt+KeyB', label: 'Bookmarks', focusShell: true, run: openBookmarks},
      {id: 'bookmark-page', keys: 'Meta+KeyD', label: 'Bookmark this page', focusShell: true, run: () => {
        const tabId = selection().selectedId;
        if (tabId) setBookmarkRequest(previous => ({tabId, n: (previous?.n ?? 0) + 1}));
      }},
      {id: 'new-subtab', keys: 'Meta+Alt+KeyT', label: 'New subtab', focusShell: true, run: () => openNewTab(selection().selectedId || null)},
      // A floating window pinned to the focused tab.
      {id: 'new-floating-window', keys: 'Meta+Alt+KeyF', label: 'New floating window', focusShell: true, run: openFloatingLauncher},
      // Shell only: pages keep Chromium's find.
      {id: 'filter-tabs', keys: 'Meta+KeyF', label: 'Filter tabs', scope: 'shell' as const, run: () => openSearch()},
      ...__FACTORY_DEV__ ? [{id: 'factory-capture', keys: 'Control+Alt+Shift+Meta+KeyT', label: 'Capture a Factory task',
        run: () => window.dispatchEvent(new Event('factory-capture'))}] : [],
    ]) onCleanup(shortcuts.register(definition));
    onMount(() => {
      // File > New Tab (patch 0017).
      const open = () => openNewTab();
      window.addEventListener('hydra-new-tab', open);
      onCleanup(() => window.removeEventListener('hydra-new-tab', open));
    });
    const extensions = createExtensionHost(app);
    const extensionMenu = createExtensionMenu(extensions);
    onMount(() => installTooltips(app.shadowRoot));
    const favoriteRows = createGatewayQuery(repository.client, favoritesQuery);
    // The star's store. Lookups fall back to the repository snapshot, which is
    // current as soon as a command commits, before the query re-renders.
    const bookmark: BookmarkControls = {
      find: url => bookmarkRows.data()?.find(row => row.url === url) ?? repository.snapshot().bookmarks.find(row => row.url === url),
      folders: () => bookmarkFolderRows.data() || [],
      add: (url, title) => repository.client.dispatch('addBookmark', {url, title: title.slice(0, 500)}),
      remove: url => repository.client.dispatch('removeBookmark', {url}),
      async save(row, edit) {
        let folderId = edit.folderId;
        if (edit.newFolder) {folderId = crypto.randomUUID(); await repository.client.dispatch('createBookmarkFolder', {id: folderId, name: edit.newFolder});}
        if (edit.title !== row.title || edit.url !== row.url) await repository.client.dispatch('updateBookmark', {url: row.url, title: edit.title, newUrl: edit.url});
        if (folderId !== (row.folderId ?? null)) await repository.client.dispatch('moveBookmarks', {urls: [edit.url], folderId, beforeUrl: null});
      },
    };
    const [bookmarkRequest, setBookmarkRequest] = createSignal<{tabId: string; n: number}>();
    createEffect(() => {if (workspaces.data() && tabs.data() && folders.data() && memberships.data() && favoriteRows.data()) markSidebarLoaded();});
    // Sidebar filter: matches tab titles and addresses, and folder names.
    const [searching, setSearching] = createSignal(false);
    const [filter, setFilter] = createSignal('');
    const query = () => filter().trim().toLowerCase();
    const tabMatches = (tab: SavedTab) => `${displayTabTitle(tab)} ${tab.url}`.toLowerCase().includes(query());
    let searchInput: HTMLInputElement | undefined;
    function openSearch() {setSearching(true); queueMicrotask(() => {searchInput?.focus(); searchInput?.select();});}
    function closeSearch() {setFilter(''); setSearching(false); queueMicrotask(() => mount.querySelector<HTMLButtonElement>('.sidebar-search-trigger')?.focus());}
    const workspaces = createGatewayQuery(repository.client, workspaceQuery);
    const tabs = createGatewayQuery(repository.client, tabsQuery);
    const [selection, setSelection] = createSignal(controller.state());
    const [editing, setEditing] = createSignal<'create' | 'rename' | null>(null);
    const [name, setName] = createSignal('');
    const [emoji, setEmoji] = createSignal('');
    const [hue, setHue] = createSignal(DEFAULT_HUE);
    const [saving, setSaving] = createSignal(false);
    const [editId, setEditId] = createSignal('');
    const [removing, setRemoving] = createSignal<Workspace | null>(null);
    const [destination, setDestination] = createSignal('');
    const destinations = () => (workspaces.data() || []).filter(row => row.id !== removing()?.id);
    const movingTabs = () => (tabs.data() || []).filter(tab => tab.workspaceId === removing()?.id).length;
    const update = () => {
      setSelection(controller.state());
    };
    controller.changes.addEventListener('change', update);
    onCleanup(() => controller.changes.removeEventListener('change', update));
    update();
    const current = () => workspaces.data()?.find(row => row.id === selection().workspaceId);
    // Two-finger swipes over the sidebar move between workspaces (ui/workspace-swipe.ts).
    let sidebarElement: HTMLElement | undefined;
    const swipe = createWorkspaceSwipe({element: () => sidebarElement, workspaces: () => workspaces.data() || [],
      currentId: () => selection().workspaceId, select: id => controller.selectWorkspace(id).catch(report), disabled: () => drag.active()});
    const theme = createTheme(app, () => swipe.hue() ?? current()?.hue ?? DEFAULT_HUE);
    createEffect(() => syncStartupTheme(theme.resolved(), current()?.hue ?? DEFAULT_HUE));
    // Conversation pages have their own origin, so they follow the theme their
    // window publishes through the agent worker (ui/agent-page.tsx).
    if (agentWorker) {
      const pageThemes = createAgentThemePublisher(value => agentApi('/agent-page/theme', value));
      createEffect(() => {
        const workspace = current();
        // Until its workspace has loaded, this window has no hue to publish.
        if (workspace) pageThemes.update({theme: theme.resolved(), hue: workspace.hue, pages: agentPages(selection().localUrls)});
      });
      // The worker reports its own exit here; its replacement knows no themes.
      const stop = appEvents(event => {if ((event as {error?: string}).error) pageThemes.resend();});
      onCleanup(() => {stop(); pageThemes.dispose();});
    }
    // Other windows' temporary tabs are not listed here.
    const moveState = () => ({tabs:(tabs.data() || []).filter(tab => listedInWindow(tab, presence.id)), folders:folders.data() || [], folderTabs:memberships.data() || [], workspaces:workspaces.data() || [], favorites:favoriteRows.data() || []});
    // Favoriting an extension also pins it in Chrome's toolbar model: Chromium only sends icons for pinned actions.
    const favoriteAware = async (intent: Parameters<typeof controller.moveItems>[0]) => {
      await controller.moveItems(intent);
      if (intent.kind === 'favorite' && intent.extension) void extensions.pinForIcon(favoriteExtensionId({id: intent.id})).catch(report);
    };
    const drag = createItemDrag({root:()=>app.shadowRoot!,state:moveState,workspace:()=>selection().workspaceId,commit:favoriteAware,report,
      outside: {target: (ids, x, y) => draggableTab(ids) ? boardAt({clientX: x, clientY: y})?.element : undefined, drop: (ids, x, y) => dropTabOnBoard(ids[0]!, {clientX: x, clientY: y})}});
    const displayedState = () => drag.preview() || moveState();
    // Favorites belong to one workspace; tab favorites leave that workspace's list.
    const workspaceFavorites = (state = displayedState()) => (state.favorites || []).filter(row => row.workspaceId === selection().workspaceId);
    const favoriteIds = () => new Set((displayedState().favorites || []).map(row => row.id));
    const favoriteExtensions = () => new Set(workspaceFavorites().filter(row => row.kind === 'extension').map(favoriteExtensionId));
    // Favorite tabs live in the shared grid, not in any workspace's list.
    const visibleTabs = () => displayedState().tabs.filter(tab => tab.workspaceId === selection().workspaceId && !favoriteIds().has(tab.id)).sort((a,b)=>a.position.localeCompare(b.position));
    const elsewhere = () => query() ? (workspaces.data() || []).filter(row => row.id !== selection().workspaceId)
      .map(row => ({workspace: row, count: moveState().tabs.filter(tab => tab.workspaceId === row.id && !favoriteIds().has(tab.id) && tabMatches(tab)).length}))
      .filter(row => row.count) : [];
    const activeTab = () => moveState().tabs.find(tab => tab.id === selection().selectedId);
    const groupOrigin = () => activeTab()?.parentTabId || activeTab()?.id;
    const activeParent = () => {
      const origin=displayedState().tabs.find(tab=>tab.id===groupOrigin());
      return origin?.parentTabId ? displayedState().tabs.find(tab=>tab.id===origin.parentTabId) : origin;
    };
    const subtabs = () => displayedState().tabs.filter(tab => tab.parentTabId === activeParent()?.id).sort((a,b)=>a.position.localeCompare(b.position));
    const showSubtabs = () => subtabs().length > 0 || (drag.active() && moveState().tabs.some(tab=>tab.parentTabId===groupOrigin()));
    const panes = () => stackPanes(displayedState().tabs, groupOrigin() || '');
    const selectedInPane = (members: SavedTab[]) => visibleInPane(members, selection().selectedId, selection().recentIds);
    const paneSelected = (id: number) => selectedInPane(panes().find(pane => pane.id === id)?.tabs || []);
    // Drag previews reorder the strips; live pages keep their identity and focus until commit.
    const contentPanes = () => stackPanes(moveState().tabs, groupOrigin() || '');
    const visibleIds = () => contentPanes().map(pane => selectedInPane(pane.tabs));
    // Divider positions per stack for this session; a changed pane count falls back to equal widths.
    const [paneSizes, setPaneSizes] = createSignal<Record<string, number[]>>({});
    const stackKey = () => activeParent()?.id || groupOrigin() || '';
    const sizesFor = (count: number) => paneFractions(paneSizes()[stackKey()], count);
    const contentFractions = () => sizesFor(contentPanes().length);
    const resizePanes = (fractions: number[]) => {const key = stackKey(); setPaneSizes(sizes => ({...sizes, [key]: fractions}));};
    createEffect(() => {
      const ids = visibleIds(), current = selection();
      const native = ids.map(id => current.native.find(tab => tab.local && tab.id === id));
      layout.showPanes(native.map(tab => tab?.nativeId || null), (nativeId: string) => {
        if (drag.active()) return false;
        // An internal pane can have focus while Chromium still considers this web tab active.
        controller.focusNativeTab(nativeId);
        return true;
      }, contentFractions(), native.map(tab => !hasNavigationBar(tab)));
      if (!current.switching) app.toggleAttribute('hydra-empty', !ids.some(id => current.native.some(tab => tab.id === id)));
      app.toggleAttribute('hydra-split', panes().length > 1);
      if (ids.some(id => {const tab = displayedState().tabs.find(tab => tab.id === id); return tab && !matchIntegrationTab(tab.url) && !appIdFromUrl(tab.url) && !current.native.some(row => row.id === id);})) {
        void controller.ensureVisibleTabs(ids).catch(report);
      }
    });
    createEffect(() => app.toggleAttribute('hydra-subtabs', showSubtabs()));
    // A visible page open in another window shows a placeholder here. Tell the
    // other windows what this one renders and wants, and take pages they let go.
    const renderedElsewhere = (id: string) => selection().native.some(tab => tab.id === id && !tab.local);
    createEffect(() => {
      embeddedRevision();
      const ids = visibleIds(), native = selection().native;
      const cards = [...embeddedPresence];
      presence.update({
        shown: [...ids.filter(id => native.some(tab => tab.id === id && tab.local)), ...cards.filter(([, state]) => state === 'shown').map(([id]) => id)],
        wanted: [...ids.filter(renderedElsewhere), ...cards.filter(([, state]) => state === 'wanted').map(([id]) => id)],
      });
    });
    const [presenceRevision, setPresenceRevision] = createSignal(0);
    const onPresence = () => setPresenceRevision(value => value + 1);
    presence.changes.addEventListener('change', onPresence);
    onCleanup(() => presence.changes.removeEventListener('change', onPresence));
    createEffect(() => {
      presenceRevision();
      const waiting = visibleIds().filter(renderedElsewhere);
      if (waiting.length && !drag.active()) void controller.claimVisible(waiting).catch(report);
    });
    // Cmd+B or the title bar button collapses the sidebar; it then peeks in from the left edge.
    let sidebarPanel!: HTMLDivElement, sidebarEdge!: HTMLDivElement;
    const sidebar = createSidebarCollapse({canHide: () => !drag.active()
      && !app.shadowRoot!.querySelector('[role="menu"]:popover-open, dialog[open]')
      && !sidebarPanel.querySelector('input:focus, textarea:focus, [contenteditable]:focus')});
    onCleanup(sidebar.dispose);
    onMount(() => {
      const over = (event: Event) => {if (!sidebarPanel.contains(event.composedPath()[0] as Node)) sidebar.pointerElsewhere();};
      app.shadowRoot!.addEventListener('pointerover', over);
      onCleanup(() => app.shadowRoot!.removeEventListener('pointerover', over));
    });
    onCleanup(shortcuts.register({id: 'toggle-sidebar', keys: 'Meta+KeyB', label: 'Toggle sidebar', run: sidebar.toggle}));
    createEffect(() => app.toggleAttribute('hydra-sidebar-collapsed', sidebar.collapsed()));
    // The traffic lights hide with the collapsed sidebar and fade back in as it slides in.
    let controlsHidden = false;
    createEffect(() => {
      const visible = !sidebar.collapsed() || sidebar.peeking();
      if (visible !== controlsHidden) return;
      controlsHidden = !visible;
      void sendWithPromise('hydraSetWindowControls', visible, !matchMedia('(prefers-reduced-motion: reduce)').matches).catch(report);
    });
    // The edge strip lives in the top layer so it catches the pointer over embedded pages.
    createEffect(() => {
      if (!sidebar.collapsed()) return;
      sidebarEdge.showPopover();
      onCleanup(() => {if (sidebarEdge.matches(':popover-open')) sidebarEdge.hidePopover();});
    });
    // Floating windows: unpinned ones float over every tab of their workspace;
    // pinned ones show while their tab is visible in a pane.
    const floatingHere = createMemo(() => floatingOnScreen(allFloating(), {workspaceId: selection().workspaceId, visibleTabIds: visibleIds()}));
    let knownFloating = new Set<string>();
    createEffect(() => {
      if (!floatingQuery.data()) return;
      const ids = new Set(allFloating().map(row => row.id));
      for (const id of ids) browserCards.add(id);
      // A closed web window's page closes with it.
      for (const id of knownFloating) if (!ids.has(id)) void controller.closeEmbeddedTab(id).catch(report);
      knownFloating = ids;
    });
    const patchFloating = (id: string, patch: FloatingPatch) => act(() => repository.client.dispatch('patchFloatingWindow', {id, patch}));
    const closeFloating = (row: FloatingWindow) => act(() => repository.client.dispatch('removeFloatingWindows', [row.id]));
    const floatingTitle = (row: FloatingWindow) => (agentIdFromUrl(row.url) ? '' : boardTitle(row.url)) || row.title || 'Window';
    const tabTitle = (id: string | null) => {const tab = tabs.data()?.find(row => row.id === id); return tab ? displayTabTitle(tab) : undefined;};
    const defaultTitle = (url: string) => {try {return /^https?:/.test(url) ? new URL(url).hostname : 'Window';} catch {return 'Window';}};
    async function createFloating(url: string, title: string) {
      const state = repository.snapshot();
      const target = launchPlacement() === 'pinned' ? state.tabs.find(tab => tab.id === launchTarget() && tab.workspaceId === selection().workspaceId) : undefined;
      const agent = !!agentIdFromUrl(url), box = {width: app.clientWidth, height: app.clientHeight};
      const width = agent ? 460 : 760, height = agent ? 640 : 560, step = (floatingHere().open.length % 6) * 28;
      const id = crypto.randomUUID();
      browserCards.add(id);
      await repository.client.dispatch('putFloatingWindow', {id, workspaceId: selection().workspaceId, url, title, pinnedTabId: target?.id ?? null,
        ...clampFloating({x: box.width - width - 32 - step, y: 56 + step, width, height}, box), minimized: 0, z: nextFloatingZ(state.floatingWindows)});
    }
    async function openFloatingAsTab(row: FloatingWindow) {
      const session = floatingSession(row);
      await repository.client.dispatch('removeFloatingWindows', [row.id]);
      if (session) await openAgent(session, row.pinnedTabId);
      else await controller.createTab(row.url, floatingTitle(row), row.pinnedTabId);
    }
    const renderFloating = (win: Accessor<FloatingWindow>) => {
      const source = () => win().pinnedTabId || selection().selectedId;
      const views = makeIntegrationViews(source, (url, title) => repository.client.dispatch('patchFloatingWindow', {id: win().id, patch: {url, title}}));
      const openLink = (url: string) => act(() => controller.createTab(url, 'New tab', win().pinnedTabId));
      // Remount only when the kind of content changes; web pages navigate in place.
      const kind = () => {
        const url = win().url, app = appIdFromUrl(url);
        const session = agentIdFromUrl(url);
        return session ? `agent:${session}` : matchIntegrationTab(url) ? `hydra:${url}` : app ? `app:${app}` : 'web';
      };
      return <Show when={kind()} keyed>{key => {
        const url = win().url, session = agentIdFromUrl(url), app = appIdFromUrl(url);
        // Conversations are native pages (ui/agent-page.tsx), embedded like web pages without an address bar.
        if (session) return <WhiteboardBrowser bare card={() => ({id: win().id, content: win().url}) as never} active={() => true} onNavigate={() => {}}
          onTitle={value => {const title = agentPageTitle(value, win().url); if (title && title !== win().title) patchFloating(win().id, {title: title.slice(0, 500)});}}
          search={searchAddresses} api={api.tabs} changes={api.changes} ensure={(id, url, claim) => controller.ensureEmbeddedTab(id, url, {claim})} presence={cardPresence} snapshot={() => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>}/>;
        if (app) return <div class="app-host"><div class="app-view">{keptApp(appFloatingKey(win().id, app), {id: app, get route() {return parseAppUrl(win().url)?.route;},
          onRoute: route => {const next = appUrl(app, route); if (next !== win().url) patchFloating(win().id, {url: next});}, openLink})}</div></div>;
        if (key.startsWith('hydra:')) return <div classList={{'integration-host': !boardIdFromUrl(url)}}>{views.tab(url)}</div>;
        return <WhiteboardBrowser card={() => ({id: win().id, content: win().url}) as never} active={() => true}
          onNavigate={next => {if (next !== win().url) patchFloating(win().id, {url: next});}}
          onTitle={title => {if (title !== win().title) patchFloating(win().id, {title: title.slice(0, 500)});}}
          search={searchAddresses} api={api.tabs} changes={api.changes} ensure={(id, url, claim) => controller.ensureEmbeddedTab(id, url, {claim})} presence={cardPresence} snapshot={() => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>}/>;
      }}</Show>;
    };
    function edit(mode: 'create' | 'rename', workspace = current()) {
      if (saving()) return;
      setError(''); setEditId(workspace?.id || '');
      setEmoji(mode === 'rename' ? workspace?.emoji || '' : '');
      setHue(mode === 'rename' ? workspace?.hue ?? DEFAULT_HUE : DEFAULT_HUE);
      setName(mode === 'rename' ? workspace?.name || '' : ''); setEditing(mode);
    }
    function remove(workspace: Workspace) {
      if (saving()) return;
      setError(''); setRemoving(workspace);
      setDestination((workspaces.data() || []).find(row => row.id !== workspace.id)?.id || '');
    }
    const renderTabRow = (tab: () => SavedTab) => <>
      <TabName name={displayTabTitle(tab())} realTitle={realTabTitle(tab())} save={name => saveTabName(tab(), name)} report={report}>{edit => <Button variant="ghost" class="tab-select" aria-current={selection().selectedId === tab().id ? 'page' : undefined}
        onClick={() => act(() => controller.selectStack(tab().id))}>
        {renderTabIcon(tab())}<span onDblClick={event => {event.preventDefault(); if (!drag.suppress()) edit();}}>{displayTabTitle(tab())}</span>
        <Show when={browserControl.get(tab().id)}>{control => <span class="tab-agent-control" classList={{acting: control().acting}} role="img"
          aria-label={`Controlled by ${control().agent}`} title={`Controlled by ${control().agent}`}><AgentControlIcon size={12}/></span>}</Show>
      </Button>}</TabName>
      <span class="tab-activity" classList={{working: tabWorking(tab()), unread: unread(tab().id)}}>
        <Show when={tabWorking(tab())}><span class="tab-working" role="img" aria-label="Agent is working" title="Agent is working"><span class="tab-working-ring"/></span></Show>
        <Show when={!tabWorking(tab()) && unread(tab().id)}><span class="tab-unread" role="img" aria-label="Agent finished — unread" title="Agent finished — unread"/></Show>
        <IconButton class="tab-close" variant="ghost" size="sm" icon="close" label={`Close ${displayTabTitle(tab())}`} onClick={() => act(() => controller.closeTab(tab().id))}/>
      </span>
    </>;
    function restoreWorkspaceFocus() {
      queueMicrotask(() => mount.querySelector<HTMLButtonElement>('.workspace-pill[aria-current="true"]')?.focus());
    }
    return <TabIconContext.Provider value={iconContext}>
      <ItemMoveDialog drag={drag} state={moveState}/>
      <AgentPermissionDialog request={browserPermissions.current()}/>
      {extensionMenu.element}
      <span class="tab-reorder-announcement" role="status" aria-live="polite">{drag.announcement()}</span>
      <div class="shell-titlebar" aria-hidden="true"/>
      <div class="pane-bars" style={{'grid-template-columns': sizesFor(Math.max(1, panes().length)).map(fraction => `minmax(0, ${fraction}fr)`).join(' ')}}>
        <For each={panes().map(pane => pane.id)}>{id => <div class="pane-bar-column">
          <Show when={showSubtabs() && activeParent()}><SubtabBar drag={drag} renderIcon={renderTabIcon} realTitle={realTabTitle} rename={saveTabName} report={report}
            pane={id} parentId={activeParent()!.id} focused={panes().find(pane => pane.id === id)?.tabs.some(tab => tab.id === selection().selectedId)}
            tabs={panes().find(pane => pane.id === id)?.tabs || []} selectedId={paneSelected(id)} title={displayTabTitle}
            split={(tabId, direction) => act(() => controller.splitTab(tabId, direction))} select={tabId => act(() => controller.selectTab(tabId))} close={tabId => act(() => controller.closeTab(tabId))} create={() => openNewTab(paneSelected(id), true)}/></Show>
          <Show when={selection().native.find(tab => tab.local && tab.id === paneSelected(id) && hasNavigationBar(tab))}>{tab => <NavigationBar search={searchAddresses} bookmark={bookmark} bookmarkRequest={bookmarkRequest()} api={api.tabs} report={report} run={act} tab={tab()} focus={() => {if (selection().selectedId !== tab().id) act(() => controller.selectTab(tab().id));}}
            control={browserControl.get(tab().id) && <AgentControlPill control={browserControl.get(tab().id)!} stop={() => act(() => browserControl.release(tab().id))}/>}/>}</Show>
        </div>}</For>
      </div>

      <For each={visibleIds()}>{tabId => {
        const row = () => tabs.data()?.find(tab => tab.id === tabId);
        const views = makeIntegrationViews(() => tabId);
        const internal = () => row() && (matchIntegrationTab(row()!.url) || appIdFromUrl(row()!.url));
        const index = () => visibleIds().indexOf(tabId);
        const placement = () => ({left: `calc(var(--hydra-sidebar) + (100% - var(--hydra-sidebar)) * ${paneOffsets(contentFractions())[index()] ?? 0})`, width: `calc((100% - var(--hydra-sidebar)) * ${contentFractions()[index()] ?? 0})`});
        return <>
        <Show when={!internal() && renderedElsewhere(tabId)}><div class="pane-internal pane-elsewhere" classList={{'pane-follows': index() > 0}} style={placement()}
          onPointerDown={() => {if (selection().selectedId !== tabId) act(() => controller.selectTab(tabId));}}>
          <TabElsewhere bring={() => controller.claimTab(tabId).catch(report)}/>
        </div></Show>
        <Show when={internal()}><div class="pane-internal" classList={{'pane-follows': index() > 0}} style={placement()}
          ref={element => element.addEventListener('pointerdown', () => {if (selection().selectedId !== tabId) act(() => controller.selectTab(tabId));}, true)} onFocusIn={() => {if (selection().selectedId !== tabId) act(() => controller.selectTab(tabId));}}>
          <Show when={row() && matchIntegrationTab(row()!.url) && row()!.url} keyed>{url => <div classList={{"integration-host": !boardIdFromUrl(url)}}>{views.tab(url)}</div>}</Show>
          <Show when={appTab(tabId)?.id} keyed>{id => <div class="app-host"><Show when={browserControl.get(tabId)}>{control => <div class="app-agent-control"><AgentControlPill control={control()} stop={() => act(() => browserControl.release(tabId))}/></div>}</Show><div class="app-view">{keptApp(appTabKey(tabId, id), appTabProps(tabId, id))}</div></div>}</Show>
        </div></Show></>;
      }}</For>
      <Show when={contentPanes().length > 1 && !drag.active()}><PaneResizer host={app} fractions={contentFractions()} resize={resizePanes}/></Show>
      {/* The sidebar follows the pane content: window-drag regions combine in document order (later wins), so its header beats full-window no-drag content such as whiteboards while it peeks. */}
      <div ref={sidebarEdge} class="sidebar-edge" popover="manual" aria-hidden="true" classList={{active: sidebar.collapsed() && !sidebar.peeking()}}
        onPointerEnter={sidebar.edgeEnter} onPointerLeave={sidebar.edgeLeave}/>
      <div ref={sidebarPanel} class="sidebar-panel"
        classList={{peeking: sidebar.peeking()}} inert={sidebar.collapsed() && !sidebar.peeking()}
        onPointerEnter={sidebar.panelEnter} onPointerLeave={event => {
          // Entering the header's window-drag area reads as leaving, at a point still inside the header.
          const box = sidebarPanel.querySelector('.sidebar-header')?.getBoundingClientRect();
          sidebar.panelLeave(!!box && event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom);
        }}>
      <div class="sidebar-header" classList={{searching: searching()}}>
        <IconButton class="sidebar-toggle" variant="ghost" size="sm" icon="sidebar" label={sidebar.collapsed() ? 'Keep sidebar open' : 'Hide sidebar'}
          data-shortcut={shortcuts.display('toggle-sidebar')} aria-controls="hydra-sidebar" aria-expanded={!sidebar.collapsed() || sidebar.peeking()} onClick={sidebar.toggle}/>
        <IconButton class="sidebar-search-trigger" classList={{active: searching()}} variant="ghost" size="sm" icon="search" label="Filter tabs" aria-expanded={searching()} onClick={openSearch}/>
        <SidebarMenu drag={drag} extensions={extensions} favoriteIds={favoriteExtensions()}
          favorite={id => act(() => favoriteAware({kind: 'favorite', id, workspaceId: selection().workspaceId, extension: true, beforeId: null}))} extensionMenu={extensionMenu}
          open={url => act(() => controller.createTab(url, 'New tab'))} settings={() => setSettingsOpen(true)} bookmarks={openBookmarks}/>
      </div>
      <aside ref={sidebarElement} id="hydra-sidebar" class="sidebar" aria-label="Workspace tabs" style={{'--swipe-out': swipe.state() ? String(1 - swipe.state()!.progress) : undefined}}>
        {/* The filter bar sits under the title bar row until it is cleared or blurred while empty. */}
        <Show when={searching()}>
          <label class="sidebar-search">
            <Icon name="search" size={14}/>
            <input ref={searchInput} type="search" placeholder="Filter tabs" aria-label="Filter tabs" value={filter()} spellcheck={false}
              onInput={event => setFilter(event.currentTarget.value)}
              onBlur={() => {if (!filter().trim()) setSearching(false);}}
              onKeyDown={event => {
                if (event.key === 'Escape') {event.preventDefault(); closeSearch();}
                else if (event.key === 'Enter') {
                  event.preventDefault();
                  mount.querySelector<HTMLButtonElement>('.favorite-tile:not(.dimmed) .favorite-select, .tab-list .tab-row .tab-select')?.click();
                  closeSearch();
                }
              }}/>
            <IconButton class="sidebar-search-clear" variant="ghost" size="sm" icon="close" label="Clear filter" onMouseDown={event => event.preventDefault()} onClick={closeSearch}/>
          </label>
        </Show>
        <FavoritesGrid drag={drag} favorites={workspaceFavorites()} empty={!workspaceFavorites(moveState()).length} tabs={displayedState().tabs} selectedId={selection().selectedId} extensions={extensions}
          renderIcon={renderTabIcon} title={displayTabTitle} matches={tabMatches} filtering={!!query()}
          select={id => act(() => controller.selectStack(id))} close={id => act(() => controller.closeTab(id))}
          unfavorite={id => act(() => controller.moveItems(id.includes('/') ? {kind: 'unfavorite', id} : {kind: 'move', ids: [id], workspaceId: selection().workspaceId, containerId: null, beforeId: null, temporary: false}))}
          extensionMenu={extensionMenu}/>
        <SidebarTabs tabActions={tab => appIdFromUrl(tab.url) ? [{label: 'Manage app', icon: 'sliders', run: () => manageApp(tab.url)}] : []} drag={drag} workspaces={workspaces.data() ?? []} moveToWorkspace={controller.moveItemsToWorkspace} tabs={visibleTabs()} workspaceId={selection().workspaceId} selectedId={selection().selectedId}
          folders={displayedState().folders.filter(folder => folder.workspaceId === selection().workspaceId)} memberships={displayedState().folderTabs}
          newTab={() => openNewTab()} filter={query() ? tabMatches : undefined} filterFolder={folder => folder.name.toLowerCase().includes(query())}
          footer={<For each={elsewhere()}>{row => <button type="button" class="sidebar-search-elsewhere" onClick={() => act(() => controller.selectWorkspace(row.workspace.id))}>
            <span class="workspace-pill-icon" classList={{emoji: !!row.workspace.emoji}} style={{'--pill-hue': String(row.workspace.hue)}} aria-hidden="true">{row.workspace.emoji || row.workspace.name.slice(0, 1).toUpperCase()}</span>
            {row.count} {row.count === 1 ? 'match' : 'matches'} in {row.workspace.name}</button>}</For>}
          closeTab={controller.closeTab} clearTemporary={controller.clearTemporaryTabs} removeFolder={controller.removeFolder} createFolder={controller.createFolder} updateFolder={controller.updateFolder} report={report} renderTab={renderTabRow}/>
        <Show when={__FACTORY_DEV__}><CaptureWidget context={() => {const tab = selection().native.find(t => t.local && t.active); return tab ? `Hydra browser: ${tab.title} (${tab.url})` : 'Hydra browser shell';}}/></Show>
        <WorkspaceBar workspaces={workspaces.data() || []} currentId={selection().workspaceId} swipe={swipe.state()}
          select={id => act(() => controller.selectWorkspace(id))} create={() => edit('create')} edit={workspace => edit('rename', workspace)} remove={remove}
          reorder={(id, beforeId) => {setError(''); return controller.reorderWorkspace(id, beforeId).catch(error => {report(error); throw error;});}}/>
      </aside>
      {/* Mid-swipe, the target workspace's sidebar fades in over the current one (read-only). */}
      <Show when={swipe.state()?.targetId} keyed>{id => <aside class="sidebar sidebar-swipe-preview" inert aria-hidden="true" style={{opacity: String(swipe.state()?.progress ?? 0)}}>
        <FavoritesGrid drag={drag} preview favorites={(moveState().favorites || []).filter(row => row.workspaceId === id)} empty={false} tabs={moveState().tabs}
          selectedId={controller.selectionFor(id)} extensions={extensions} renderIcon={renderTabIcon} title={displayTabTitle}
          matches={() => true} filtering={false} select={() => {}} close={() => {}} unfavorite={() => {}} extensionMenu={extensionMenu}/>
        <SidebarTabs drag={drag} workspaces={workspaces.data() ?? []} moveToWorkspace={controller.moveItemsToWorkspace} workspaceId={id} selectedId={controller.selectionFor(id)}
          tabs={moveState().tabs.filter(tab => tab.workspaceId === id && !favoriteIds().has(tab.id)).sort((a, b) => a.position.localeCompare(b.position))}
          folders={moveState().folders.filter(folder => folder.workspaceId === id)} memberships={moveState().folderTabs} newTab={() => {}}
          closeTab={controller.closeTab} clearTemporary={controller.clearTemporaryTabs} removeFolder={controller.removeFolder} createFolder={controller.createFolder}
          updateFolder={controller.updateFolder} report={report} renderTab={renderTabRow}/>
      </aside>}</Show>
      </div>
      <SidebarResizer host={app} collapsed={sidebar.collapsed()} initialWidth={repository.snapshot().preferences.find(row => row.id === 'profile')?.sidebarWidth}
        save={width => act(() => repository.client.dispatch('setSidebarWidth', width))}/>
      <Show when={newTabOpen()}><NewTabPopup placement={{value: launchPlacement(), target: tabTitle(launchTarget()), set: setLaunchPlacement}}
        currentParent={activeParent() ? {id: activeParent()!.id, title: displayTabTitle(activeParent()!), url: activeParent()!.url} : undefined}
        chooseCurrentParent={() => {if (launchPlacement() !== 'tab') return; setNewTabInSourcePane(false); setNewTabParent(activeParent()?.id ?? null); setNewTabSource(selection().selectedId);}} parents={visibleTabs().filter(tab => !tab.parentTabId).map(tab => ({id: tab.id, title: displayTabTitle(tab), url: tab.url, faviconUrl: tabFaviconUrl(tab.url, liveTab(tab.id))}))} parent={newTabParent()} setParent={id => {setNewTabInSourcePane(false); setNewTabParent(id);}} close={() => setNewTabOpen(false)} navigate={(url, title) => launchPlacement() === 'tab' ? controller.createTab(url, title || 'New tab', creationSource(), {inSourcePane: creationInSourcePane()}) : createFloating(url, title || defaultTitle(url))} whiteboard={async () => {if (launchPlacement() === 'tab') return createWhiteboard(creationSource(), creationInSourcePane()); const id = crypto.randomUUID(); await whiteboards.change({type: 'create', id}); await createFloating(boardUrl(id), 'Whiteboard');}} apps={installedApps() || []} manageApps={() => {setManageAppId(''); setAppsOpen(true);}} agent={id => launchPlacement() === 'tab' ? openAgent(id, creationSource(), creationInSourcePane()) : createFloating(agentTabUrl(id), AGENT_PAGE_TITLE)}
        contributions={launcherContributions} search={searchAddresses}/></Show>
      <div class="empty-state" classList={{"has-whiteboard": !!selectedBoard(), "has-agent": !!selectedAgent(), "has-integration": !!selectedInternal(), "has-app": !!selectedApp()}}><div class="ds-empty"><h3>Nothing here yet</h3></div></div>
      <Show when={!editing() && !removing() && (error() || workspaces.error() || tabs.error())}><div class="error" role="alert">{error() || String(workspaces.error() || tabs.error())}</div></Show>
      <Show when={appsOpen()}><AppsPanel close={() => setAppsOpen(false)} initialManageId={manageAppId()} rpc={appRpc} onChange={() => void refreshApps()} open={async installed => {await controller.createTab(appUrl(installed.id), installed.manifest.name); setAppsOpen(false);}}
          place={selectedBoard() ? async installed => {
            await whiteboards.change({type: 'putCard', id: selectedBoard()!, card: {id: crypto.randomUUID(), kind: 'app', content: appUrl(installed.id), x: 40, y: 40, width: 900, height: 760}});
            setAppsOpen(false);
          } : undefined}/></Show>
      <Dialog id="hydra-settings" open={settingsOpen()} title="Settings"
        onClose={() => {setSettingsOpen(false); /* Settings opens from the menu, which is closed by now. */ queueMicrotask(() => mount.querySelector<HTMLButtonElement>('.sidebar-menu-trigger')?.focus());}}>
        <Show when={settingsOpen()}><SettingsPanel input={
        <section class="settings-appearance" aria-labelledby="settings-trackpad-heading">
          <h3 id="settings-trackpad-heading">Whiteboard trackpad</h3>
          <p class="settings-description">Choose how many fingers move whiteboards. With three fingers, two-finger scrolling never moves the board. Set macOS three-finger gestures to four fingers so they don’t interrupt.</p>
          <div class="appearance-controls">
            <Segmented label="Whiteboard trackpad gesture" value={String(trackpadFingers())} onChange={value => setTrackpadFingers(value === '3' ? 3 : 2)}
              options={[{value: '2', label: 'Two fingers'}, {value: '3', label: 'Three fingers'}]}/>
          </div>
        </section>}>
        <section class="settings-appearance" aria-labelledby="settings-appearance-heading">
          <h3 id="settings-appearance-heading">Theme</h3>
          <p class="settings-description">Choose how Hydra looks.</p>
          <div class="appearance-controls">
            <Segmented label="Theme" iconsOnly value={theme.mode()} onChange={value => theme.setMode(value as ThemeMode)}
              options={[{value: 'light', label: 'Light theme', icon: 'sun'}, {value: 'dark', label: 'Dark theme', icon: 'moon'}, {value: 'system', label: 'System theme', icon: 'monitor'}]}/>
          </div>
        </section>
        </SettingsPanel></Show>
      </Dialog>
      <Dialog id="hydra-menu" open={editing() !== null} onClose={() => { setEditing(null); restoreWorkspaceFocus(); }}
        title={editing() === 'create' ? 'New workspace' : 'Edit workspace'} description="Keep work, life, and curiosity in their own spaces.">
        <form onSubmit={event => {
          event.preventDefault();
          if (saving() || !name().trim()) return;
          const mode = editing(), id = editId(), value = name().trim();
          const appearance = {emoji: emoji(), hue: hue()};
          setSaving(true);
          act(async () => {
            try {
              if (mode === 'create') await controller.createWorkspace(value, appearance);
              else await controller.updateWorkspace(id, {name: value, ...appearance});
              setEditing(null); restoreWorkspaceFocus();
            } finally { setSaving(false); }
          });
        }}>
          <Field label="Name">{attrs => <Input {...attrs} autofocus value={name()} onInput={event => setName(event.currentTarget.value)} required maxlength={100} placeholder="e.g. Weekend projects"/>}</Field>
          <Show when={editing()}><div class="workspace-appearance" data-theme={theme.resolved()} style={{'--ds-hue': String(hue())}}>
            <div class="workspace-preview" aria-label="Workspace preview">
              <Show when={emoji()} fallback={<Icon name="grid" size={18}/>}><span class="workspace-emoji" aria-hidden="true">{emoji()}</span></Show>
              <span>{name().trim() || 'Your workspace'}</span>
              <HuePicker workspace value={hue()} onChange={setHue}/>
            </div>
            <EmojiPicker value={emoji()} onChange={setEmoji}/>
          </div></Show>
          <Show when={error()}><p class="dialog-error" role="alert">{error()}</p></Show>
          <div class="dialog-actions"><Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button><Button type="submit" variant="primary" loading={saving()} disabled={!name().trim()}>Save</Button></div>
        </form>
      </Dialog>
      <Dialog id="hydra-remove-workspace" open={removing() !== null}
        onClose={() => { setRemoving(null); restoreWorkspaceFocus(); }}
        title={`Remove “${removing()?.name || 'workspace'}”?`}
        description={movingTabs() ? 'Move its tabs to another workspace. Your open pages and history will stay intact.' : 'This workspace is empty. Your other workspaces will stay as they are.'}>
        <form onSubmit={event => {
          event.preventDefault();
          const workspace = removing();
          if (saving() || !workspace || !destination()) return;
          setSaving(true);
          act(async () => {
            try { await controller.removeWorkspace(workspace.id, destination()); setRemoving(null); }
            finally { setSaving(false); }
          });
        }}>
          <Show when={movingTabs()}><Field label={`Move ${movingTabs()} ${movingTabs() === 1 ? 'tab' : 'tabs'} to`}>{attrs =>
            <Select {...attrs} value={destination()} onChange={event => setDestination(event.currentTarget.value)}>
              <For each={destinations()}>{workspace => <option value={workspace.id}>{workspace.name}</option>}</For>
            </Select>
          }</Field></Show>
          <Show when={error()}><p class="dialog-error" role="alert">{error()}</p></Show>
          <div class="dialog-actions"><Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button type="submit" variant="danger" loading={saving()} disabled={!destination()}>Remove workspace</Button></div>
        </form>
      </Dialog>
      <FloatingLayer open={floatingHere().open} minimized={floatingHere().minimized} all={allFloating().filter(row => row.workspaceId === selection().workspaceId)}
        title={floatingTitle} icon={row => <TabIcon url={row.url} favicon={/^https?:/.test(row.url) ? storedFaviconUrl(row.url) : undefined} size={16}/>}
        pinnedTitle={row => tabTitle(row.pinnedTabId)} pinTarget={() => selection().selectedId || undefined} pinTargetTitle={() => tabTitle(selection().selectedId || null)}
        working={row => {const session = floatingSession(row); return !!session && activity.active().has(session);}}
        compact={row => !agentIdFromUrl(row.url) && !appIdFromUrl(row.url) && !matchIntegrationTab(row.url)}
        render={renderFloating} patch={patchFloating} close={closeFloating} openAsTab={row => act(() => openFloatingAsTab(row))}/>
    </TabIconContext.Provider>;
  }
  render(Shell, mount);
  mount.append(parkedViews);
  await Promise.race([sidebarLoaded, new Promise(resolve => setTimeout(resolve, 3000))]);
  // Let Solid's mount effects and the queued surface layout finish before reveal.
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  app.style.removeProperty('opacity');
  app.inert = false;
  document.documentElement.dataset.hydraReady = 'true';
  diagnostic('shell-ready', {framework: 'solid', schemaVersion: repository.snapshot().version});
}
start().catch(error => {
  diagnostic('startup-failed', {message: String(error.stack || error)});
  const failure = document.createElement('p'); failure.textContent = `Hydra could not start: ${error.message}`;
  failure.style.cssText = 'position:fixed;inset:40px;background:white;color:#900;padding:24px;z-index:99999';
  document.body.append(failure);
});
