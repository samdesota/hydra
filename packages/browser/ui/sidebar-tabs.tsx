import {folderTree} from './folder-tree';
import {For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX} from 'solid-js';
import type {SavedTab, Workspace} from './model';
import {MoveToMenu} from './move-to-menu';
import type {Folder, FolderTab, SidebarMove} from './folder-model';
import {FolderName} from './folder-name';
import {createSidebarDrag, type SidebarItem} from './sidebar-drag';
import {Button, Dialog, Icon, IconButton} from './design-system';

export function SidebarTabs(props: {
  workspaces: Workspace[]; moveToWorkspace: (ids: string[], workspaceId: string, contextId: string) => Promise<void>;
  tabs: SavedTab[]; folders: Folder[]; memberships: FolderTab[]; workspaceId: string; selectedId: string;
  renderTab: (tab: () => SavedTab) => JSX.Element;
  createFolder: (tabIds: string[], parentId?: string | null) => Promise<string>;
  updateFolder: (id: string, values: {name?: string; collapsed?: number}) => Promise<void>;
  removeFolder: (id: string, closeTabs: boolean) => Promise<void>;
  closeTab: (id: string) => Promise<void>;
  moveItems: (move: SidebarMove) => Promise<void>; report: (error: unknown) => void;
}) {
  let list!: HTMLElement, dropLine!: HTMLDivElement, shield!: HTMLDivElement, menu!: HTMLDivElement;
  let contextFolderId: string | null = null;
  let anchor = '', previousWorkspace = props.workspaceId;
  let menuFocus: HTMLElement | null = null;
  const [selected, setSelected] = createSignal<string[]>([]);
  const [editing, setEditing] = createSignal('');
  const [contextItem, setContextItem] = createSignal<SidebarItem | undefined>();
  const [removing, setRemoving] = createSignal<Folder | null>(null);
  const [removingBusy, setRemovingBusy] = createSignal(false);
  const [removeError, setRemoveError] = createSignal('');
  async function remove(closeTabs: boolean) {
    const folder = removing();
    if (!folder || removingBusy()) return;
    setRemovingBusy(true); setRemoveError('');
    try {await props.removeFolder(folder.id, closeTabs); setRemoving(null);}
    catch (error) {setRemoveError(String(error instanceof Error ? error.message : error));}
    finally {setRemovingBusy(false);}
  }
  const [preview, setPreview] = createSignal<SidebarItem[] | null>(null);
  const [busy, setBusy] = createSignal(false);
  const tabById = createMemo(() => new Map(props.tabs.map(tab => [tab.id, tab])));
  const folderById = createMemo(() => new Map(props.folders.map(folder => [folder.id, folder])));
  const tree = createMemo(() => folderTree({tabs: props.tabs, folders: props.folders, folderTabs: props.memberships}));
  const ordered = createMemo<SidebarItem[]>(() => {
    const result: SidebarItem[] = [], seen = new Set<string>();
    function visit(parentId: string | null, depth: number) {
      for (const row of tree().children(props.workspaceId, parentId)) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const folder = folderById().get(row.id);
        result.push({id: row.id, folderId: parentId, kind: folder ? 'folder' : 'tab', depth});
        if (folder && !folder.collapsed) visit(row.id, depth + 1);
      }
    }
    visit(null, 0); return result;
  });
  const displayed = () => preview() ?? ordered();
  const items = createMemo(() => new Map(displayed().map(item => [item.id, item])));
  const selection = () => tree().roots(ordered().filter(item => selected().includes(item.id)).map(item => item.id));
  function animatePreview(next: SidebarItem[] | null) {
    if (next?.map(item => item.id).join() === preview()?.map(item => item.id).join()) return;
    const rows = [...list.querySelectorAll<HTMLElement>('[data-item-id]')];
    const tops = new Map(rows.map(row => [row.dataset.itemId, row.getBoundingClientRect().top]));
    setPreview(next);
    queueMicrotask(() => {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      for (const row of rows) {
        const delta = (tops.get(row.dataset.itemId) ?? 0) - row.getBoundingClientRect().top;
        if (Math.abs(delta) > .5) row.animate([{transform: `translateY(${delta}px)`}, {transform: 'translateY(0)'}], {duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)'});
      }
    });
  }
  const drag = createSidebarDrag({list: () => list, line: () => dropLine, shield: () => shield, items: ordered, workspace: () => props.workspaceId,
    selected: selection, move: props.moveItems, report: props.report, preview: animatePreview});
  createEffect(() => {
    const rows = ordered();
    drag.invalidate(props.workspaceId, rows);
    if (props.workspaceId !== previousWorkspace) {previousWorkspace = props.workspaceId; setSelected([]); setEditing(''); anchor = '';}
    else setSelected(current => current.filter(id => rows.some(row => row.id === id)));
  });
  async function create(group: boolean) {
    if (busy()) return;
    setBusy(true);
    try {setEditing(await props.createFolder(group ? selection() : [], group ? null : contextFolderId)); setSelected([]);}
    catch (error) {props.report(error);}
    finally {setBusy(false);}
  }
  function click(event: MouseEvent) {
    if (drag.suppress()) {event.preventDefault(); event.stopPropagation(); return;}
    const target = event.target as HTMLElement;
    if (target.closest('.tab-close, .folder-close, input')) return;
    if (target.closest('.folder-toggle')) {setSelected([]); return;}
    const row = target.closest<HTMLElement>('[data-item-id]');
    if (!row) return;
    const id = row.dataset.itemId!;
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      event.preventDefault(); event.stopPropagation();
      const visible = ordered().map(item => item.id);
      if (event.shiftKey) {
        const start = Math.max(0, visible.indexOf(anchor || props.selectedId || id));
        const end = visible.indexOf(id);
        const range = visible.slice(Math.min(start, end), Math.max(start, end) + 1);
        setSelected(event.metaKey || event.ctrlKey ? [...new Set([...selected(), ...range])] : range);
      } else {setSelected(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]); anchor = id;}
      row.querySelector<HTMLButtonElement>('.tab-select, .folder-name')?.focus();
    } else {anchor = id; setSelected([id]);}
  }
  function key(event: KeyboardEvent) {
    if ((event.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return;
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'g') {
      event.preventDefault(); event.stopPropagation();
      if (!selection().length && props.selectedId) setSelected([props.selectedId]);
      void create(true);
    } else if (event.key === 'Escape') {setSelected([]); anchor = '';}
  }
  function context(event: MouseEvent) {
    if ((event.target as HTMLElement).closest('input')) return;
    event.preventDefault();
    const item = items().get((event.target as HTMLElement).closest<HTMLElement>('[data-item-id]')?.dataset.itemId || '');
    setContextItem(item);
    contextFolderId = item?.kind === 'folder' ? item.id : item?.folderId ?? null;
    menuFocus = (list.getRootNode() as ShadowRoot).activeElement as HTMLElement | null;
    menu.style.left = `${Math.min(event.clientX, innerWidth - 210)}px`;
    menu.showPopover();
    menu.style.top = `${Math.max(0, Math.min(event.clientY, innerHeight - menu.getBoundingClientRect().height - 8))}px`;
    menu.querySelector<HTMLButtonElement>('button')?.focus();
  }
  onMount(() => {
    const sidebar = list.closest('aside')!;
    list.addEventListener('click', click, true);
    sidebar.addEventListener('contextmenu', context);
    sidebar.addEventListener('keydown', key, true);
    onCleanup(() => {list.removeEventListener('click', click, true); sidebar.removeEventListener('contextmenu', context); sidebar.removeEventListener('keydown', key, true);});
  });
  return <>
    <nav ref={list} class="tab-list" aria-label="Tabs" classList={{'tabs-dragging': drag.active()}} onDragStart={event => event.preventDefault()}>
      <For each={displayed().map(item => item.id)}>{id => {
        const initial = items().get(id)!;
        const item = () => items().get(id) ?? initial;
        const initialTab = tabById().get(id)!;
        const initialFolder = folderById().get(id)!;
        const folder = () => folderById().get(id) ?? initialFolder;
        return <div class={initial.kind === 'tab' ? 'tab-row' : 'folder-row'} data-item-id={id}
          data-tab-id={initial.kind === 'tab' ? id : undefined} data-folder-id={initial.kind === 'folder' ? id : undefined}
          classList={{selected: props.selectedId === id, 'multi-selected': selected().length > 1 && selected().includes(id), 'folder-child': !!item().folderId}}
          style={{'margin-left': `${item().depth * 12}px`}}
          onPointerDown={event => drag.start(event, item())}>
          <Show when={initial.kind === 'folder'} fallback={props.renderTab(() => tabById().get(id) ?? initialTab)}>
            <button type="button" class="folder-toggle" aria-label={`${folder()?.collapsed ? 'Expand' : 'Collapse'} ${folder()?.name}`}
              aria-expanded={!folder()?.collapsed} onClick={() => void props.updateFolder(id, {collapsed: folder().collapsed ? 0 : 1}).catch(props.report)}>
              <Icon name={folder()?.collapsed ? 'folder' : 'folder-open'} size={16}/>
            </button>
            <FolderName folder={folder()} editing={editing() === id} edit={() => setEditing(id)} finish={() => setEditing('')}
              setCollapsed={collapsed => props.updateFolder(id, {collapsed})} save={name => props.updateFolder(id, {name})} report={props.report}/>
            <IconButton class="folder-close" variant="ghost" size="sm" icon="close" label={`Remove ${folder()?.name} folder`}
              onClick={() => {setRemoveError(''); setRemoving(folder());}}/>
          </Show>
        </div>;
      }}</For>
      <div ref={dropLine} class="sidebar-drop-line" aria-hidden="true" hidden/>
    </nav>
    <div ref={shield} class="tab-drag-shield" popover="manual" aria-hidden="true" onLostPointerCapture={() => {if (drag.active()) drag.cancel();}}/>
    <div ref={menu} class="workspace-menu sidebar-menu" popover="auto" role="menu" aria-label="Sidebar actions" onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') {menu.hidePopover(); menuFocus?.focus();}
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const buttons = [...menu.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled), :scope > .sidebar-move > button')];
        const index = buttons.indexOf((menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement);
        buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }
    }}><button type="button" role="menuitem" disabled={busy()} onClick={() => {menu.hidePopover(); void create(false);}}>
      <Icon name="folder" size={15}/>Create new folder</button>
      <Show when={contextItem()?.kind === 'folder'}>
        <button type="button" role="menuitem" class="sidebar-rename-folder" onClick={() => {
          menu.hidePopover(); setEditing(contextItem()!.id);
        }}><Icon name="edit" size={15}/>Rename folder</button>
        <button type="button" role="menuitem" class="sidebar-remove-folder" onClick={() => {
          menu.hidePopover(); setRemoveError(''); setRemoving(folderById().get(contextItem()!.id) ?? null);
        }}><Icon name="trash" size={15}/>Remove folder</button>
      </Show>
      <Show when={contextItem()}>
        <MoveToMenu workspaces={props.workspaces} workspaceId={props.workspaceId} onMove={workspaceId => {
          const id = contextItem()!.id;
          const ids = selected().includes(id) ? selection() : [id];
          menu.hidePopover();
          void props.moveToWorkspace(ids, workspaceId, id).catch(props.report);
        }}/>
      </Show>
      <Show when={contextItem()?.kind === 'tab'}>
        <button type="button" role="menuitem" class="sidebar-close-tab" onClick={() => {
          menu.hidePopover(); void props.closeTab(contextItem()!.id).catch(props.report);
        }}><Icon name="close" size={15}/>Close tab</button>
      </Show>
    </div>
    <Dialog id="hydra-remove-folder" open={!!removing()} onClose={() => setRemoving(null)}
      title={`Remove “${removing()?.name || 'folder'}”?`} description="Remove the folder and choose what happens to its tabs.">
      <Show when={removeError()}><p class="dialog-error" role="alert">{removeError()}</p></Show>
      <div class="folder-remove-actions">
        <Button class="folder-remove-keep" disabled={removingBusy()} onClick={() => void remove(false)}>Keep tabs</Button>
        <Button class="folder-remove-all" variant="danger" disabled={removingBusy()} onClick={() => void remove(true)}>Close tabs</Button>
        <Button variant="ghost" disabled={removingBusy()} onClick={() => setRemoving(null)}>Cancel</Button>
      </div>
    </Dialog>
    <span class="tab-reorder-announcement" role="status" aria-live="polite">{drag.announcement()}</span>
  </>;
}
