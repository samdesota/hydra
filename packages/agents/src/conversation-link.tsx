import {createContext, createSignal, Show, useContext, type JSX} from 'solid-js';
import {BrowserPlacementContext, browserLink} from '../../whiteboard/src/browser-placement';

export const ConversationLinkContext = createContext<(url: string) => void>();

export function ConversationLink(props: {href?: string; children: JSX.Element}) {
  const openTab = useContext(ConversationLinkContext);
  const placement = useContext(BrowserPlacementContext);
  const [open, setOpen] = createSignal(false);
  let menu!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  const close = () => menu.hidePopover();
  function show() {
    if (menu.matches(':popover-open')) {close(); return;}
    menu.showPopover();
    const anchor = trigger.getBoundingClientRect(), bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, anchor.bottom + bounds.height + 8 <= window.innerHeight ? anchor.bottom + 4 : anchor.top - bounds.height - 4)}px`;
    menu.querySelector('button')?.focus();
  }
  return <span class="conversation-link">
    <a href={props.href} target="_blank" rel="noopener noreferrer" onClick={event => {
      if (props.href && openTab) {event.preventDefault(); openTab(props.href);}
    }}>{props.children}</a>
    <Show when={placement && props.href && browserLink(props.href)}>
      <button ref={trigger} type="button" class="conversation-link-options" aria-label="Link options" aria-haspopup="menu" aria-expanded={open()} onClick={show}>⌄</button>
      <div ref={menu} popover="auto" class="conversation-link-menu" role="menu" aria-label="Link options"
        onToggle={event => setOpen(event.newState === 'open')}
        onKeyDown={event => {
          if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); close(); trigger.focus();}
          if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
          event.preventDefault();
          const items = [...menu.querySelectorAll('button')];
          const index = items.findIndex(item => item.matches(':focus'));
          items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
        }}>
        <button type="button" role="menuitem" onClick={() => {close(); if (props.href) openTab?.(props.href);}}>Open in new tab</button>
        <button type="button" role="menuitem" class="conversation-link-place" onPointerDown={event => {
          if (event.button !== 0 || !props.href) return;
          event.preventDefault(); event.stopPropagation(); close(); placement?.drag(event, props.href);
        }}>
          Place on whiteboard
        </button>
      </div>
    </Show>
  </span>;
}
