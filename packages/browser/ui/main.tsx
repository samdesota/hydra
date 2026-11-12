import {createIntegrationViews} from './integrations';
import {matchIntegrationTab} from '../../integrations/src/bundled';
import {passageContent} from '../../epub/src/model';
import {SettingsPanel} from './settings-panel';
import {prepareStartupTheme, syncStartupTheme} from './startup-theme';
import {createItemDrag} from './item-drag';
import {ItemMoveDialog} from './item-move-dialog';
import {checkSpelling} from '../../agents/src/spelling';
import {foldersQuery, folderTabsQuery} from './folder-model';
import {boardIdFromUrl, boardUrl} from '../../whiteboard/src/model';
import {WhiteboardBrowser} from './whiteboard-browser';
import {WhiteboardEditor} from '../../whiteboard/src/editor';
import {openRepository as openWhiteboards} from '../../whiteboard/src/repository';
import {openBrowserPersistence as openWhiteboardPersistence} from '../../whiteboard/src/persistence';
import {AgentView} from '../../agents/src/main';
import {agentIdFromUrl, agentTabUrl} from '../../agents/src/tabs';
import {api as agentApi, configureAgentTransport, browserAgentTransport} from '../../agents/src/client';
import {For, Show, createEffect, createSignal, onCleanup, onMount} from 'solid-js';
import {render} from 'solid-js/web';
import {createGatewayQuery} from '@438d/hyapp/solid';
// These modules are served by Chromium; keep them external to the npm bundle.
// @ts-ignore Chromium-provided bridge
import {sendWithPromise} from 'chrome://resources/js/cr.js';
// @ts-ignore Chromium-provided native capabilities
import {loadTimeData} from 'chrome://resources/js/load_time_data.js';
// @ts-ignore Local Chromium adapter
import {connect, diagnostic} from './api.js';
// @ts-ignore Local Chromium adapter
import {createLayout} from './layout.js';
import {createController, type NativeTab} from './controller';
import {openBrowserPersistence, openRepository} from './repository';
import {tabsQuery, workspaceQuery, type Workspace, type SavedTab} from './model';
import {CaptureWidget} from '../../factory/widget/capture-widget';
declare const __FACTORY_DEV__: boolean;
import {WhiteboardIconPicker} from './whiteboard-icon-picker';
import {EmojiPicker} from './emoji-picker';
import {DEFAULT_HUE} from './workspace-appearance';
import {WorkspaceSelector} from './workspace-selector';
import {SidebarResizer} from './sidebar-resizer';
import {SubtabBar} from './subtab-bar';
import {SidebarTabs} from './sidebar-tabs';
import {TabFavicon} from './tab-favicon';
import {NewTabPopup} from './new-tab-popup';
import type {Suggestion} from './new-tab-model';
import {NavigationBar} from './navigation-bar';
import {Button, Dialog, EmptyState, Field, HuePicker, Icon, IconButton, Input, Segmented, Select, createTheme, type ThemeMode} from './design-system';

window.addEventListener('error', event => diagnostic('error', {message: event.message}));
window.addEventListener('unhandledrejection', event => diagnostic('rejection', {message: String(event.reason?.stack || event.reason)}));

async function start() {
  prepareStartupTheme();
  if (location.pathname === '/external-link-chooser') {
    const {startExternalLinkChooser} = await import('./external-link-chooser');
    return startExternalLinkChooser();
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
  const channel = new BroadcastChannel('hydra-workspaces');
  const repository = await openRepository(await openBrowserPersistence(), () => channel.postMessage('changed'));
  const whiteboards = await openWhiteboards(agentTransport, await openWhiteboardPersistence());
  const [boardRevision, setBoardRevision] = createSignal(0);
  whiteboards.subscribe(() => setBoardRevision(value => value + 1));
  const [error, setError] = createSignal('');
  const report = (cause: unknown) => { setError(String(cause)); diagnostic('workspace-error', {message: String(cause)}); };
  // Retain ownership after deletion until native closure has completed, so a
  // delayed close/beforeunload cannot promote a card into a sidebar tab.
  const browserCards = new Set(whiteboards.browserCardIds());
  const controller = await createController(repository, api, {
    snapshot: () => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>,
    bind: (nativeId, id) => sendWithPromise('hydraBindTab', nativeId, id),
    activate: id => sendWithPromise('hydraActivateTab', id),
  }, report, id => browserCards.has(id));
  let previousBrowserCards = new Set(browserCards);
  whiteboards.subscribe(() => {
    const current = new Set(whiteboards.browserCardIds());
    for (const id of current) browserCards.add(id);
    for (const id of previousBrowserCards) if (!current.has(id)) void controller.closeEmbeddedTab(id).catch(report);
    previousBrowserCards = current;
  });
  channel.onmessage = () => { void controller.reconcile().catch(report); };
  Object.defineProperty(window, 'hydra', {value: Object.freeze({...api, layout,
    workspaces: controller, whiteboards: {snapshot: whiteboards.snapshot, client: whiteboards.client, refresh: whiteboards.refresh, uploadFile: whiteboards.uploadFile, readFile: whiteboards.readFile, importBoard: whiteboards.importBoard}, database: {snapshot: repository.snapshot, client: repository.client},
  })});
  const style = document.createElement('link');
  style.rel = 'stylesheet'; style.href = 'hydra/shell.css';
  await new Promise<void>((resolve, reject) => {
    style.onload = () => resolve(); style.onerror = () => reject(new Error('Shell stylesheet failed to load'));
    app.shadowRoot.append(style);
  });
  const mount = document.createElement('div');
  mount.id = 'hydra-shell'; app.shadowRoot.append(mount);
  const searchAddresses = (query: string) => {
    if (!loadTimeData.valueExists('hydraLauncherSearch') || !loadTimeData.getBoolean('hydraLauncherSearch'))
      return Promise.reject(new Error('Rebuild Hydra to enable bookmark, history, and web search.'));
    return sendWithPromise('hydraLauncherSearch', query) as Promise<Suggestion[]>;
  };
  const act = (action: () => unknown) => { setError(''); Promise.resolve().then(action).catch(report); };
  function Shell() {
    const folders = createGatewayQuery(repository.client, foldersQuery);
    const memberships = createGatewayQuery(repository.client, folderTabsQuery);
    const selectedAgent = () => agentIdFromUrl(tabs.data()?.find(tab => tab.id === selection().selectedId)?.url || '');
    async function openAgent(id: string, parentTabId: string | null = null) {
      const existing = repository.snapshot().tabs.find(tab => agentIdFromUrl(tab.url) === id);
      if (existing) await controller.selectTab(existing.id);
      else await controller.createTab(agentTabUrl(id), 'Agent session', parentTabId);
    }
    const [settingsOpen, setSettingsOpen] = createSignal(false);
    const [newTabOpen, setNewTabOpen] = createSignal(false);
    const [newTabParent, setNewTabParent] = createSignal<string | null>(null);
    function openNewTab(parent: string | null = null) {setNewTabParent(parent); setNewTabOpen(true);}
    const boardEmoji = (url: string) => {boardRevision(); const id = boardIdFromUrl(url); return id ? whiteboards.summary(id)?.emoji : undefined;};
    const boardTitle = (url: string) => { boardRevision(); const id = boardIdFromUrl(url); return id ? whiteboards.title(id) : undefined; };
    const renderTabIcon = (tab: SavedTab) => <Show when={matchIntegrationTab(tab.url)} fallback={<TabFavicon url={tab.url} src={selection().native.find(native => native.id === tab.id)?.faviconUrl}/>}><Show when={boardEmoji(tab.url)} fallback={<Icon name={boardIdFromUrl(tab.url) ? 'grid' : 'layers'} size={16}/>}><span class="whiteboard-emoji" aria-hidden="true">{boardEmoji(tab.url)}</span></Show></Show>;
    const selectedBoard = () => boardIdFromUrl(tabs.data()?.find(tab => tab.id === selection().selectedId)?.url || '');
    async function createWhiteboard(parentTabId: string | null = null) {
      const id = crypto.randomUUID();
      await whiteboards.change({type: 'create', id});
      await controller.createTab(boardUrl(id), 'Whiteboard', parentTabId);
    }
    const selectedInternal = () => {
      const url = tabs.data()?.find(tab => tab.id === selection().selectedId)?.url || '';
      return matchIntegrationTab(url) ? url : '';
    };
    const integrationViews = createIntegrationViews({
      agentRequest: agentApi,
      replace: (url, title) => act(() => controller.replaceInternalUrl(selection().selectedId, url, title)),
      open: (url, title, matches = (tabUrl: string) => tabUrl === url) => act(async () => {
        const existing = repository.snapshot().tabs.find(tab => matches(tab.url));
        if (existing) await controller.selectTab(existing.id); else await controller.createTab(url, title);
      }),
      boards: () => {boardRevision(); return whiteboards.snapshot().map(board => ({id: board.id, title: board.title}));},
      place: async (passage, boardId) => {
        const id = boardId || crypto.randomUUID();
        if (!boardId) await whiteboards.change({type: 'create', id});
        const existing = whiteboards.get(id)?.cards || [];
        await whiteboards.change({type: 'putCard', id, card: {id: crypto.randomUUID(), kind: 'integration', content: passageContent(passage),
          x: existing.length ? Math.max(...existing.map(card => card.x + card.width)) + 40 : 60, y: 60, width: 640, height: 640}});
        if (!repository.snapshot().tabs.some(tab => tab.url === boardUrl(id))) await controller.createTab(boardUrl(id), whiteboards.title(id) || 'Whiteboard');
      },
      agent: id => <div class="agent-host"><AgentView openLink={url => act(() => controller.createTab(url))} id={id} newSession={() => openNewTab()} open={id => act(() => openAgent(id))} title={title => act(() => {const tab = repository.snapshot().tabs.find(tab => agentIdFromUrl(tab.url) === id); if (tab) return controller.renameTab(tab.id, title);})}/></div>,
      whiteboard: id => <div class="whiteboard-host"><WhiteboardEditor checkSpelling={checkSpelling} integration={integrationViews.card} icon={props => <WhiteboardIconPicker value={props.value()} onChange={props.onChange}/>} openLink={url => act(() => controller.createTab(url, 'New tab', groupOrigin()))} id={id} repository={whiteboards} browser={props => <WhiteboardBrowser {...props} search={searchAddresses} api={api.tabs} changes={api.changes}
        ensure={controller.ensureEmbeddedTab} snapshot={() => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>}/>} conversation={(card, boardId) => <AgentView openLink={url => act(() => controller.createTab(url))} id={card.sessionId!} whiteboard={{boardId, cardId: card.id}} beforeSend={() => whiteboards.flush()} open={id => act(() => openAgent(id))} title={title => {if (whiteboards.get(boardId)?.cards.find(item => item.id === card.id)?.content !== title) void whiteboards.change({type: 'patchCard', id: boardId, cardId: card.id, patch: {content: title}}).catch(() => {});}}/>} previewSource={code => 'chrome-untrusted://hydra-whiteboard-preview/?' + encodeURIComponent(code)}/></div>,
    });
    onMount(() => {
      const open = () => openNewTab();
      const subtab = () => openNewTab(activeParent()?.id ?? null);
      const shortcut = (event: KeyboardEvent) => {
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && (event.code === 'KeyT' || event.key.toLowerCase() === 't')) {
          event.preventDefault(); event.altKey ? subtab() : open();
        }
      };
      window.addEventListener('hydra-new-tab', open);
      window.addEventListener('hydra-new-subtab', subtab);
      window.addEventListener('keydown', shortcut);
      onCleanup(() => {window.removeEventListener('hydra-new-tab', open); window.removeEventListener('hydra-new-subtab', subtab); window.removeEventListener('keydown', shortcut);});
    });
    let toolsRow!: HTMLDivElement;
    onMount(() => {
      const extensions = app.shadowRoot.querySelector('#extensionsBar') as HTMLElement | null;
      if (!extensions) return;
      const parent = extensions.parentNode!, next = extensions.nextSibling;
      toolsRow.prepend(extensions);
      onCleanup(() => parent.insertBefore(extensions, next?.parentNode === parent ? next : null));
    });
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
      const current = controller.state();
      const visible = current.native.some(tab => tab.local && tab.active && tab.id === current.selectedId);
      app.toggleAttribute('hydra-empty', !visible);
    };
    controller.changes.addEventListener('change', update);
    onCleanup(() => controller.changes.removeEventListener('change', update));
    update();
    const current = () => workspaces.data()?.find(row => row.id === selection().workspaceId);
    const theme = createTheme(app, () => current()?.hue ?? DEFAULT_HUE);
    createEffect(() => syncStartupTheme(theme.resolved(), current()?.hue ?? DEFAULT_HUE));
    const moveState = () => ({tabs:tabs.data() || [], folders:folders.data() || [], folderTabs:memberships.data() || [], workspaces:workspaces.data() || []});
    const drag = createItemDrag({root:()=>app.shadowRoot!,state:moveState,workspace:()=>selection().workspaceId,commit:controller.moveItems,report});
    const displayedState = () => drag.preview() || moveState();
    const visibleTabs = () => displayedState().tabs.filter(tab => tab.workspaceId === selection().workspaceId).sort((a,b)=>a.position.localeCompare(b.position));
    const activeTab = () => moveState().tabs.find(tab => tab.id === selection().selectedId);
    const groupOrigin = () => activeTab()?.parentTabId || activeTab()?.id;
    const activeParent = () => {
      const origin=displayedState().tabs.find(tab=>tab.id===groupOrigin());
      return origin?.parentTabId ? displayedState().tabs.find(tab=>tab.id===origin.parentTabId) : origin;
    };
    const subtabs = () => displayedState().tabs.filter(tab => tab.parentTabId === activeParent()?.id).sort((a,b)=>a.position.localeCompare(b.position));
    const showSubtabs = () => subtabs().length > 0 || (drag.active() && moveState().tabs.some(tab=>tab.parentTabId===groupOrigin()));
    createEffect(() => app.toggleAttribute('hydra-subtabs', showSubtabs()));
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
    function restoreWorkspaceFocus() {
      queueMicrotask(() => mount.querySelector<HTMLButtonElement>('.workspace-selector-trigger')?.focus());
    }
    return <>
      <ItemMoveDialog drag={drag} state={moveState}/>
      <span class="tab-reorder-announcement" role="status" aria-live="polite">{drag.announcement()}</span>
      <div class="shell-titlebar" aria-hidden="true"/>
      <Show when={showSubtabs() && activeParent()}><SubtabBar drag={drag} renderIcon={renderTabIcon} tabs={[activeParent()!, ...subtabs()]} selectedId={selection().selectedId} title={tab => boardTitle(tab.url) || tab.title || 'New tab'} select={id => act(() => controller.selectTab(id))} close={id => act(() => controller.closeTab(id))} create={() => openNewTab(activeParent()!.id)}/></Show>
      <Show when={!selectedAgent()}><NavigationBar search={searchAddresses} api={api.tabs} report={report} run={act}
        tab={selection().native.find(tab => tab.local && tab.active && tab.id === selection().selectedId)}/></Show>
      <aside id="hydra-sidebar" class="sidebar" aria-label="Workspace tabs">
        <WorkspaceSelector workspaces={workspaces.data() || []} current={current()}
          onSelect={id => act(() => controller.selectWorkspace(id))} onCreate={() => edit('create')}
          onRename={workspace => edit('rename', workspace)} onRemove={remove}/>
        <Button class="new-tab" variant="ghost" onClick={() => openNewTab()}><Icon name="plus" size={15}/>New tab</Button>
        <SidebarTabs drag={drag} workspaces={workspaces.data() ?? []} moveToWorkspace={controller.moveItemsToWorkspace} tabs={visibleTabs()} workspaceId={selection().workspaceId} selectedId={selection().selectedId}
          folders={displayedState().folders.filter(folder => folder.workspaceId === selection().workspaceId)} memberships={displayedState().folderTabs}
          closeTab={controller.closeTab} removeFolder={controller.removeFolder} createFolder={controller.createFolder} updateFolder={controller.updateFolder} report={report} renderTab={tab => <>
            <Button variant="ghost" class="tab-select" title={agentIdFromUrl(tab().url) ? tab().title : tab().url} aria-current={selection().selectedId === tab().id ? 'page' : undefined}
              onClick={() => act(() => controller.selectTab(tab().id))}>
              {renderTabIcon(tab())}<span>{boardTitle(tab().url) || tab().title || 'New tab'}</span>
            </Button>
            <IconButton class="tab-close" variant="ghost" size="sm" icon="close" label={`Close ${tab().title || 'New tab'}`} onClick={() => act(() => controller.closeTab(tab().id))}/>
          </>}/>
        <Show when={__FACTORY_DEV__}><CaptureWidget context={() => {const tab = selection().native.find(t => t.local && t.active); return tab ? `Hydra browser: ${tab.title} (${tab.url})` : 'Hydra browser shell';}}/></Show>
        <div ref={toolsRow} class="sidebar-tools" role="group" aria-label="Extensions and settings">
          <IconButton class="settings-trigger" variant="ghost" size="sm" label="Settings" icon="settings" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}/>
        </div>
      </aside>

      <Show when={selectedInternal()} keyed>{url => <div classList={{"integration-host": !boardIdFromUrl(url) && !agentIdFromUrl(url)}}>{integrationViews.tab(url)}</div>}</Show>
      <SidebarResizer host={app} initialWidth={repository.snapshot().preferences.find(row => row.id === 'profile')?.sidebarWidth}
        save={width => act(() => repository.client.dispatch('setSidebarWidth', width))}/>
      <Show when={newTabOpen()}><NewTabPopup chooseCurrentParent={() => setNewTabParent(activeParent()?.id ?? null)} parents={visibleTabs().filter(tab => !tab.parentTabId).map(tab => ({id: tab.id, title: boardTitle(tab.url) || tab.title, url: tab.url, faviconUrl: selection().native.find(native => native.id === tab.id)?.faviconUrl, emoji: boardEmoji(tab.url)}))} parent={newTabParent()} setParent={setNewTabParent} close={() => setNewTabOpen(false)} navigate={(url, title) => controller.createTab(url, title || 'New tab', newTabParent())} whiteboard={() => createWhiteboard(newTabParent())} agent={id => openAgent(id, newTabParent())}
        search={searchAddresses}/></Show>
      <div class="empty-state" classList={{"has-whiteboard": !!selectedBoard(), "has-agent": !!selectedAgent(), "has-integration": !!selectedInternal()}}><EmptyState icon="layers" title={current()?.name || 'Hydra'} description="A fresh space for your next idea.">
        <Button variant="primary" onClick={() => openNewTab()}><Icon name="plus" size={16}/>Open a tab</Button>
      </EmptyState></div>
      <Show when={!editing() && !removing() && (error() || workspaces.error() || tabs.error())}><div class="error" role="alert">{error() || String(workspaces.error() || tabs.error())}</div></Show>
      <Dialog id="hydra-settings" open={settingsOpen()} onClose={() => setSettingsOpen(false)} title="Settings">
        <Show when={settingsOpen()}><SettingsPanel>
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
    </>;
  }
  render(Shell, mount);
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
