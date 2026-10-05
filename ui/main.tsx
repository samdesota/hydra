import {For, Show, createSignal, onCleanup} from 'solid-js';
import {render} from 'solid-js/web';
import {createGatewayQuery} from '@438d/hyapp/solid';
// These modules are served by Chromium; keep them external to the npm bundle.
// @ts-ignore Chromium-generated module
import '../webui_browser.js';
// @ts-ignore Chromium-provided bridge
import {sendWithPromise} from 'chrome://resources/js/cr.js';
// @ts-ignore Local Chromium adapter
import {connect, diagnostic} from './api.js';
// @ts-ignore Local Chromium adapter
import {createLayout} from './layout.js';
import {createController, type NativeTab} from './controller';
import {openBrowserPersistence, openRepository} from './repository';
import {tabsQuery, workspaceQuery} from './model';

window.addEventListener('error', event => diagnostic('error', {message: event.message}));
window.addEventListener('unhandledrejection', event => diagnostic('rejection', {message: String(event.reason?.stack || event.reason)}));

async function start() {
  const app = document.querySelector('webui-browser-app') as any;
  await app.updateComplete;
  const {api, region} = await connect(app);
  const layout = createLayout(api, region);
  const channel = new BroadcastChannel('hydra-workspaces');
  const repository = await openRepository(await openBrowserPersistence(), () => channel.postMessage('changed'));
  const [error, setError] = createSignal('');
  const report = (cause: unknown) => { setError(String(cause)); diagnostic('workspace-error', {message: String(cause)}); };
  const controller = await createController(repository, api, {
    snapshot: () => sendWithPromise('hydraNativeTabs') as Promise<NativeTab[]>,
    bind: (nativeId, id) => sendWithPromise('hydraBindTab', nativeId, id),
    activate: id => sendWithPromise('hydraActivateTab', id),
  }, report);
  channel.onmessage = () => { void controller.reconcile().catch(report); };
  Object.defineProperty(window, 'hydra', {value: Object.freeze({...api, layout,
    workspaces: controller, database: {snapshot: repository.snapshot, client: repository.client},
  })});
  const style = document.createElement('link');
  style.rel = 'stylesheet'; style.href = 'hydra/shell.css';
  await new Promise<void>((resolve, reject) => {
    style.onload = () => resolve(); style.onerror = () => reject(new Error('Shell stylesheet failed to load'));
    app.shadowRoot.append(style);
  });
  const mount = document.createElement('div');
  mount.id = 'hydra-shell'; app.shadowRoot.append(mount);
  const act = (action: () => unknown) => { setError(''); Promise.resolve().then(action).catch(report); };
  function Shell() {
    const workspaces = createGatewayQuery(repository.client, workspaceQuery);
    const tabs = createGatewayQuery(repository.client, tabsQuery);
    const [selection, setSelection] = createSignal(controller.state());
    const [editing, setEditing] = createSignal<'create' | 'rename' | null>(null);
    const [name, setName] = createSignal('');
    let dialog!: HTMLDialogElement;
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
    const visibleTabs = () => (tabs.data() || []).filter(tab => tab.workspaceId === selection().workspaceId);
    function edit(mode: 'create' | 'rename') {
      setEditing(mode); setName(mode === 'rename' ? current()?.name || '' : ''); dialog.showModal();
    }
    return <>
      <header class="workspace-bar" aria-label="Workspaces">
        <div class="workspace-tabs" role="tablist" aria-label="Workspaces">
          <For each={workspaces.data()}>{workspace =>
            <button role="tab" aria-selected={workspace.id === selection().workspaceId}
              data-workspace-id={workspace.id} onClick={() => act(() => controller.selectWorkspace(workspace.id))}
              onDblClick={() => edit('rename')}>{workspace.name}</button>
          }</For>
        </div>
        <button class="icon-button" aria-label="New workspace" onClick={() => edit('create')}>+</button>
        <span class="brand">HYDRA</span>
      </header>
      <aside class="sidebar" aria-label="Workspace tabs">
        <div class="workspace-heading"><span>{current()?.name}</span>
          <button class="icon-button" aria-label="Rename workspace" onClick={() => edit('rename')}>···</button></div>
        <button class="new-tab" onClick={() => act(() => controller.createTab())}><span>+</span> New tab</button>
        <nav class="tab-list" aria-label="Tabs">
          <For each={visibleTabs()}>{tab => <div class="tab-row" classList={{selected: selection().selectedId === tab.id}}
            data-tab-id={tab.id} draggable="true" onDragStart={event => event.dataTransfer!.setData('text/hydra-tab', tab.id)}>
            <button class="tab-select" title={tab.url} onClick={() => act(() => controller.selectTab(tab.id))}>
              <span class="tab-mark">◇</span><span>{tab.title || 'New tab'}</span>
            </button>
            <button class="tab-close" aria-label={`Close ${tab.title}`} onClick={() => act(() => controller.closeTab(tab.id))}>×</button>
          </div>}</For>
        </nav>
        <Show when={!visibleTabs().length}><p class="sidebar-hint">A little room to think.<br/>Open a tab to get started.</p></Show>
        <div class="sidebar-footer"><span>YOUR SPACE</span><span>{visibleTabs().length} tabs</span></div>
      </aside>
      <div class="empty-state"><div class="empty-glyph">h</div><h1>{current()?.name || 'Hydra'}</h1><p>A fresh space for your next idea.</p>
        <button onClick={() => act(() => controller.createTab())}>Open a tab <span>↗</span></button></div>
      <Show when={error() || workspaces.error() || tabs.error()}><div class="error" role="alert">{error() || String(workspaces.error() || tabs.error())}</div></Show>
      <dialog ref={dialog} id="hydra-menu" aria-label="Workspace name">
        <form onSubmit={event => { event.preventDefault(); act(async () => {
          if (editing() === 'create') await controller.createWorkspace(name());
          else await controller.renameWorkspace(selection().workspaceId, name());
          dialog.close();
        }); }}>
          <h2>{editing() === 'create' ? 'New workspace' : 'Rename workspace'}</h2>
          <label>Name<input autofocus value={name()} onInput={event => setName(event.currentTarget.value)} required maxlength={100}/></label>
          <div class="dialog-actions"><button type="button" onClick={() => dialog.close()}>Cancel</button><button type="submit">Save</button></div>
        </form>
      </dialog>
    </>;
  }
  render(Shell, mount);
  // Workspace drop targets are stable DOM controls; web surfaces never move.
  mount.addEventListener('dragover', event => { if ((event.target as Element).closest('[data-workspace-id]')) event.preventDefault(); });
  mount.addEventListener('drop', event => {
    const target = (event.target as Element).closest<HTMLElement>('[data-workspace-id]');
    const id = event.dataTransfer?.getData('text/hydra-tab');
    if (target && id) { event.preventDefault(); act(() => controller.moveTab(id, target.dataset.workspaceId!)); }
  });
  document.documentElement.dataset.hydraReady = 'true';
  diagnostic('shell-ready', {framework: 'solid', schemaVersion: 1});
}
start().catch(error => {
  diagnostic('startup-failed', {message: String(error.stack || error)});
  const failure = document.createElement('p'); failure.textContent = `Hydra could not start: ${error.message}`;
  failure.style.cssText = 'position:fixed;inset:40px;background:white;color:#900;padding:24px;z-index:99999';
  document.body.append(failure);
});
