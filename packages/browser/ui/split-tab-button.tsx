import {For, createSignal} from 'solid-js';

function SplitIcon(props: {direction: 'left' | 'right'}) {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor"/>
    <path d={props.direction === 'left' ? 'M3 4h4v8H3z' : 'M9 4h4v8H9z'} fill="currentColor"/>
    <path d="M8 3v10" stroke="currentColor"/>
  </svg>;
}

export function SplitTabButton(props: {title: string; disabled: boolean; split: (direction: 'left' | 'right') => void}) {
  let menu!: HTMLDivElement, trigger!: HTMLButtonElement;
  const [open, setOpen] = createSignal(false);
  function close() {menu.hidePopover(); trigger.focus();}
  function show() {
    if (open()) {close(); return;}
    const box = trigger.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - 168))}px`;
    menu.style.top = `${box.bottom + 4}px`;
    menu.showPopover(); menu.querySelector('button')?.focus();
  }
  return <>
    <span class="subtab-split-overlay" data-open={open() || undefined} data-disabled={props.disabled || undefined}>
    <button ref={trigger} type="button" class="subtab-split subtab-split-caret" disabled={props.disabled} aria-label={`Split options for ${props.title}`} aria-haspopup="menu" aria-expanded={open()} title="Split options" onClick={show} onKeyDown={event => {
      if (event.key === 'ArrowDown') {event.preventDefault(); show();}
    }}><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="m2 4 3 3 3-3" fill="none" stroke="currentColor"/></svg></button>
    <button type="button" class="subtab-split" disabled={props.disabled} aria-label={`Split ${props.title}`} title="Split left" onClick={() => props.split('left')}><SplitIcon direction="left"/></button>
    </span>
    <div ref={menu} class="workspace-menu split-tab-menu" popover="auto" role="menu" aria-label="Split direction" onToggle={() => setOpen(menu.matches(':popover-open'))} onPointerDown={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()} onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') {close(); return;}
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...menu.querySelectorAll('button')];
      const index = buttons.indexOf((menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement);
      buttons[event.key === 'Home' ? 0 : event.key === 'End' ? 1 : (index + 1) % 2]?.focus();
    }}>
      <For each={['left', 'right'] as const}>{direction => <button type="button" role="menuitem" onClick={() => {close(); props.split(direction);}}><SplitIcon direction={direction}/>Split {direction}</button>}</For>
    </div>
  </>;
}
