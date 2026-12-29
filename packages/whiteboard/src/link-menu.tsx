import {createContext, createSignal, onCleanup, onMount, Show, type JSX} from 'solid-js';
import {browserLink} from './browser-placement';

export type LinkPoint = {x: number; y: number};
export const WhiteboardLinkContext = createContext<{
  open(url: string, point: LinkPoint, source?: HTMLElement, inline?: (url: string) => void): void;
}>();

// One top-layer menu serves DOM links and links forwarded by embedded surfaces.
export function WhiteboardLinks(props: {children: JSX.Element; place?: (url: string, point: LinkPoint) => void; openTab?: (url: string) => void}) {
  let scope!: HTMLDivElement, menu!: HTMLDivElement;
  let source: HTMLElement | undefined;
  const [link, setLink] = createSignal<{url: string; point: LinkPoint; inline?: (url: string) => void}>({url: '', point: {x: 0, y: 0}});
  function open(value: string, point: LinkPoint, anchor?: HTMLElement, inline?: (url: string) => void) {
    const url = browserLink(value);
    if (!url) return;
    source = anchor;
    menu.dataset.sourceCard = anchor?.closest<HTMLElement>('.wb-card')?.dataset.cardId || '';
    setLink({url, point, inline});
    menu.showPopover();
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(point.x, window.innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(point.y + 4, window.innerHeight - bounds.height - 8))}px`;
    menu.querySelector('button')?.focus({preventScroll: true});
  }
  const click = (event: MouseEvent) => {
    if (event.type === 'auxclick' && event.button !== 1) return;
    const anchor = event.composedPath().find(item => item instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined;
    if (!anchor || !browserLink(anchor.href) || !scope.contains(anchor)) return;
    event.preventDefault(); event.stopPropagation();
    const rect = anchor.getBoundingClientRect();
    open(anchor.href, event.detail ? {x: event.clientX, y: event.clientY} : {x: rect.left, y: rect.bottom}, anchor);
  };
  onMount(() => {scope.addEventListener('click', click, true); scope.addEventListener('auxclick', click, true);});
  onCleanup(() => {scope.removeEventListener('click', click, true); scope.removeEventListener('auxclick', click, true);});
  return <WhiteboardLinkContext.Provider value={{open}}><div ref={scope} class="wb-link-scope">
    {props.children}
    <div ref={menu} popover="auto" class="wb-link-menu" role="menu" aria-label="Link options" on:keydown={event => {
      if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); menu.hidePopover(); queueMicrotask(() => source?.focus({preventScroll: true}));}
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); const items = [...menu.querySelectorAll('button')].filter(button => !button.disabled);
        const index = items.findIndex(item => item.matches(':focus'));
        items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      }
    }}>
      <Show when={link().inline}><button type="button" role="menuitem" onClick={() => {menu.hidePopover(); link().inline?.(link().url);}}>Open inline</button></Show>
      <button type="button" role="menuitem" onClick={() => {menu.hidePopover(); if (props.openTab) props.openTab(link().url); else window.open(link().url, '_blank', 'noopener,noreferrer');}}>Open in new tab</button>
      <button type="button" role="menuitem" disabled={!props.place} onClick={event => {menu.hidePopover(); props.place?.(link().url, event.detail ? {x: event.clientX, y: event.clientY} : link().point);}}>Place on whiteboard</button>
    </div>
  </div></WhiteboardLinkContext.Provider>;
}
