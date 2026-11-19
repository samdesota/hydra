import {For, Show, createEffect, on} from 'solid-js';
import {ExtensionSlot} from './favorites-grid';
import type {ExtensionHost} from './extensions';
import type {ExtensionMenu} from './extension-menu';
import type {ItemDrag} from './item-drag';
import {Icon, IconButton} from './design-system';

// The sidebar's overflow menu: extensions that are not favorites (each hosts its
// real Chromium button, so clicking runs the extension), plus browser pages and
// Settings. Extensions drag from here into Favorites.
export function SidebarMenu(props: {
  drag: ItemDrag; extensions: ExtensionHost; favoriteIds: Set<string>;
  favorite: (id: string) => void; open: (url: string) => void; settings: () => void; bookmarks: () => void;
  extensionMenu: ExtensionMenu;
}) {
  let menu!: HTMLDivElement, trigger!: HTMLButtonElement;
  const rest = () => props.extensions.actions().filter(row => !props.favoriteIds.has(row.id));
  const close = (action?: () => void) => {menu.hidePopover(); action?.();};
  // A drag that starts here moves to the sidebar; get the menu out of its way.
  createEffect(on(props.drag.active, active => {if (active && menu.matches(':popover-open')) menu.hidePopover();}, {defer: true}));
  return <>
    <IconButton ref={trigger} class="sidebar-menu-trigger" variant="ghost" size="sm" icon="menu" label="Extensions & More" aria-haspopup="menu" popovertarget="hydra-sidebar-menu"/>
    <div ref={menu} id="hydra-sidebar-menu" class="sidebar-overflow-menu" popover="auto" role="menu" aria-label="Extensions & More"
      onKeyDown={event => {
        if (event.key === 'Escape') {event.preventDefault(); close(); trigger.focus();}
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault();
          const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
          const index = items.indexOf((menu.getRootNode() as ShadowRoot).activeElement as HTMLElement);
          items[(index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus();
        }
      }}>
      <p class="sidebar-menu-heading">Extensions</p>
      <Show when={rest().length} fallback={<p class="sidebar-menu-note">{!props.extensions.ready() ? 'Loading extensions…' : props.extensions.actions().length ? 'All extensions are in Favorites.' : 'No extensions installed.'}</p>}>
        <For each={rest()}>{action => <div class="sidebar-menu-extension" data-drag-id={action.id} data-drag-surface="extensions"
          onPointerDown={event => props.drag.start(event, action.id)}
          on:contextmenu={{capture: true, handleEvent: (event: MouseEvent) => void props.extensionMenu.open(event, action.id, [{label: 'Add to favorites', run: () => props.favorite(action.id)}])}}>
          <ExtensionSlot host={props.extensions} id={action.id}/>
          <span class="sidebar-menu-extension-name">{action.name}</span>
          <IconButton class="sidebar-menu-pin" variant="ghost" size="sm" icon="pin" label={`Add ${action.name} to favorites`} onClick={() => props.favorite(action.id)}/>
        </div>}</For>
        <p class="sidebar-menu-note">Drag an extension to Favorites to keep it in view.</p>
      </Show>
      <hr class="ds-divider"/>
      <button type="button" role="menuitem" onClick={() => close(() => props.open('chrome://extensions/'))}><Icon name="puzzle" size={15}/>Manage extensions</button>
      <button type="button" role="menuitem" aria-haspopup="dialog" onClick={() => close(props.bookmarks)}><Icon name="star" size={15}/>Bookmarks</button>
      <button type="button" role="menuitem" onClick={() => close(() => props.open('chrome://history/'))}><Icon name="history" size={15}/>History</button>
      <button type="button" role="menuitem" onClick={() => close(() => props.open('chrome://downloads/'))}><Icon name="download" size={15}/>Downloads</button>
      <button type="button" role="menuitem" class="settings-trigger" aria-haspopup="dialog" onClick={() => close(props.settings)}><Icon name="settings" size={15}/>Settings</button>
    </div>
  </>;
}
