import {foldersQuery, folderTabsQuery} from './folder-model';
import {boardIdFromUrl, boardUrl} from '../../whiteboard/src/model';
import {WhiteboardBrowser} from './whiteboard-browser';
import {WhiteboardEditor} from '../../whiteboard/src/editor';
import {openRepository as openWhiteboards} from '../../whiteboard/src/repository';
import {openBrowserPersistence as openWhiteboardPersistence} from '../../whiteboard/src/persistence';
import {AgentView} from '../../agents/src/main';
import {agentIdFromUrl, agentTabUrl} from '../../agents/src/tabs';
import {configureAgentTransport, browserAgentTransport} from '../../agents/src/client';
import {For, Show, createSignal, onCleanup, onMount} from 'solid-js';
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
import {tabsQuery, workspaceQuery, type Workspace} from './model';
import {CaptureWidget} from '../../factory/widget/capture-widget';
declare const __FACTORY_DEV__: boolean;
import {EmojiPicker} from './emoji-picker';
import {DEFAULT_HUE} from './workspace-appearance';
import {WorkspaceTab} from './workspace-tab';
import {SidebarResizer} from './sidebar-resizer';
import {SidebarTabs} from './sidebar-tabs';
import {TabFavicon} from './tab-favicon';
import {NewTabPopup} from './new-tab-popup';
import type {Suggestion} from './new-tab-model';
import {NavigationBar} from './navigation-bar';
import {Button, Dialog, EmptyState, Field, HuePicker, Icon, IconButton, Input, Segmented, Select, createTheme, type ThemeMode} from './design-system';

window.addEventListener('error', event => diagnostic('error', {message: event.message}));
window.addEventListener('unhandledrejection', event => diagnostic('rejection', {message: String(event.reason?.stack || event.reason)}));

async function start() {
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
  // @ts-ignore Chromium-generated module
  await import('../webui_browser.js');
  const app = document.querySelector('webui-browser-app') as any;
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
  const browserCards = new Set(whiteboards.snapshot().flatMap(board => board.cards.filter(card => card.kind === 'browser').map(card => card.id)));
  const controller = await createController(repository, api, {
    snapshot: () => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>,
    bind: (nativeId, id) => sendWithPromise('hydraBindTab', nativeId, id),
    activate: id => sendWithPromise('hydraActivateTab', id),
  }, report, id => browserCards.has(id));
  let previousBrowserCards = new Set(browserCards);
  whiteboards.subscribe(() => {
    const current = new Set(whiteboards.snapshot().flatMap(board => board.cards.filter(card => card.kind === 'browser').map(card => card.id)));
    for (const id of current) browserCards.add(id);
    for (const id of previousBrowserCards) if (!current.has(id)) void controller.closeEmbeddedTab(id).catch(report);
    previousBrowserCards = current;
  });
  channel.onmessage = () => { void controller.reconcile().catch(report); };
  Object.defineProperty(window, 'hydra', {value: Object.freeze({...api, layout,
    workspaces: controller, whiteboards: {snapshot: whiteboards.snapshot, client: whiteboards.client, refresh: whiteboards.refresh}, database: {snapshot: repository.snapshot, client: repository.client},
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
    async function openAgent(id: string) {
      const existing = repository.snapshot().tabs.find(tab => agentIdFromUrl(tab.url) === id);
      if (existing) await controller.selectTab(existing.id);
      else await controller.createTab(agentTabUrl(id), 'Agent session');
    }
    const [settingsOpen, setSettingsOpen] = createSignal(false);
    const [newTabOpen, setNewTabOpen] = createSignal(false);
    const boardTitle = (url: string) => { boardRevision(); const id = boardIdFromUrl(url); return id ? whiteboards.title(id) : undefined; };
    const selectedBoard = () => boardIdFromUrl(tabs.data()?.find(tab => tab.id === selection().selectedId)?.url || '');
    async function createWhiteboard() {
      const id = crypto.randomUUID();
      await whiteboards.change({type: 'create', id});
      await controller.createTab(boardUrl(id), 'Whiteboard');
    }
    onMount(() => {
      const open = () => {setNewTabOpen(true);};
      const shortcut = (event: KeyboardEvent) => {
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 't') {
          event.preventDefault(); open();
        }
      };
      window.addEventListener('hydra-new-tab', open);
      window.addEventListener('keydown', shortcut);
      onCleanup(() => {window.removeEventListener('hydra-new-tab', open); window.removeEventListener('keydown', shortcut);});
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
    const visibleTabs = () => (tabs.data() || []).filter(tab => tab.workspaceId === selection().workspaceId);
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
    function restoreWorkspaceFocus(id: string) {
      queueMicrotask(() => {
        const button = mount.querySelector<HTMLButtonElement>(`[data-workspace-id="${id}"]`)
          || mount.querySelector<HTMLButtonElement>(`[data-workspace-id="${selection().workspaceId}"]`);
        button?.focus();
      });
    }
    function selectWorkspaceWithKey(event: KeyboardEvent) {
      const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
      const rows = workspaces.data() || [];
      if (!keys.includes(event.key) || !rows.length) return;
      event.preventDefault();
      const focused = (event.target as HTMLElement).closest<HTMLElement>('[data-workspace-id]');
      const index = rows.findIndex(row => row.id === focused?.dataset.workspaceId);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
        : (index + (event.key === 'ArrowLeft' ? -1 : 1) + rows.length) % rows.length;
      const workspace = rows[next]!;
      mount.querySelector<HTMLButtonElement>(`[data-workspace-id="${workspace.id}"]`)?.focus();
      act(() => controller.selectWorkspace(workspace.id));
    }
    return <>
      <div class="shell-titlebar" aria-hidden="true"/>
      <footer class="workspace-bar" aria-label="Workspaces">
        <div class="workspace-tabs" role="tablist" aria-label="Workspaces" onKeyDown={selectWorkspaceWithKey}>
          <For each={workspaces.data()}>{workspace => <WorkspaceTab workspace={workspace} theme={theme.resolved()}
            selected={workspace.id === selection().workspaceId} canRemove={(workspaces.data()?.length || 0) > 1}
            onSelect={() => act(() => controller.selectWorkspace(workspace.id))}
            onRename={() => edit('rename', workspace)} onRemove={() => remove(workspace)}/>}</For>
        </div>
        <IconButton variant="ghost" size="sm" label="New workspace" icon="plus" onClick={() => edit('create')}/>
      </footer>
      <Show when={!selectedAgent()}><NavigationBar search={searchAddresses} api={api.tabs} report={report} run={act}
        tab={selection().native.find(tab => tab.local && tab.active && tab.id === selection().selectedId)}/></Show>
      <aside id="hydra-sidebar" class="sidebar" aria-label="Workspace tabs">
        <Button class="new-tab" variant="ghost" onClick={() => setNewTabOpen(true)}><Icon name="plus" size={15}/>New tab</Button>
        <SidebarTabs tabs={visibleTabs()} workspaceId={selection().workspaceId} selectedId={selection().selectedId}
          folders={(folders.data() ?? []).filter(folder => folder.workspaceId === selection().workspaceId)} memberships={memberships.data() ?? []}
          closeTab={controller.closeTab} removeFolder={controller.removeFolder} createFolder={controller.createFolder} updateFolder={controller.updateFolder} moveItems={controller.moveSidebarItems} report={report} renderTab={tab => <>
            <Button variant="ghost" class="tab-select" title={agentIdFromUrl(tab().url) ? tab().title : tab().url} aria-current={selection().selectedId === tab().id ? 'page' : undefined}
              onClick={() => act(() => controller.selectTab(tab().id))}>
              <Show when={boardIdFromUrl(tab().url) || agentIdFromUrl(tab().url)} fallback={<TabFavicon url={tab().url} src={selection().native.find(native => native.id === tab().id)?.faviconUrl}/>}><Icon name={boardIdFromUrl(tab().url) ? 'grid' : 'layers'} size={16}/></Show><span>{boardTitle(tab().url) || tab().title || 'New tab'}</span>
            </Button>
            <IconButton class="tab-close" variant="ghost" size="sm" icon="close" label={`Close ${tab().title || 'New tab'}`} onClick={() => act(() => controller.closeTab(tab().id))}/>
          </>}/>
        <Show when={__FACTORY_DEV__}><CaptureWidget context={() => {const tab = selection().native.find(t => t.local && t.active); return tab ? `Hydra browser: ${tab.title} (${tab.url})` : 'Hydra browser shell';}}/></Show>
        <div ref={toolsRow} class="sidebar-tools" role="group" aria-label="Extensions and settings">
          <IconButton class="settings-trigger" variant="ghost" size="sm" label="Settings" icon="settings" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}/>
        </div>
      </aside>
      <Show when={selectedAgent()} keyed>{id => <div class="agent-host"><AgentView openLink={url => act(() => controller.createTab(url))} id={id} newSession={() => setNewTabOpen(true)} open={id => act(() => openAgent(id))} title={title => act(() => {const tab = repository.snapshot().tabs.find(tab => agentIdFromUrl(tab.url) === id); if (tab) return controller.renameTab(tab.id, title);})}/></div>}</Show>
      <SidebarResizer host={app} initialWidth={repository.snapshot().preferences.find(row => row.id === 'profile')?.sidebarWidth}
        save={width => act(() => repository.client.dispatch('setSidebarWidth', width))}/>
      <Show when={newTabOpen()}><NewTabPopup close={() => setNewTabOpen(false)} navigate={url => controller.createTab(url)} whiteboard={createWhiteboard} agent={openAgent}
        search={searchAddresses}/></Show>
      <Show when={selectedBoard()} keyed>{id => <div class="whiteboard-host"><WhiteboardEditor openLink={url => act(() => controller.createTab(url))} id={id} repository={whiteboards} browser={props => <WhiteboardBrowser {...props} search={searchAddresses} api={api.tabs} changes={api.changes}
        ensure={controller.ensureEmbeddedTab} snapshot={() => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>}/>} conversation={(card, boardId) => <AgentView openLink={url => act(() => controller.createTab(url))} id={card.sessionId!} whiteboard={{boardId, cardId: card.id}} beforeSend={() => whiteboards.flush()} open={id => act(() => openAgent(id))} title={title => {if (whiteboards.get(boardId)?.cards.find(item => item.id === card.id)?.content !== title) void whiteboards.change({type: 'patchCard', id: boardId, cardId: card.id, patch: {content: title}}).catch(() => {});}}/>} previewSource={code => 'chrome-untrusted://hydra-whiteboard-preview/?' + encodeURIComponent(code)}/></div>}</Show>
      <div class="empty-state" classList={{"has-whiteboard": !!selectedBoard(), "has-agent": !!selectedAgent()}}><EmptyState icon="layers" title={current()?.name || 'Hydra'} description="A fresh space for your next idea.">
        <Button variant="primary" onClick={() => setNewTabOpen(true)}><Icon name="plus" size={16}/>Open a tab</Button>
      </EmptyState></div>
      <Show when={!editing() && !removing() && (error() || workspaces.error() || tabs.error())}><div class="error" role="alert">{error() || String(workspaces.error() || tabs.error())}</div></Show>
      <Dialog id="hydra-settings" open={settingsOpen()} onClose={() => setSettingsOpen(false)} title="Settings" description="Make Hydra feel like your space.">
        <section class="settings-appearance" aria-labelledby="settings-appearance-heading">
          <h3 id="settings-appearance-heading">Appearance</h3>
          <div class="appearance-controls">
            <Segmented label="Theme" iconsOnly value={theme.mode()} onChange={value => theme.setMode(value as ThemeMode)}
              options={[{value: 'light', label: 'Light theme', icon: 'sun'}, {value: 'dark', label: 'Dark theme', icon: 'moon'}, {value: 'system', label: 'System theme', icon: 'monitor'}]}/>
          </div>
        </section>
      </Dialog>
      <Dialog id="hydra-menu" open={editing() !== null} onClose={() => { setEditing(null); restoreWorkspaceFocus(editId()); }}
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
              setEditing(null); restoreWorkspaceFocus(id || controller.state().workspaceId);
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
        onClose={() => { const id = removing()?.id || ''; setRemoving(null); restoreWorkspaceFocus(id); }}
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
  document.documentElement.dataset.hydraReady = 'true';
  diagnostic('shell-ready', {framework: 'solid', schemaVersion: repository.snapshot().version});
}
start().catch(error => {
  diagnostic('startup-failed', {message: String(error.stack || error)});
  const failure = document.createElement('p'); failure.textContent = `Hydra could not start: ${error.message}`;
  failure.style.cssText = 'position:fixed;inset:40px;background:white;color:#900;padding:24px;z-index:99999';
  document.body.append(failure);
});
