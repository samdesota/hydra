import {For, Show, createMemo, createSignal, onCleanup} from 'solid-js';
import {Button, Icon, IconButton, Input, Select} from './design-system';
import {TabIcon} from './tab-icon';
import {filterBookmarks, inFolder, type Bookmark, type BookmarkFolder} from './bookmark-model';
import type {openRepository} from './repository';

type Dispatch = Awaited<ReturnType<typeof openRepository>>['client']['dispatch'];
/** The top level is shown as a folder named "Bookmarks"; its id is null. */
type FolderKey = string | null;
type Drop = {kind: 'row'; url: string; after: boolean} | {kind: 'end'} | {kind: 'folder'; id: FolderKey} | {kind: 'folder-row'; id: string; after: boolean};
type Drag = {kind: 'bookmark'; id: string; label: string} | {kind: 'folder'; id: string; label: string};

const host = (url: string) => {try {const u = new URL(url); return u.host + (u.pathname === '/' ? '' : u.pathname);} catch {return url;}};

/**
 * Hydra's bookmark manager, a tab page (hydra-bookmarks://manager). Folders are listed on the left, the open folder's
 * bookmarks on the right. Bookmarks drag to reorder or onto a folder to move;
 * folders drag to reorder. Alt+Up/Down reorders the focused bookmark.
 */
export function BookmarksPage(props: {
  bookmarks: Bookmark[]; folders: BookmarkFolder[]; dispatch: Dispatch;
  open: (url: string, title: string) => Promise<unknown>;
}) {
  const [folder, setFolder] = createSignal<FolderKey>(null);
  const [query, setQuery] = createSignal(''), [error, setError] = createSignal('');
  const [editing, setEditing] = createSignal(''), [renaming, setRenaming] = createSignal('');
  const [removed, setRemoved] = createSignal<{row: Bookmark; beforeUrl: string | null}>();
  const [drag, setDrag] = createSignal<Drag>(), [drop, setDrop] = createSignal<Drop>();
  const [ghost, setGhost] = createSignal({x: 0, y: 0});
  let list!: HTMLDivElement, suppressClick = false, cancelDrag: (() => void) | undefined;
  onCleanup(() => cancelDrag?.());
  const current = () => folder() === null ? undefined : props.folders.find(row => row.id === folder());
  // A folder removed elsewhere falls back to the top level.
  const open = (): FolderKey => folder() !== null && !current() ? null : folder();
  const searching = () => !!query().trim();
  const rows = createMemo(() => searching() ? filterBookmarks(props.bookmarks, props.folders, query()) : inFolder(props.bookmarks, open()));
  const count = (id: FolderKey) => inFolder(props.bookmarks, id).length;
  const folderName = (id: FolderKey) => id === null ? 'Bookmarks' : props.folders.find(row => row.id === id)?.name ?? 'Bookmarks';
  const run = (action: () => Promise<unknown>) => {setError(''); action().catch(cause => setError(String(cause instanceof Error ? cause.message : cause)));};

  function remove(row: Bookmark) {
    const siblings = inFolder(props.bookmarks, row.folderId), index = siblings.findIndex(item => item.url === row.url);
    setRemoved({row, beforeUrl: siblings[index + 1]?.url ?? null});
    run(() => props.dispatch('removeBookmark', {url: row.url}));
  }
  function undo() {
    const last = removed(); if (!last) return;
    setRemoved(undefined);
    run(async () => {
      await props.dispatch('addBookmark', {url: last.row.url, title: last.row.title, folderId: last.row.folderId});
      await props.dispatch('moveBookmarks', {urls: [last.row.url], folderId: last.row.folderId, beforeUrl: last.beforeUrl});
    });
  }
  function createFolder() {
    const id = crypto.randomUUID();
    setQuery('');
    run(async () => {await props.dispatch('createBookmarkFolder', {id, name: 'New folder'}); setFolder(id); setRenaming(id);});
  }
  function removeFolder(id: string) {
    setFolder(null);
    run(() => props.dispatch('removeBookmarkFolder', {id}));
  }
  function moveBy(row: Bookmark, step: -1 | 1) {
    const siblings = inFolder(props.bookmarks, row.folderId), index = siblings.findIndex(item => item.url === row.url);
    const target = index + step;
    if (target < 0 || target >= siblings.length) return;
    const beforeUrl = step < 0 ? siblings[target]!.url : siblings[target + 1]?.url ?? null;
    run(() => props.dispatch('moveBookmarks', {urls: [row.url], folderId: row.folderId, beforeUrl}));
  }

  // Pointer drag: rows and folders follow the pointer; the drop target is found by hit-testing.
  function startDrag(event: PointerEvent, next: Drag) {
    // Folder rows are buttons; other controls inside a row keep their own clicks.
    if (event.button !== 0 || (event.target as Element).closest('button:not(.bookmark-folder-button), input, select') || editing() || renaming()) return;
    const start = {x: event.clientX, y: event.clientY}, root = list.getRootNode() as ShadowRoot | Document;
    let started = false;
    const move = (e: PointerEvent) => {
      if (!started && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) return;
      if (!started) {started = true; setDrag(next);}
      setGhost({x: e.clientX, y: e.clientY});
      setDrop(target(root.elementFromPoint(e.clientX, e.clientY), e.clientY, next));
    };
    const end = (commit: boolean) => {
      cancelDrag = undefined;
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key, true);
      if (started) {
        // The click that ends a drag must not open a row or reach anything under the pointer.
        suppressClick = true;
        const swallow = (e: MouseEvent) => {e.stopPropagation(); e.preventDefault();};
        window.addEventListener('click', swallow, true);
        setTimeout(() => {suppressClick = false; window.removeEventListener('click', swallow, true);});
      }
      const where = drop();
      setDrag(undefined); setDrop(undefined);
      if (started && commit && where) finish(next, where);
    };
    const up = () => end(true);
    const key = (e: KeyboardEvent) => {if (e.key === 'Escape' && started) {e.preventDefault(); e.stopPropagation(); end(false);}};
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    window.addEventListener('keydown', key, true);
    cancelDrag = () => end(false);
  }
  function target(element: Element | null, y: number, item: Drag): Drop | undefined {
    if (!element) return;
    const half = (el: Element) => {const r = el.getBoundingClientRect(); return y > r.top + r.height / 2;};
    if (item.kind === 'folder') {
      const row = element.closest<HTMLElement>('[data-folder-id]');
      return row && row.dataset.folderId !== item.id ? {kind: 'folder-row', id: row.dataset.folderId!, after: half(row)} : undefined;
    }
    const folderTarget = element.closest<HTMLElement>('[data-drop-folder]');
    if (folderTarget) {
      const id = folderTarget.dataset.dropFolder || null;
      return id === props.bookmarks.find(row => row.url === item.id)?.folderId ? undefined : {kind: 'folder', id};
    }
    if (searching()) return;
    const row = element.closest<HTMLElement>('[data-bookmark-url]');
    if (row) return row.dataset.bookmarkUrl === item.id ? undefined : {kind: 'row', url: row.dataset.bookmarkUrl!, after: half(row)};
    if (element.closest('.bookmarks-list')) return {kind: 'end'};
  }
  function finish(item: Drag, where: Drop) {
    if (item.kind === 'folder' && where.kind === 'folder-row') {
      const others = props.folders.map(row => row.id).filter(id => id !== item.id), index = others.indexOf(where.id);
      const beforeId = where.after ? others[index + 1] ?? null : where.id;
      if (index >= 0) run(() => props.dispatch('moveBookmarkFolder', {id: item.id, beforeId}));
    } else if (item.kind === 'bookmark') {
      if (where.kind === 'folder') run(() => props.dispatch('moveBookmarks', {urls: [item.id], folderId: where.id, beforeUrl: null}));
      else if (where.kind === 'end') run(() => props.dispatch('moveBookmarks', {urls: [item.id], folderId: open(), beforeUrl: null}));
      else if (where.kind === 'row') {
        const others = rows().filter(row => row.url !== item.id), index = others.findIndex(row => row.url === where.url);
        const beforeUrl = where.after ? others[index + 1]?.url ?? null : where.url;
        run(() => props.dispatch('moveBookmarks', {urls: [item.id], folderId: open(), beforeUrl}));
      }
    }
  }
  const dropOn = (kind: 'row' | 'folder-row', id: string) => {const d = drop(); return d && d.kind === kind && (d.kind === 'row' ? d.url : d.id) === id ? d : undefined;};

  const FolderItem = (item: {id: FolderKey; name: string}) => {
    const active = () => !searching() && open() === item.id, d = () => item.id && dropOn('folder-row', item.id);
    return <li data-drop-folder={item.id ?? ''} data-folder-id={item.id ?? undefined} class="bookmark-folder"
      classList={{active: active(), 'drop-into': drop()?.kind === 'folder' && (drop() as {id: FolderKey}).id === item.id,
        'drop-before': !!d() && !(d() as {after: boolean}).after, 'drop-after': !!d() && (d() as {after: boolean}).after, dragging: drag()?.id === item.id}}
      onPointerDown={event => item.id && startDrag(event, {kind: 'folder', id: item.id, label: item.name})}>
      <Show when={renaming() === item.id && item.id} fallback={
        <button type="button" class="bookmark-folder-button" aria-current={active() ? 'true' : undefined}
          onClick={() => {if (!suppressClick) {setQuery(''); setFolder(item.id);}}} onDblClick={() => item.id && setRenaming(item.id)}>
          <Icon name={item.id === null ? 'star' : active() ? 'folder-open' : 'folder'} size={15}/><span>{item.name}</span><small>{count(item.id)}</small>
        </button>}>
        <RenameInput value={item.name} save={name => {setRenaming(''); if (name && name !== item.name) run(() => props.dispatch('renameBookmarkFolder', {id: item.id!, name}));}} cancel={() => setRenaming('')}/>
      </Show>
    </li>;
  };

  return <div class="bookmarks-page" classList={{'is-dragging': !!drag()}}>
    <header class="bookmarks-page-header">
      <h1>Bookmarks</h1>
      <Input class="bookmarks-search" leadingIcon="search" type="search" aria-label="Search bookmarks" placeholder="Search bookmarks" value={query()}
        onInput={event => setQuery(event.currentTarget.value)} onKeyDown={event => {if (event.key === 'Escape' && query()) {event.preventDefault(); setQuery('');}}}/>
    </header>
    <div class="bookmarks-body">
      <nav class="bookmarks-folders" aria-label="Bookmark folders">
        <ul>
          <FolderItem id={null} name="Bookmarks"/>
          <For each={props.folders}>{row => <FolderItem id={row.id} name={row.name}/>}</For>
        </ul>
        <Button variant="ghost" size="sm" class="bookmarks-new-folder" onClick={createFolder}><Icon name="folder-plus" size={15}/>New folder</Button>
      </nav>
      <section class="bookmarks-content" aria-label={searching() ? 'Search results' : folderName(open())}>
        <header class="bookmarks-heading">
          <h3>{searching() ? `Results for “${query().trim()}”` : folderName(open())}</h3>
          <Show when={!searching() && current()}>{row => <div class="bookmarks-heading-actions">
            <IconButton variant="ghost" size="sm" icon="edit" label="Rename folder" onClick={() => setRenaming(row().id)}/>
            <IconButton variant="ghost" size="sm" icon="trash" label="Delete folder (keeps its bookmarks)" onClick={() => removeFolder(row().id)}/>
          </div>}</Show>
        </header>
        <div ref={list} class="bookmarks-list" role="list">
          <For each={rows()}>{row => {
            const d = () => dropOn('row', row.url) as {after: boolean} | undefined;
            return <div role="listitem" data-bookmark-url={row.url} class="bookmark-row" tabindex={editing() === row.url ? -1 : 0}
              classList={{dragging: drag()?.id === row.url, 'drop-before': !!d() && !d()!.after, 'drop-after': !!d() && d()!.after, editing: editing() === row.url}}
              onPointerDown={event => startDrag(event, {kind: 'bookmark', id: row.url, label: row.title || row.url})}
              onClick={event => {if (!suppressClick && editing() !== row.url && !(event.target as Element).closest('button, input, select')) run(() => props.open(row.url, row.title));}}
              onKeyDown={event => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Enter') {event.preventDefault(); run(() => props.open(row.url, row.title));}
                else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !searching()) {event.preventDefault(); moveBy(row, event.key === 'ArrowUp' ? -1 : 1);}
                else if (event.key === 'Delete' || event.key === 'Backspace') {event.preventDefault(); remove(row);}
              }}>
              <Show when={editing() === row.url} fallback={<>
                <TabIcon url={row.url} size={16}/>
                <span class="bookmark-text"><strong>{row.title || host(row.url)}</strong>
                  <small>{searching() && row.folderId ? `${folderName(row.folderId)} · ` : ''}{host(row.url)}</small></span>
                <span class="bookmark-actions">
                  <IconButton variant="ghost" size="sm" icon="edit" label="Edit bookmark" onClick={() => setEditing(row.url)}/>
                  <IconButton variant="ghost" size="sm" icon="trash" label="Delete bookmark" onClick={() => remove(row)}/>
                </span>
              </>}>
                <BookmarkEditor row={row} folders={props.folders} cancel={() => setEditing('')} save={values => {
                  setEditing('');
                  run(async () => {
                    if (values.title !== row.title || values.url !== row.url) await props.dispatch('updateBookmark', {url: row.url, title: values.title, newUrl: values.url});
                    if (values.folderId !== row.folderId) await props.dispatch('moveBookmarks', {urls: [values.url], folderId: values.folderId, beforeUrl: null});
                  });
                }}/>
              </Show>
            </div>;
          }}</For>
          <Show when={!rows().length}><div class="bookmarks-empty">
            <Icon name={searching() ? 'search' : 'star'} size={20}/>
            <p>{searching() ? 'No bookmarks match your search.' : open() === null ? 'No bookmarks yet. Use the star in the address bar to save a page.' : 'This folder is empty. Drag bookmarks here.'}</p>
          </div></Show>
        </div>
      </section>
    </div>
    <footer class="bookmarks-footer">
      <Show when={removed()} fallback={<span>Drag to reorder or onto a folder · Alt+↑↓ moves the selected bookmark</span>}>
        {last => <span role="status">Removed “{last().row.title || host(last().row.url)}” <Button variant="ghost" size="sm" onClick={undo}>Undo</Button></span>}
      </Show>
      <Show when={error()}><span class="bookmarks-error" role="alert">{error()}</span></Show>
    </footer>
    <Show when={drag()}>{item => <div class="bookmark-drag-ghost" style={{transform: `translate(${ghost().x + 12}px, ${ghost().y + 8}px)`}}>
      <Icon name={item().kind === 'folder' ? 'folder' : 'star'} size={14}/>{item().label}</div>}</Show>
  </div>;
}

function RenameInput(props: {value: string; save: (value: string) => void; cancel: () => void}) {
  let done = false;
  const finish = (value?: string) => {if (done) return; done = true; value === undefined ? props.cancel() : props.save(value.trim());};
  return <Input aria-label="Folder name" class="bookmark-folder-input" value={props.value} maxLength={100}
    ref={element => queueMicrotask(() => {element.focus(); element.select();})}
    onKeyDown={event => {
      if (event.key === 'Enter') {event.preventDefault(); finish(event.currentTarget.value);}
      else if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); finish();}
    }} onBlur={event => finish(event.currentTarget.value)}/>;
}

function BookmarkEditor(props: {row: Bookmark; folders: BookmarkFolder[]; save: (values: {title: string; url: string; folderId: string | null}) => void; cancel: () => void}) {
  const [title, setTitle] = createSignal(props.row.title), [url, setUrl] = createSignal(props.row.url), [folderId, setFolderId] = createSignal(props.row.folderId ?? '');
  const valid = () => {try {return !!new URL(url().trim()).protocol;} catch {return false;}};
  return <form class="bookmark-editor" onSubmit={event => {event.preventDefault(); if (valid()) props.save({title: title().trim(), url: url().trim(), folderId: folderId() || null});}}
    onKeyDown={event => {if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); props.cancel();}}}>
    <Input aria-label="Name" placeholder="Name" value={title()} maxLength={500} onInput={event => setTitle(event.currentTarget.value)}
      ref={element => queueMicrotask(() => {element.focus(); element.select();})}/>
    <Input aria-label="Address" placeholder="https://" value={url()} aria-invalid={!valid()} onInput={event => setUrl(event.currentTarget.value)}/>
    <Select aria-label="Folder" value={folderId()} onChange={event => setFolderId(event.currentTarget.value)}>
      <option value="">Bookmarks</option>
      <For each={props.folders}>{row => <option value={row.id}>{row.name}</option>}</For>
    </Select>
    <div class="bookmark-editor-actions">
      <Button type="button" variant="ghost" size="sm" onClick={props.cancel}>Cancel</Button>
      <Button type="submit" variant="primary" size="sm" disabled={!valid()}>Save</Button>
    </div>
  </form>;
}
