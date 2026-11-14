import {For, Show, batch, createEffect, createSignal, on, onCleanup} from 'solid-js';
import {Icon, IconButton} from './design-system';
import type {Workspace} from './model';
import type {SwipeState} from './workspace-swipe';

// Pill names are shortened in code, not with CSS text-overflow: an ellipsis would be
// redrawn at every width while the name animates open.
const NAME_MAX = 120;
let measure: CanvasRenderingContext2D | null = null;
function fitName(name: string, font: string) {
  measure ||= document.createElement('canvas').getContext('2d');
  if (!measure) return name;
  measure.font = font;
  if (measure.measureText(name).width <= NAME_MAX) return name;
  let low = 0, high = name.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure.measureText(name.slice(0, mid).trimEnd() + '…').width <= NAME_MAX) low = mid; else high = mid - 1;
  }
  return name.slice(0, low).trimEnd() + '…';
}

// Pixels the pointer travels before a press on a pill becomes a drag instead of a click.
const DRAG_THRESHOLD = 4;
// Distance from either end of the bar where a drag scrolls a long list.
const EDGE = 24;
type PillDrag = {
  id: string; pointerId: number; from: number; slot: number;
  ids: string[]; lefts: number[]; widths: number[]; gap: number;
  startX: number; startScroll: number; x: number;
};

// Workspaces as pills along the bottom of the sidebar. The current workspace shows
// its name; the others show their emoji or initial. Pills accept item drops
// (`data-workspace-id`) and open edit/remove actions from the context menu.
// Dragging a pill reorders the bar: the pill follows the pointer while the others
// slide aside to open its slot, then it settles there and the new order is saved.
export function WorkspaceBar(props: {
  workspaces: Workspace[]; currentId: string;
  /** While a swipe is in progress, pills open and close with its progress instead of CSS transitions. */
  swipe?: SwipeState;
  select: (id: string) => void; create: () => void; edit: (workspace: Workspace) => void; remove: (workspace: Workspace) => void;
  /** Saves `id` before `beforeId` (null: at the end). A rejection slides the pill back. */
  reorder: (id: string, beforeId: string | null) => Promise<unknown>;
}) {
  let menu!: HTMLDivElement, pills!: HTMLDivElement, shield!: HTMLDivElement, focusAfter: HTMLElement | null = null;
  // Reorder state. `offsets` holds each pill's horizontal shift; it stays applied after a
  // drop until the saved order arrives, then clears in the same frame the pills move.
  const [offsets, setOffsets] = createSignal<Record<string, number>>({});
  const [dragging, setDragging] = createSignal<string>();
  const [settling, setSettling] = createSignal<{id: string; order: string}>();
  const [instant, setInstant] = createSignal(false);
  let pending: {id: string; pointerId: number; x: number; y: number} | undefined;
  let drag: PillDrag | undefined, scrollFrame = 0, settleTimer = 0, suppressClick = false;
  const order = () => props.workspaces.map(row => row.id).join(' ');

  // A pill gives way once the dragged pill's leading edge passes its middle. (Comparing
  // middles would strand a wide pill, clamped at the row's end, short of a narrow last pill.)
  function layout(state: PillDrag) {
    const {from, lefts, widths} = state, last = state.ids.length - 1;
    const dx = state.x + pills.scrollLeft - state.startX - state.startScroll;
    const min = lefts[0] - lefts[from];
    const max = lefts[last] + widths[last] - lefts[from] - widths[from];
    const shift = Math.min(max, Math.max(min, dx));
    const left = lefts[from] + shift, right = left + widths[from];
    const middle = (i: number) => lefts[i] + widths[i] / 2;
    const after = state.ids.filter((_, i) => i > from && right > middle(i)).length;
    const before = state.ids.filter((_, i) => i < from && left < middle(i)).length;
    state.slot = from + after - before;
    const room = widths[from] + state.gap, next: Record<string, number> = {[state.id]: shift};
    state.ids.forEach((id, i) => {
      if (i > state.from && i <= state.slot) next[id] = -room;
      else if (i < state.from && i >= state.slot) next[id] = room;
    });
    setOffsets(next);
  }
  // The dragged pill's shift once it sits in its slot.
  function landing(state: PillDrag) {
    const {from, slot, lefts, widths} = state;
    if (slot > from) return lefts[slot] + widths[slot] - lefts[from] - widths[from];
    return slot < from ? lefts[slot] - lefts[from] : 0;
  }
  function autoscroll() {
    scrollFrame = 0;
    if (!drag) return;
    const box = pills.getBoundingClientRect();
    const speed = drag.x < box.left + EDGE ? -6 : drag.x > box.right - EDGE ? 6 : 0;
    if (!speed) return;
    const before = pills.scrollLeft;
    pills.scrollLeft += speed;
    if (pills.scrollLeft !== before) layout(drag);
    scrollFrame = requestAnimationFrame(autoscroll);
  }
  function stopPending() {
    pending = undefined;
    window.removeEventListener('pointermove', pendingMove);
    window.removeEventListener('pointerup', stopPending);
    window.removeEventListener('pointercancel', stopPending);
  }
  function pendingMove(event: PointerEvent) {
    if (!pending || event.pointerId !== pending.pointerId) return;
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < DRAG_THRESHOLD) return;
    const {id, pointerId, x} = pending;
    stopPending();
    if (props.swipe || settling()) return;
    const buttons = [...pills.querySelectorAll<HTMLElement>('.workspace-pill')];
    const ids = buttons.map(button => button.dataset.workspaceId!);
    const from = ids.indexOf(id);
    if (from < 0 || ids.length < 2) return;
    const lefts = buttons.map(button => button.offsetLeft), widths = buttons.map(button => button.offsetWidth);
    drag = {id, pointerId, from, slot: from, ids, lefts, widths, gap: parseFloat(getComputedStyle(pills).columnGap) || 0,
      startX: x, startScroll: pills.scrollLeft, x: event.clientX};
    // The top layer keeps receiving the pointer above Chromium's embedded page surfaces.
    shield.showPopover();
    shield.setPointerCapture(pointerId);
    shield.focus({preventScroll: true});
    suppressClick = true;
    setDragging(id);
    layout(drag);
    autoscroll();
  }
  function finish(commit: boolean) {
    const state = drag;
    if (!state) return;
    drag = undefined;
    cancelAnimationFrame(scrollFrame); scrollFrame = 0;
    if (shield.hasPointerCapture(state.pointerId)) shield.releasePointerCapture(state.pointerId);
    shield.hidePopover();
    shield.blur();
    setTimeout(() => {suppressClick = false;});
    setDragging(undefined);
    const beforeId = state.ids.filter(id => id !== state.id)[state.slot] ?? null;
    if (!commit || state.slot === state.from) {setOffsets({}); return;}
    // Glide into the slot, then save; the offsets hold until the new order renders.
    const expected = state.ids.filter(id => id !== state.id);
    expected.splice(state.slot, 0, state.id);
    setOffsets(current => ({...current, [state.id]: landing(state)}));
    setSettling({id: state.id, order: expected.join(' ')});
    const release = () => {clearTimeout(settleTimer); if (settling()?.id === state.id) {setSettling(undefined); setOffsets({});}};
    // Save once the glide (.2s in shell.css) ends, so a fast write cannot cut it short.
    const glide = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200;
    settleTimer = window.setTimeout(() => {
      props.reorder(state.id, beforeId).catch(release);
      // Never leave pills displaced if the saved order does not arrive (e.g. another window raced it).
      settleTimer = window.setTimeout(release, 1500);
    }, glide);
  }
  createEffect(on(order, current => {
    const state = settling();
    if (state && current === state.order) {
      clearTimeout(settleTimer);
      batch(() => {setInstant(true); setSettling(undefined); setOffsets({});});
      requestAnimationFrame(() => requestAnimationFrame(() => setInstant(false)));
    } else if (drag && current !== drag.ids.join(' ')) finish(false);
  }, {defer: true}));
  const cancel = () => {stopPending(); finish(false);};
  window.addEventListener('blur', cancel);
  onCleanup(() => {cancel(); clearTimeout(settleTimer); window.removeEventListener('blur', cancel);});
  const [target, setTarget] = createSignal<Workspace | null>(null);
  // The pill name's font (550 weight, 12px, the design system's family) for measuring.
  const nameFont = () => `550 12px ${(pills && getComputedStyle(pills).fontFamily) || '-apple-system, BlinkMacSystemFont, sans-serif'}`;
  function open(event: MouseEvent | KeyboardEvent, workspace: Workspace) {
    event.preventDefault();
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    focusAfter = event.currentTarget as HTMLElement; setTarget(workspace);
    const x = event instanceof MouseEvent && event.detail ? event.clientX : box.left;
    menu.style.left = `${Math.min(x, innerWidth - 230)}px`;
    menu.showPopover();
    menu.style.top = `${Math.max(8, box.top - menu.getBoundingClientRect().height - 6)}px`;
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }
  // Long lists scroll sideways; keep the current workspace in view.
  createEffect(on(() => [props.currentId, props.workspaces.length], () => requestAnimationFrame(() =>
    pills.querySelector<HTMLElement>('.workspace-pill[aria-current="true"]')?.scrollIntoView({block: 'nearest', inline: 'nearest'}))));
  const act = (action: (workspace: Workspace) => void) => {const workspace = target(); menu.hidePopover(); focusAfter?.focus(); if (workspace) action(workspace);};
  // The click that ends a drag (dispatched on the bar, since the shield held the pointer) must not select.
  const swallowClick = (event: MouseEvent) => {if (suppressClick) {suppressClick = false; event.stopPropagation(); event.preventDefault();}};
  return <div class="workspace-bar" classList={{swiping: !!props.swipe}} role="toolbar" aria-label="Workspaces"
    ref={element => element.addEventListener('click', swallowClick, true)}>
    <div ref={pills} class="workspace-pills" classList={{reordering: !!dragging() || !!settling(), 'reorder-instant': instant()}}>
      {/* Keyed by id: queries return fresh workspace objects on every database write,
          and re-creating pills would cut their animations short. */}
      <For each={props.workspaces.map(row => row.id)}>{id => {
        const workspace = () => props.workspaces.find(row => row.id === id)!;
        const current = () => id === props.currentId;
        let text!: HTMLSpanElement;
        // How open this pill is mid-swipe: the one the swipe started from closes as the
        // target opens. Not "current": that flips to the target as soon as the switch lands.
        const openness = () => {
          const swipe = props.swipe;
          if (!swipe) return undefined;
          return workspace().id === swipe.fromId ? 1 - swipe.progress : workspace().id === swipe.targetId ? swipe.progress : 0;
        };
        const pillStyle = () => {
          const open = openness(), offset = offsets()[id];
          const base = {'--pill-hue': String(workspace().hue), ...(offset ? {'--reorder-x': `${offset}px`} : {})};
          if (open === undefined) return base;
          return {...base, 'padding-right': `${4 + 6 * open}px`,
            background: `color-mix(in oklch, var(--ds-accent-soft) ${open * 100}%, transparent)`,
            color: `color-mix(in oklch, var(--ds-text) ${open * 100}%, var(--ds-text-secondary))`};
        };
        const nameStyle = () => {
          const open = openness();
          return open === undefined ? {} : {width: `${text.offsetWidth * open}px`, 'margin-left': `${6 * open}px`, opacity: String(open)};
        };
        return <button type="button" class="workspace-pill" data-workspace-id={workspace().id} aria-label={workspace().name}
          aria-current={current() ? 'true' : undefined} aria-haspopup="menu" style={pillStyle()}
          classList={{dragging: dragging() === id, settling: settling()?.id === id}}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary || drag || pending || props.swipe) return;
            suppressClick = false;
            pending = {id, pointerId: event.pointerId, x: event.clientX, y: event.clientY};
            window.addEventListener('pointermove', pendingMove);
            window.addEventListener('pointerup', stopPending);
            window.addEventListener('pointercancel', stopPending);
          }}
          data-tooltip={current() ? '' : workspace().name} data-tooltip-side="top"
          onClick={() => props.select(workspace().id)} onContextMenu={event => open(event, workspace())}
          onKeyDown={event => {if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event, workspace());}}>
          <span class="workspace-pill-icon" classList={{emoji: !!workspace().emoji}} aria-hidden="true">{workspace().emoji || workspace().name.slice(0, 1).toUpperCase()}</span>
          <span class="workspace-pill-name" style={nameStyle()}><span ref={text}>{fitName(workspace().name, nameFont())}</span></span>
        </button>;
      }}</For>
    </div>
    <div ref={shield} class="workspace-reorder-shield" popover="manual" tabIndex={-1}
      onPointerMove={event => {if (drag?.pointerId === event.pointerId) {drag.x = event.clientX; layout(drag); if (!scrollFrame) autoscroll();}}}
      onPointerUp={event => {if (drag?.pointerId === event.pointerId) finish(true);}}
      onPointerCancel={event => {if (drag?.pointerId === event.pointerId) finish(false);}}
      onLostPointerCapture={() => finish(false)}
      onKeyDown={event => {if (event.key === 'Escape' && drag) {event.preventDefault(); finish(false);}}}/>
    <IconButton class="workspace-add" variant="ghost" size="sm" icon="plus" label="New workspace" data-tooltip-side="top" onClick={() => props.create()}/>
    <div ref={menu} class="workspace-menu workspace-pill-menu" popover="auto" role="menu" aria-label={`${target()?.name || 'Workspace'} actions`}
      onKeyDown={event => {
        if (event.key === 'Escape') {event.preventDefault(); menu.hidePopover(); focusAfter?.focus();}
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault();
          const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
          const index = buttons.indexOf((menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement);
          buttons[(index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
        }
      }}>
      <button type="button" role="menuitem" onClick={() => act(props.edit)}><Icon name="edit" size={15}/><span>Edit workspace…</span></button>
      <Show when={target()}>
        <button type="button" role="menuitem" class="workspace-remove" disabled={props.workspaces.length < 2}
          title={props.workspaces.length < 2 ? 'Keep at least one workspace' : 'Move its tabs to another workspace'} onClick={() => act(props.remove)}>
          <Icon name="trash" size={15}/><span>Remove workspace…</span>
        </button>
      </Show>
    </div>
  </div>;
}
