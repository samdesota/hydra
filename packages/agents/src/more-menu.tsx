import {For, Show, createSignal, createUniqueId, onCleanup, type JSX} from 'solid-js';
import {Icon, type IconName} from '../../browser/ui/design-system/icons';

export type MoreMenuItem = {label: string; icon?: IconName; detail?: string; onSelect: () => void};
// A quiet vertical-ellipsis menu for settings that do not need to stay visible.
export function MoreMenu(props: {label: string; items: MoreMenuItem[]}) {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false), [position, setPosition] = createSignal<JSX.CSSProperties>({});
  let trigger!: HTMLButtonElement, panel!: HTMLDivElement;
  const items = () => [...panel.querySelectorAll<HTMLButtonElement>('[role=menuitem]')];
  function place() {
    const r = trigger.getBoundingClientRect(), width = Math.min(240, window.innerWidth - 24);
    const above = r.top > window.innerHeight - r.bottom;
    setPosition({width: `${width}px`, left: `${Math.max(12, Math.min(r.left, window.innerWidth - width - 12))}px`,
      top: above ? 'auto' : `${r.bottom + 6}px`, bottom: above ? `${window.innerHeight - r.top + 6}px` : 'auto'});
  }
  function show() {place(); panel.showPopover(); setOpen(true); items()[0]?.focus();}
  function close(focus = true) {panel.hidePopover(); setOpen(false); if (focus) trigger.focus();}
  function keys(event: KeyboardEvent) {
    const list = items(), index = list.indexOf(event.target as HTMLButtonElement);
    if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); close();}
    else if (event.key === 'Tab') close(false);
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      list[next]?.focus();
    }
  }
  const reposition = () => {if (open()) place();};
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', reposition, true);
  onCleanup(() => {window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true);});
  return <span class="more-menu">
    <button ref={trigger} type="button" class="more-trigger" aria-label={props.label} title={props.label} aria-haspopup="menu" aria-expanded={open()} aria-controls={`${id}-menu`}
      onClick={() => open() ? close() : show()} onKeyDown={event => {if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {event.preventDefault(); show();}}}>
      <svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="10" cy="4.5" r="1.5"/><circle cx="10" cy="10" r="1.5"/><circle cx="10" cy="15.5" r="1.5"/></svg>
    </button>
    <div ref={panel} id={`${id}-menu`} popover="auto" role="menu" aria-label={props.label} class="more-menu-panel" style={position()} onKeyDown={keys}
      onToggle={event => setOpen(event.newState === 'open')}>
      <For each={props.items}>{item => <button type="button" role="menuitem" onClick={() => {close(false); item.onSelect();}}>
        <Show when={item.icon}><Icon name={item.icon!} size={15}/></Show><span>{item.label}</span><Show when={item.detail}><small>{item.detail}</small></Show>
      </button>}</For>
    </div>
  </span>;
}
