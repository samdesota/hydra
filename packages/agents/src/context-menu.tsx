import {onCleanup, onMount, type JSX} from 'solid-js';

// Shared popover placement, focus, dismissal and keyboard navigation. Consumers
// compose ordinary menu items and optional spelling actions as children.
export function ContextMenu(props: {x: number; y: number; label: string; close(): void; children: JSX.Element;
  class?: string; classList?: Record<string, boolean>; dialog?: boolean; ref?: (element: HTMLDivElement) => void}) {
  let menu!: HTMLDivElement;
  onMount(() => {
    props.ref?.(menu);
    menu.showPopover();
    const position = () => {
      const rect = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(props.x, window.innerWidth - rect.width - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(props.y, window.innerHeight - rect.height - 8))}px`;
    };
    position();
    const observer = new ResizeObserver(position); observer.observe(menu);
    onCleanup(() => observer.disconnect());
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  });
  return <div ref={menu} popover="auto" style={{position: 'fixed', margin: '0', right: 'auto', bottom: 'auto'}} class={props.class} classList={props.classList} role={props.dialog ? 'dialog' : 'menu'} aria-label={props.label}
    on:toggle={event => {if (event.newState === 'closed' && menu.isConnected) props.close();}}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape') {event.preventDefault(); props.close();}
      if (!props.dialog && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        if (!items.length) return;
        const index = items.findIndex(item => item.matches(':focus'));
        items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      }
    }}>{props.children}</div>;
}
