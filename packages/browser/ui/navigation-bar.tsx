import {AddressBar} from './address-bar';
import type {AddressSearch} from './address-results';
import {Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX} from 'solid-js';
import {Portal} from 'solid-js/web';
import {BrowserControls} from './browser-controls';
import type {NativeTab} from './controller';
import {type NavigationApi} from './navigation';
import {pageToolbarStyle} from './page-toolbar-style';
import {IconButton} from './design-system';
import {isBookmarkable, type Bookmark} from './bookmark-model';
import {BookmarkPopover, type BookmarkControls} from './bookmark-popover';

export function NavigationBar(props: {
  focus?: () => void;
  tab?: NativeTab; search: AddressSearch; api: NavigationApi; report: (error: unknown) => void;
  run: (action: () => Promise<void>) => void;
  /** Shown when an agent controls this tab. */
  control?: JSX.Element;
  /** The star: bookmarks the page and opens its editor. */
  bookmark?: BookmarkControls;
  /** Opens the star's editor when this names the bar's tab (Cmd+D); `n` distinguishes repeats. */
  bookmarkRequest?: {tabId: string; n: number};
}) {
  const [history, setHistory] = createSignal({canGoBack: false, canGoForward: false});
  let previousId: string | undefined;
  let request = 0;
  createEffect(() => {
    const tab = props.tab;
    if (tab?.nativeId !== previousId) {
      previousId = tab?.nativeId;
      setHistory({canGoBack: false, canGoForward: false});
    }
    const version = ++request;
    if (tab) void props.api.history(tab.nativeId).then(state => {
      if (version === request) setHistory(state);
    }).catch(error => { if (version === request) props.report(error); });
  });
  onCleanup(() => { ++request; });
  function navigate(action: 'back' | 'forward' | 'reload') {
    const tab = props.tab;
    if (tab) props.run(() => props.api[action](tab.nativeId));
  }
  const [star, setStar] = createSignal<HTMLButtonElement>();
  const bookmarked = () => !!props.tab && !!props.bookmark?.find(props.tab.url);
  // The editor keeps the row it opened with, so saving does not remount it.
  const [editing, setEditing] = createSignal<{row: Bookmark; created: boolean}>();
  function editBookmark() {
    const tab = props.tab, bookmark = props.bookmark;
    if (!tab || !bookmark || !isBookmarkable(tab.url) || editing()) return;
    props.run(async () => {
      const created = !bookmark.find(tab.url);
      if (created) await bookmark.add(tab.url, tab.title);
      const row = bookmark.find(tab.url);
      if (row) setEditing({row, created});
    });
  }
  createEffect(on(() => props.bookmarkRequest, request => {if (request && request.tabId === props.tab?.id) editBookmark();}, {defer: true}));
  // The tab object is replaced on every update; close the editor only when the page itself changes.
  const page = createMemo(() => props.tab?.nativeId);
  createEffect(on(page, () => setEditing(undefined), {defer: true}));
  return <nav onPointerDown={props.focus} class="navigation-bar" classList={{'agent-controlled': !!props.control}} aria-label="Browser navigation" style={pageToolbarStyle(props.tab?.backgroundColor)}>
    <BrowserControls history={history()} disabled={!props.tab} navigate={navigate}/>
    <AddressBar display="url" identity={props.tab?.nativeId} url={props.tab?.url || ''} title={props.tab?.title} label="Address"
      disabled={!props.tab} search={props.search} navigate={url => props.tab ? props.api.navigate(props.tab.nativeId, url) : Promise.resolve()}/>
    <Show when={props.bookmark && props.tab && isBookmarkable(props.tab.url)}>
      <IconButton ref={setStar} class="bookmark-toggle" variant="ghost" size="sm" icon="star" label={bookmarked() ? 'Edit bookmark' : 'Bookmark this page'}
        aria-pressed={bookmarked()} aria-haspopup="dialog" aria-expanded={!!editing()} onClick={editBookmark}/>
    </Show>
    {/* Outside the toolbar, so the page-colored toolbar's text tokens don't reach the editor. */}
    <Show when={star() && props.bookmark ? editing() : undefined} keyed>{({row, created}) => <Portal mount={star()!.closest('#hydra-shell') ?? undefined}>
      <BookmarkPopover anchor={star()!} row={row} folders={props.bookmark!.folders()} created={created} close={() => setEditing(undefined)}
        save={edit => props.bookmark!.save(row, edit).catch(props.report)} remove={() => props.bookmark!.remove(row.url).catch(props.report)}/>
    </Portal>}</Show>
    {props.control}
  </nav>;
}
