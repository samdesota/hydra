import {For, Show, createSignal, onCleanup, onMount} from 'solid-js';
import {Button, Input, Select} from './design-system';
import type {Bookmark, BookmarkFolder} from './bookmark-model';

export type BookmarkEdit = {title: string; url: string; folderId: string | null; newFolder?: string};
/** What the address bar's star needs from the bookmark store. */
export type BookmarkControls = {
  find: (url: string) => Bookmark | undefined;
  folders: () => BookmarkFolder[];
  add: (url: string, title: string) => Promise<unknown>;
  save: (row: Bookmark, edit: BookmarkEdit) => Promise<unknown>;
  remove: (url: string) => Promise<unknown>;
};
const NEW_FOLDER = '__new__';

/**
 * The star's dropdown: the page is already bookmarked when it opens; here its
 * name, address and folder can be changed, or the bookmark removed. Done,
 * Enter or clicking away keeps the edits; Escape discards them.
 */
export function BookmarkPopover(props: {anchor: HTMLElement; row: Bookmark; folders: BookmarkFolder[]; created: boolean;
  save: (edit: BookmarkEdit) => Promise<unknown>; remove: () => Promise<unknown>; close: () => void}) {
  let popover!: HTMLDivElement, nameInput!: HTMLInputElement, discard = false, finished = false;
  const [title, setTitle] = createSignal(props.row.title), [url, setUrl] = createSignal(props.row.url);
  const [folder, setFolder] = createSignal(props.row.folderId ?? ''), [newFolder, setNewFolder] = createSignal('');
  const valid = () => {try {return !!new URL(url().trim()).protocol && (folder() !== NEW_FOLDER || !!newFolder().trim());} catch {return false;}};
  const edit = (): BookmarkEdit => ({title: title().trim(), url: url().trim(), folderId: folder() && folder() !== NEW_FOLDER ? folder() : null,
    ...(folder() === NEW_FOLDER ? {newFolder: newFolder().trim()} : {})});
  const changed = () => {const e = edit(); return e.title !== props.row.title || e.url !== props.row.url || e.folderId !== (props.row.folderId ?? null) || !!e.newFolder;};
  function finish(action?: () => Promise<unknown>) {
    if (finished) return;
    finished = true;
    if (popover.matches(':popover-open')) popover.hidePopover();
    void (action ? action() : !discard && valid() && changed() ? props.save(edit()) : Promise.resolve()).finally(props.close);
  }
  function place() {
    const r = props.anchor.getBoundingClientRect(), width = 320;
    popover.style.left = `${Math.max(8, Math.min(r.right - width, innerWidth - width - 8))}px`;
    popover.style.top = `${r.bottom + 6}px`;
  }
  onMount(() => {
    popover.showPopover(); place();
    nameInput.focus(); nameInput.select();
    addEventListener('resize', place);
  });
  onCleanup(() => removeEventListener('resize', place));
  return <div ref={popover} popover="auto" class="bookmark-popover" role="dialog" aria-label={props.created ? 'Bookmark added' : 'Edit bookmark'}
    on:toggle={(event: ToggleEvent) => {if (event.newState === 'closed') finish();}}
    onKeyDown={event => {if (event.key === 'Escape') {discard = true;}}}>
    <form onSubmit={event => {event.preventDefault(); if (valid()) finish();}}>
      <h3>{props.created ? 'Bookmark added' : 'Edit bookmark'}</h3>
      <label><span>Name</span><Input ref={nameInput} value={title()} maxLength={500} onInput={event => setTitle(event.currentTarget.value)}/></label>
      <label><span>Address</span><Input value={url()} aria-invalid={!valid()} onInput={event => setUrl(event.currentTarget.value)}/></label>
      <label><span>Folder</span><Select value={folder()} onChange={event => setFolder(event.currentTarget.value)}>
        <option value="">Bookmarks</option>
        <For each={props.folders}>{row => <option value={row.id}>{row.name}</option>}</For>
        <option value={NEW_FOLDER}>New folder…</option>
      </Select></label>
      <Show when={folder() === NEW_FOLDER}>
        <label><span>Folder name</span><Input value={newFolder()} maxLength={100} placeholder="New folder" ref={element => queueMicrotask(() => element.focus())}
          onInput={event => setNewFolder(event.currentTarget.value)}/></label>
      </Show>
      <div class="bookmark-popover-actions">
        <Button type="button" variant="ghost" size="sm" onClick={() => finish(props.remove)}>Remove</Button>
        <Button type="submit" variant="primary" size="sm" disabled={!valid()}>Done</Button>
      </div>
    </form>
  </div>;
}
