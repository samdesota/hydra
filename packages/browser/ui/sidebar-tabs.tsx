import {folderTree} from './folder-tree';
import {For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX} from 'solid-js';
import {isTemporary, type SavedTab, type Workspace} from './model';
import {MoveToMenu} from './move-to-menu';
import type {Folder, FolderTab} from './folder-model';
import {FolderName} from './folder-name';
import {INDENT, type ItemDrag} from './item-drag';
type Section = 'permanent' | 'temporary';
type SidebarItem = {id:string;folderId:string|null;kind:'tab'|'folder';depth:number;section:Section};
import {Button, Dialog, Icon, IconButton} from './design-system';
import type {IconName} from './design-system/icons';

export function SidebarTabs(props: {
  drag: ItemDrag;
  workspaces: Workspace[]; moveToWorkspace: (ids: string[], workspaceId: string, contextId: string) => Promise<void>;
  tabs: SavedTab[]; folders: Folder[]; memberships: FolderTab[]; workspaceId: string; selectedId: string;
  renderTab: (tab: () => SavedTab) => JSX.Element;
  createFolder: (tabIds: string[], parentId?: string | null) => Promise<string>;
  updateFolder: (id: string, values: {name?: string; collapsed?: number}) => Promise<void>;
  removeFolder: (id: string, closeTabs: boolean) => Promise<void>;
  closeTab: (id: string) => Promise<void>;
  clearTemporary: () => Promise<void>;
  report: (error: unknown) => void;
  newTab: () => void;
  /** Sidebar filter: only matching tabs (and their folders/parents) show while set. */
  filter?: (tab: SavedTab) => boolean;
  filterFolder?: (folder: Folder) => boolean;
  footer?: JSX.Element;
  /** Extra right-click menu items for a tab (for example Manage app). */
  tabActions?: (tab: SavedTab) => {label: string; icon: IconName; run: () => void}[];
}) {
  let list!: HTMLElement, menu!: HTMLDivElement;
  const drag = props.drag;
  let contextFolderId: string | null = null;
  let anchor = '', previousWorkspace = props.workspaceId;
  let menuFocus: HTMLElement | null = null;
  const [selected, setSelected] = createSignal<string[]>([]);
  const [editing, setEditing] = createSignal('');
  const expandedTabs = drag.expanded;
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
  const [busy, setBusy] = createSignal(false);
  const tabById = createMemo(() => new Map(props.tabs.map(tab => [tab.id, tab])));
  const folderById = createMemo(() => new Map(props.folders.map(folder => [folder.id, folder])));
  const tree = createMemo(() => folderTree({tabs: props.tabs, folders: props.folders, folderTabs: props.memberships}));
  // While filtering, keep matching tabs plus every folder/parent above them; a
  // matching folder keeps its whole subtree. Containers open so matches show.
  const matching = createMemo(() => {
    if (!props.filter) return null;
    const keep = new Set<string>();
    const add = (id: string) => {keep.add(id); for (const ancestor of tree().ancestors(id)) if (ancestor) keep.add(ancestor);};
    for (const tab of props.tabs) if (props.filter(tab)) add(tab.id);
    for (const folder of props.folders) if (props.filterFolder?.(folder)) for (const id of tree().subtree(folder.id)) add(id);
    return keep;
  });
  const ordered = createMemo<SidebarItem[]>(() => {
    const result: SidebarItem[] = [], seen = new Set<string>(), keep = matching();
    function visit(rows: {id: string}[], parentId: string | null, depth: number, section: Section) {
      for (const row of rows) {
        if (seen.has(row.id) || (keep && !keep.has(row.id))) continue;
        seen.add(row.id);
        const folder = folderById().get(row.id);
        result.push({id: row.id, folderId: parentId, kind: folder ? 'folder' : 'tab', depth, section});
        if (keep || drag.expanded().has(row.id) || (folder && !folder.collapsed) || (!folder && expandedTabs().has(row.id))) visit(tree().children(props.workspaceId, row.id), row.id, depth + 1, section);
      }
    }
    // Root rows split into the permanent section (folders and kept tabs) and
    // the temporary section; descendants always render with their root.
    const roots = tree().children(props.workspaceId, null);
    const temporary = (id: string) => {const tab = tabById().get(id); return !!tab && isTemporary(tab);};
    visit(roots.filter(row => !temporary(row.id)), null, 0, 'permanent');
    visit(roots.filter(row => temporary(row.id)), null, 0, 'temporary');
    return result;
  });
  const displayed = ordered;
  const hasTemporary = () => ordered().some(item => item.section === 'temporary');
  // The divider appears once anything is kept or the temporary section has tabs.
  const showDivider = () => !props.filter && ordered().length > 0;
  const [clearing, setClearing] = createSignal(false);
  async function clear() {
    if (clearing()) return;
    setClearing(true);
    try {await props.clearTemporary();} catch (error) {props.report(error);} finally {setClearing(false);}
  }
  const items = createMemo(() => new Map(displayed().map(item => [item.id, item])));
  const selection = () => tree().roots(ordered().filter(item => selected().includes(item.id)).map(item => item.id));
  createEffect(() => {
    const rows = ordered();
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
    if (target.closest('.folder-toggle, .subtab-toggle')) {setSelected([]); return;}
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
  const row = (id: string) => {
    const initial = items().get(id)!;
    const item = () => items().get(id) ?? initial;
    const initialTab = tabById().get(id)!;
    const initialFolder = folderById().get(id)!;
    const folder = () => {const row=folderById().get(id) ?? initialFolder;return row&&drag.expanded().has(id)?{...row,collapsed:0}:row;};
    return <div class={initial.kind === 'tab' ? 'tab-row' : 'folder-row'} data-item-id={id} data-section={item().section} data-drag-id={id} data-drag-surface="sidebar" aria-keyshortcuts="Alt+Shift+M" data-container-id={item().folderId || ""}
      data-tab-id={initial.kind === 'tab' ? id : undefined} data-folder-id={initial.kind === 'folder' ? id : undefined}
      classList={{'item-drag-source': drag.moving().includes(id), 'has-subtabs': props.tabs.some(tab => tab.parentTabId === id), 'subtab-row': !!tabById().get(id)?.parentTabId, selected: props.selectedId === id || props.tabs.some(tab => tab.id === props.selectedId && tab.parentTabId === id), 'multi-selected': selected().length > 1 && selected().includes(id), 'folder-child': !!item().folderId}}
      style={{'margin-left': `${item().depth * INDENT}px`}}
      onPointerDown={event => drag.start(event,id,selection())}>
      <Show when={props.tabs.some(tab => tab.parentTabId === id)}>
        <button type="button" class="subtab-toggle" aria-label={`${expandedTabs().has(id) ? 'Collapse' : 'Expand'} subtabs`} aria-expanded={expandedTabs().has(id)} onClick={event => {event.stopPropagation(); drag.setOpen(id,!expandedTabs().has(id)); if(event.detail > 0) event.currentTarget.blur();}}><Icon name="chevron" size={14}/></button>
      </Show>
      <Show when={initial.kind === 'folder'} fallback={props.renderTab(() => tabById().get(id) ?? initialTab)}>
        <button type="button" class="folder-toggle" aria-label={`${folder()?.collapsed ? 'Expand' : 'Collapse'} ${folder()?.name}`}
          aria-expanded={drag.expanded().has(id)||!folder()?.collapsed} onClick={() => {const open=drag.expanded().has(id)||!folder().collapsed;drag.setOpen(id,false);void props.updateFolder(id,{collapsed:open?1:0}).catch(props.report);}}>
          <Icon name={folder()?.collapsed ? 'folder' : 'folder-open'} size={16}/>
        </button>
        <FolderName folder={folder()} editing={editing() === id} edit={() => setEditing(id)} finish={() => setEditing('')}
          setCollapsed={collapsed => {drag.setOpen(id,false);return props.updateFolder(id,{collapsed});}} save={name => props.updateFolder(id, {name})} report={props.report}/>
        <IconButton class="folder-close" variant="ghost" size="sm" icon="close" label={`Remove ${folder()?.name} folder`}
          onClick={() => {setRemoveError(''); setRemoving(folder());}}/>
      </Show>
    </div>;
  };
  return <>
    <nav ref={list} class="tab-list" aria-label="Tabs" classList={{'tabs-dragging': drag.active()}} onDragStart={event => event.preventDefault()}>
      <For each={displayed().filter(item => item.section === 'permanent').map(item => item.id)}>{row}</For>
      <Show when={showDivider()}>
        <div class="tab-section-divider" data-section-divider role="separator" aria-label="Temporary tabs">
          <span class="tab-section-rule" aria-hidden="true"/>
          <Show when={hasTemporary()}>
            <Button class="tab-section-clear" variant="ghost" size="sm" disabled={clearing()} data-tooltip="Close all tray tabs" onClick={() => void clear()}>Clear</Button>
          </Show>
        </div>
      </Show>
      <Show when={!props.filter}>
        <Button class="new-tab" variant="ghost" onClick={() => props.newTab()}><Icon name="plus" size={15}/>New tab</Button>
      </Show>
      <For each={displayed().filter(item => item.section === 'temporary').map(item => item.id)}>{row}</For>
      <Show when={props.filter && !ordered().length}><p class="sidebar-search-empty">No matching tabs in this workspace</p></Show>
      {props.footer}
    </nav>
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
        <button type="button" role="menuitem" onClick={()=>{const id=contextItem()!.id;menu.hidePopover();drag.openKeyboard(id,selection());}}>Move…</button>
        <MoveToMenu workspaces={props.workspaces} workspaceId={props.workspaceId} onMove={workspaceId => {
          const id = contextItem()!.id;
          const ids = selected().includes(id) ? selection() : [id];
          menu.hidePopover();
          void props.moveToWorkspace(ids, workspaceId, id).catch(props.report);
        }}/>
      </Show>
      <Show when={contextItem()?.kind === 'tab' && tabById().get(contextItem()!.id)} keyed>{tab =>
        <For each={props.tabActions?.(tab) ?? []}>{action => <button type="button" role="menuitem" onClick={() => {menu.hidePopover(); action.run();}}><Icon name={action.icon} size={15}/>{action.label}</button>}</For>}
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
  </>;
}
