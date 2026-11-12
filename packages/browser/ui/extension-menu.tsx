import {For, Show, createSignal, type JSX} from 'solid-js';
import type {ExtensionHost, NativeMenuItem} from './extensions';
import {Icon} from './design-system';

// Chromium's ExtensionContextMenuModel::MenuEntries::TOGGLE_VISIBILITY ("Pin to
// toolbar"). Hydra's favorites take that role, so the item is not shown.
const PIN_TO_TOOLBAR = 2;
export type MenuExtra = {label: string; run: () => void};

// Extension context menus drawn by the shell (patch 0029) with Hydra's own items
// first. `open` returns false when the browser can't provide the menu, so callers
// leave Chromium's native menu in place.
export function createExtensionMenu(host: ExtensionHost) {
  let menu!: HTMLDivElement;
  const [extensionId, setExtensionId] = createSignal('');
  const [items, setItems] = createSignal<NativeMenuItem[]>([]);
  const [extras, setExtras] = createSignal<MenuExtra[]>([]);
  const label = (text: string) => text.replace(/&(&)?/g, (_, literal) => literal ? '&' : '');
  function close() {menu.hidePopover(); setOpenSub(null); setOpenChild(null);}
  async function open(event: MouseEvent, id: string, hydraItems: MenuExtra[]) {
    if (!host.canReadMenus()) return false;
    event.preventDefault(); event.stopPropagation();
    const x = event.clientX, y = event.clientY;
    const native = await host.menu(id);
    setExtensionId(id); setExtras(hydraItems);
    setItems(native.filter(item => item.commandId !== PIN_TO_TOOLBAR));
    menu.style.left = `${Math.min(x, innerWidth - 250)}px`;
    menu.showPopover();
    menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.getBoundingClientRect().height - 8))}px`;
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return true;
  }
  const run = (item: NativeMenuItem) => {close(); host.runMenuCommand(extensionId(), item.commandId);};
  // Separators collapse when a hidden item leaves them doubled or at an edge.
  const visible = (list: NativeMenuItem[]) => list.filter((item, index, all) => item.type !== 'separator'
    || (index > 0 && index < all.length - 1 && all[index - 1].type !== 'separator'));
  // One submenu flyout open per level; hovering another row of that level closes it.
  const [openSub, setOpenSub] = createSignal<NativeMenuItem | null>(null);
  const [openChild, setOpenChild] = createSignal<NativeMenuItem | null>(null);
  const focusFirst = (panel: Element | null | undefined) => queueMicrotask(() => panel?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus());
  const row = (item: NativeMenuItem, depth = 0): JSX.Element => {
    const [current, setCurrent] = depth ? [openChild, setOpenChild] : [openSub, setOpenSub];
    if (item.type === 'separator') return <hr class="ds-divider"/>;
    if (item.type === 'title') return <p class="extension-menu-title">{label(item.label)}</p>;
    if (item.type !== 'submenu') return <button type="button" role={item.type === 'command' ? 'menuitem' : item.type === 'check' ? 'menuitemcheckbox' : 'menuitemradio'}
      aria-checked={item.type === 'command' ? undefined : item.checked} disabled={!item.enabled} onClick={() => run(item)}
      onPointerEnter={() => {setCurrent(null); if (!depth) setOpenChild(null);}}>
      <span class="extension-menu-check">{item.checked ? <Icon name="check" size={14}/> : null}</span>
      <span class="extension-menu-label">{label(item.label)}</span>
    </button>;
    let wrap!: HTMLDivElement;
    const open = () => current() === item;
    const show = (focus = false) => {setCurrent(item); if (!depth) setOpenChild(null); if (focus) focusFirst(wrap.querySelector('.extension-menu-panel'));};
    return <div ref={wrap} class="extension-menu-sub" onPointerEnter={() => show()}>
      <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open()} disabled={!item.enabled}
        onClick={() => open() ? setCurrent(null) : show(true)}
        onKeyDown={event => {if (['ArrowRight', 'Enter', ' '].includes(event.key)) {event.preventDefault(); event.stopPropagation(); show(true);}}}>
        <span class="extension-menu-check"/><span class="extension-menu-label">{label(item.label)}</span><Icon name="chevron" size={13}/>
      </button>
      <Show when={open()}>
        <div class="extension-menu-panel" role="menu" aria-label={label(item.label)}
          ref={panel => requestAnimationFrame(() => {
            // Open toward the side with room, and keep the panel on screen vertically.
            const box = panel.getBoundingClientRect();
            if (box.right > innerWidth - 8) panel.classList.add('flip');
            if (box.bottom > innerHeight - 8) panel.style.top = `${innerHeight - 8 - box.bottom}px`;
          })}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft' || event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); setCurrent(null); wrap.querySelector('button')?.focus();}
            if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
              event.preventDefault(); event.stopPropagation();
              const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled), :scope > .extension-menu-sub > button:not(:disabled)')];
              const index = buttons.indexOf((menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement);
              buttons[(index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
            }
          }}>
          <For each={visible(item.children)}>{child => row(child, depth + 1)}</For>
        </div>
      </Show>
    </div>;
  };
  const element = <div ref={menu} class="extension-menu" popover="auto" role="menu" aria-label="Extension actions" onToggle={() => {if (!menu.matches(':popover-open')) {setOpenSub(null); setOpenChild(null);}}}
    onKeyDown={event => {
      if (event.key === 'Escape') {event.preventDefault(); close();}
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        const buttons = [...menu.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled), :scope > .extension-menu-sub > button:not(:disabled)')];
        const index = buttons.indexOf((menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement);
        buttons[(index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }
    }}>
    <For each={extras()}>{extra => <button type="button" role="menuitem" onClick={() => {close(); extra.run();}} onPointerEnter={() => {setOpenSub(null); setOpenChild(null);}}>
      <span class="extension-menu-check"/><span class="extension-menu-label">{extra.label}</span></button>}</For>
    <Show when={extras().length && items().length}><hr class="ds-divider"/></Show>
    <For each={visible(items())}>{item => row(item)}</For>
  </div>;
  return {open, element};
}
export type ExtensionMenu = ReturnType<typeof createExtensionMenu>;
