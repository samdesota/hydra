import {For, Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX} from 'solid-js';
import {favoriteExtensionId, type Favorite} from './favorite-model';
import type {ExtensionHost} from './extensions';
import type {ExtensionMenu} from './extension-menu';
import type {ItemDrag} from './item-drag';
import type {SavedTab} from './model';
import {Icon} from './design-system';

/** Hosts a Chromium extension button; the element returns to the bar on cleanup. */
const TILE_MIN = 32, GRID_GAP = 6;

export function ExtensionSlot(props: {host: ExtensionHost; id: string; class?: string; copy?: boolean}) {
  let slot!: HTMLSpanElement;
  const action = () => props.host.actions().find(row => row.id === props.id);
  // A `copy` slot (swipe previews) shows a static icon and leaves the live button where it is.
  createEffect(() => {
    const current = action();
    if (props.copy) {slot.replaceChildren(...(current?.hasIcon ? [props.host.icon(current.element)] : [])); return;}
    const undo = props.host.host(slot, props.id); onCleanup(undo);
  });
  // Chromium sends no icon for extensions that aren't pinned to its toolbar; show
  // a lettered badge over the (still clickable) button instead of a blank square.
  return <span class={`extension-slot ${props.class || ''}`}>
    <span ref={slot} class="extension-slot-host"/>
    <Show when={action() && !action()!.hasIcon}><span class="extension-fallback" aria-hidden="true">{action()!.name.slice(0, 1).toUpperCase()}</span></Show>
    {/* Holds a favorite's place while the browser is still loading extensions. */}
    <Show when={!action() && !props.host.ready()}><span class="extension-loading" aria-hidden="true"/></Show>
  </span>;
}

// The current workspace's favorites: tabs and pinned extensions as icon tiles.
// Tiles join the shared item drag, so they reorder, leave for the sidebar list, and
// accept tabs and extensions dropped from the list or the sidebar menu.
export function FavoritesGrid(props: {
  drag: ItemDrag; favorites: Favorite[]; tabs: SavedTab[]; selectedId: string; extensions: ExtensionHost;
  /** Saved favorites are empty (ignoring drag previews); shows the title-bar drop target. */
  empty: boolean;
  renderIcon: (tab: SavedTab) => JSX.Element; title: (tab: SavedTab) => string; matches: (tab: SavedTab) => boolean; filtering: boolean;
  select: (id: string) => void; unfavorite: (id: string) => void; close: (id: string) => void;
  /** A read-only copy (swipe preview): extension tiles show static icons. */
  preview?: boolean;
  extensionMenu: ExtensionMenu;
}) {
  let menu!: HTMLDivElement, grid: HTMLDivElement | undefined, contextId = '';
  // Hold the grid's height for the whole drag: previews that add or remove tiles
  // must not shift the tab list under the pointer.
  const [frozen, setFrozen] = createSignal(0);
  // Columns follow the favorite count (3 to 6) so a row fills the sidebar; when
  // tiles would get thinner than TILE_MIN, columns drop (never below 3) and rows wrap.
  const [width, setWidth] = createSignal(0);
  const columns = () => {
    const fit = width() ? Math.floor((width() + GRID_GAP) / (TILE_MIN + GRID_GAP)) : 6;
    return Math.max(3, Math.min(6, shown().length, fit));
  };
  const resize = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
  onCleanup(() => resize.disconnect());
  createEffect(on(() => props.drag.active(), active => setFrozen(active && grid?.isConnected ? grid.getBoundingClientRect().height : 0), {defer: true}));
  const tabs = createMemo(() => new Map(props.tabs.map(tab => [tab.id, tab])));
  const extensionName = (id: string) => props.extensions.actions().find(row => row.id === id)?.name;
  // Hide tab favorites whose tab is gone and extensions that are not installed
  // (known only once the browser has sent every extension).
  const shown = () => props.favorites.filter(row => row.kind === 'tab' ? tabs().has(row.id) : !props.extensions.ready() || !!extensionName(favoriteExtensionId(row)));
  function context(event: MouseEvent, id: string) {
    event.stopPropagation();
    if (!tabs().has(id)) return; // extension buttons show Chromium's own menu
    event.preventDefault(); contextId = id;
    menu.style.left = `${Math.min(event.clientX, innerWidth - 210)}px`;
    menu.showPopover();
    menu.style.top = `${Math.max(0, Math.min(event.clientY, innerHeight - menu.getBoundingClientRect().height - 8))}px`;
    menu.querySelector<HTMLButtonElement>('button')?.focus();
  }
  return <>
    {/* With no favorites, dragging toward the top reveals a full-width target above the list. */}
    {/* The preview tile replaces the slot at the same height, so nothing moves under the pointer. */}
    <Show when={props.drag.active() && props.drag.revealFavorites() && props.empty && !shown().length}>
      <div class="favorites-drop" data-favorites-zone><Icon name="pin" size={14}/>Drop to add to favorites</div>
    </Show>
    <Show when={shown().length || frozen()}>
      <div ref={element => {grid = element; resize.observe(element);}} class="favorites-grid" data-favorites-zone data-tooltip-delay="800" role="list" aria-label="Favorites" style={{'min-height': frozen() ? `${frozen()}px` : undefined, 'grid-template-columns': `repeat(${columns()}, minmax(0, 1fr))`}}>
        <For each={shown().map(row => row.id)}>{id => {
          const tab = () => tabs().get(id);
          return <div class="favorite-tile" role="listitem" data-drag-id={id} data-drag-surface="favorites"
            classList={{selected: props.selectedId === id, dimmed: props.filtering && !(tab() ? props.matches(tab()!) : false), 'item-drag-source': props.drag.moving().includes(id)}}
            onPointerDown={event => props.drag.start(event, id)} onContextMenu={event => context(event, id)}
            onClick={event => {if (!tab() && !props.preview && !props.drag.suppress()) props.extensions.click(favoriteExtensionId({id}), event);}}
            // Extension buttons would show Chromium's native menu; show the shell's menu first.
            on:contextmenu={{capture: true, handleEvent: (event: MouseEvent) => {if (!tab()) void props.extensionMenu.open(event, favoriteExtensionId({id}),
              [{label: 'Remove from favorites', run: () => props.unfavorite(id)}]);}}}>
            <Show when={tab()} fallback={<ExtensionSlot host={props.extensions} id={favoriteExtensionId({id})} copy={props.preview}/>}>
              <button type="button" class="favorite-select" aria-label={props.title(tab()!)} data-tooltip={props.title(tab()!)}
                aria-current={props.selectedId === id ? 'page' : undefined} onClick={() => {if (!props.drag.suppress()) props.select(id);}}>
                {props.renderIcon(tab()!)}
              </button>
            </Show>
          </div>;
        }}</For>
      </div>
    </Show>
    <div ref={menu} class="workspace-menu favorite-menu" popover="auto" role="menu" aria-label="Favorite actions"
      onKeyDown={event => {if (event.key === 'Escape') menu.hidePopover();}}>
      <button type="button" role="menuitem" class="favorite-remove" onClick={() => {menu.hidePopover(); props.unfavorite(contextId);}}>
        <Icon name="close" size={15}/>Remove from favorites</button>
      <button type="button" role="menuitem" onClick={() => {menu.hidePopover(); props.close(contextId);}}>
        <Icon name="trash" size={15}/>Close tab</button>
    </div>
  </>;
}
