import {For, Show, createSignal, createUniqueId, onCleanup, onMount} from 'solid-js';
import {Icon} from './design-system';
import {TabIcon} from './tab-icon';
import {boardUrl} from '../../whiteboard/src/model';
import type {BoardChoice} from '../../integrations/src/ui';

/** Open whiteboards (with a tab in the workspace) first, each group keeping its order. */
export const orderBoards = (boards: BoardChoice[]) => [...boards.filter(board => board.open), ...boards.filter(board => !board.open)];

// The shell's "Add to whiteboard" menu. Integrations render it through the
// integration host, anchored to their own trigger; '' picks a new whiteboard.
export function WhiteboardPicker(props: {label: string; anchor: HTMLElement; boards: BoardChoice[]; onPick: (boardId: string) => void; onClose: () => void}) {
  const id = createUniqueId();
  const rows = () => [...orderBoards(props.boards).map(board => ({...board, value: board.id})), {id: '', title: 'New whiteboard', open: false, value: ''}];
  const [active, setActive] = createSignal(0);
  let panel!: HTMLDivElement;
  function place() {
    const r = props.anchor.getBoundingClientRect(), width = Math.min(280, innerWidth - 24);
    const above = r.top > innerHeight - r.bottom, room = Math.max(140, (above ? r.top : innerHeight - r.bottom) - 20);
    Object.assign(panel.style, {width: `${width}px`, left: `${Math.max(12, Math.min(r.right - width, innerWidth - width - 12))}px`,
      top: above ? 'auto' : `${r.bottom + 6}px`, bottom: above ? `${innerHeight - r.top + 6}px` : 'auto', maxHeight: `${Math.min(380, room)}px`});
  }
  const focus = (index: number) => {setActive(index); panel.querySelector<HTMLElement>(`#${id}-${index}`)?.focus();};
  // The anchor is the invoker, so clicking it again closes rather than reopens the menu.
  onMount(() => {place(); panel.showPopover({source: props.anchor} as ShowPopoverOptions); focus(0);});
  const reposition = () => place();
  addEventListener('resize', reposition); addEventListener('scroll', reposition, true);
  onCleanup(() => {removeEventListener('resize', reposition); removeEventListener('scroll', reposition, true);});
  const pick = (value: string) => {props.onPick(value); props.onClose();};
  return <div ref={panel} popover="auto" class="ds-menu-select-panel whiteboard-picker" role="menu" aria-label={props.label}
    onToggle={event => {if (event.newState === 'closed') props.onClose();}}
    onKeyDown={event => {
      const count = rows().length;
      if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); panel.hidePopover(); props.anchor.focus();}
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {event.preventDefault(); focus((active() + (event.key === 'ArrowDown' ? 1 : count - 1)) % count);}
      else if (event.key === 'Home' || event.key === 'End') {event.preventDefault(); focus(event.key === 'Home' ? 0 : count - 1);}
    }}>
    <div class="ds-menu-select-group whiteboard-picker-heading" role="presentation">{props.label}</div>
    <div class="ds-menu-select-options">
      <For each={rows()}>{(row, index) => <>
        <Show when={row.value && (index() === 0 || rows()[index() - 1].open !== row.open)}>
          <div class="ds-menu-select-group" role="presentation">{row.open ? 'Open in this workspace' : 'Other whiteboards'}</div>
        </Show>
        <Show when={!row.value}><div class="whiteboard-picker-divider" role="separator"/></Show>
        <button type="button" role="menuitem" id={`${id}-${index()}`} class="ds-menu-select-option" classList={{'is-active': active() === index()}} data-board-id={row.value || undefined}
          onMouseMove={() => setActive(index())} onFocus={() => setActive(index())} onClick={() => pick(row.value)}>
          <span class="whiteboard-picker-icon" aria-hidden="true">{row.value ? <TabIcon url={boardUrl(row.value)} size={14}/> : <Icon name="plus" size={14}/>}</span>
          <div><span>{row.title || 'Untitled whiteboard'}</span></div>
          <Show when={row.open}><span class="whiteboard-picker-open" title="Open in a tab" aria-label="Open in a tab"/></Show>
        </button>
      </>}</For>
    </div>
  </div>;
}
