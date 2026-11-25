import {For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, type Accessor, type JSX} from 'solid-js';
import {Icon, IconButton} from './design-system';
import {clampFloating, resizeFrom, type Edge, type FloatingPatch, type FloatingWindow} from './floating-model';

type Rect = {x: number; y: number; width: number; height: number};
// `input` is an idle address field the press started on: it moves the window once
// the pointer travels past a small threshold, and is focused if it never does.
type Gesture = {id: number; mode: 'move' | Edge; windowId: string; start: Rect; pointerX: number; pointerY: number; z?: number; input?: HTMLElement};
const DRAG_THRESHOLD = 4;
const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const edgeCursor = (edge: Edge) => edge === 'n' || edge === 's' ? 'ns-resize' : edge === 'e' || edge === 'w' ? 'ew-resize' : edge === 'ne' || edge === 'sw' ? 'nesw-resize' : 'nwse-resize';

export interface FloatingLayerProps {
  /** Windows that belong on screen now (ui/floating-model.ts floatingOnScreen), lowest first. */
  open: FloatingWindow[];
  minimized: FloatingWindow[];
  /** Every window of the workspace, for stacking order. */
  all: FloatingWindow[];
  title: (window: FloatingWindow) => string;
  icon: (window: FloatingWindow) => JSX.Element;
  /** The tab a window is pinned to, for its label. */
  pinnedTitle: (window: FloatingWindow) => string | undefined;
  /** The tab a window would pin to now, and its title. */
  pinTarget: () => string | undefined;
  pinTargetTitle: () => string | undefined;
  /** Shown in the title bar while an agent in the window works. */
  working?: (window: FloatingWindow) => boolean;
  /**
   * Windows whose content has its own toolbar (web pages' URL row). Like
   * whiteboard browser cards, these drop the title bar: a grip on the left and
   * the window controls on the right sit inside that toolbar.
   */
  compact?: (window: FloatingWindow) => boolean;
  /** Content for a window, keyed by its id. Unmounting parks live pages and apps. */
  render: (window: Accessor<FloatingWindow>) => JSX.Element;
  patch: (id: string, values: FloatingPatch) => void;
  close: (window: FloatingWindow) => void;
  openAsTab: (window: FloatingWindow) => void;
}

// Floating windows share one top-layer popover so they draw above Chromium's
// embedded tab surfaces, including pages inside other windows. The layer itself
// ignores the pointer, so pages underneath keep receiving input. Windows stack
// by z-index inside it: re-showing a popover to raise it would hide it first,
// and display:none tears down embedded pages' surface connectors.
export function FloatingLayer(props: FloatingLayerProps) {
  let layer!: HTMLDivElement, shield!: HTMLDivElement;
  const [gesture, setGesture] = createSignal<Gesture>();
  // Live geometry while dragging; committed on release.
  const [draft, setDraft] = createSignal<{windowId: string; rect: Rect}>();
  const byId = (id: string) => props.all.find(row => row.id === id);
  const viewport = () => ({width: layer?.clientWidth || window.innerWidth, height: layer?.clientHeight || window.innerHeight});
  const rect = (row: FloatingWindow): Rect => {
    const live = draft();
    return live?.windowId === row.id ? live.rect : clampFloating(row, viewport());
  };
  // Show the layer whenever there is something on it; keep it shown otherwise
  // too, so windows never wait for the top layer when they appear.
  onMount(() => layer.showPopover());
  // A draft outlives its gesture until the saved row catches up.
  createEffect(on(() => props.all, () => {const live = draft(); if (live && !gesture()) setDraft(undefined);}, {defer: true}));

  // Raised stacking values not saved yet. Windows stack by these at once, so a
  // raise never shows the old order while the write is in flight.
  const [pendingZ, setPendingZ] = createSignal<Record<string, number>>({});
  const zOf = (row: FloatingWindow) => Math.max(row.z, pendingZ()[row.id] ?? 0);
  createEffect(on(() => props.all, rows => setPendingZ(pending => {
    const kept = Object.fromEntries(Object.entries(pending).filter(([id, z]) => (rows.find(row => row.id === id)?.z ?? Infinity) < z));
    return Object.keys(kept).length === Object.keys(pending).length ? pending : kept;
  })));
  const hold = (id: string, z: number) => setPendingZ(pending => ({...pending, [id]: z}));
  // Back to front by effective stacking value; ties keep a stable order.
  const stacking = createMemo(() => [...props.open].sort((a, b) => zOf(a) - zOf(b) || a.id.localeCompare(b.id)).map(row => row.id));
  // The stacking value that brings a window to the front, if it is not there already.
  function raisedZ(row: FloatingWindow) {
    const values = props.all.map(zOf), top = Math.max(...values);
    return zOf(row) < top || values.filter(z => z === top).length > 1 ? top + 1 : undefined;
  }
  function raise(row: FloatingWindow) {
    const z = raisedZ(row);
    if (z !== undefined && !gesture()) {hold(row.id, z); props.patch(row.id, {z});}
  }
  function begin(event: PointerEvent, row: FloatingWindow, mode: Gesture['mode'], input?: HTMLElement) {
    if (event.button !== 0 || !event.isPrimary || gesture()) return;
    event.preventDefault(); event.stopPropagation();
    const start = rect(row);
    // Raising shows at once and is saved with the new geometry, in one write.
    const z = raisedZ(row);
    if (z !== undefined) hold(row.id, z);
    setGesture({id: event.pointerId, mode, windowId: row.id, start, pointerX: event.clientX, pointerY: event.clientY, z, input});
    setDraft({windowId: row.id, rect: start});
    // The shield is its own top-layer popover, shown last so it sits above every
    // embedded page (as the pane resizer's does); Chromium routes the drag to it.
    shield.style.cursor = mode === 'move' ? 'grabbing' : edgeCursor(mode);
    shield.showPopover();
    shield.setPointerCapture(event.pointerId);
    shield.focus({preventScroll: true});
  }
  function move(event: PointerEvent) {
    const current = gesture();
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.pointerX, dy = event.clientY - current.pointerY, start = current.start;
    if (current.input) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      setGesture({...current, input: undefined});
    }
    setDraft({windowId: current.windowId, rect: current.mode === 'move' ? clampFloating({...start, x: start.x + dx, y: start.y + dy}, viewport())
      : resizeFrom(start, current.mode, dx, dy, viewport())});
  }
  function finish(commit: boolean) {
    const current = gesture();
    if (!current) return;
    setGesture(undefined);
    if (shield.hasPointerCapture(current.id)) shield.releasePointerCapture(current.id);
    if (shield.matches(':popover-open')) shield.hidePopover();
    shield.blur();
    // A press on the address field that never became a drag is a click: edit the address.
    if (commit && current.input) current.input.focus({preventScroll: true});
    const row = byId(current.windowId), live = draft();
    if (row && live) {
      const geometry = commit ? live.rect : {};
      const changed = commit && (['x', 'y', 'width', 'height'] as const).some(key => live.rect[key] !== row[key]);
      if (changed || current.z !== undefined) {props.patch(row.id, {...geometry, ...(current.z === undefined ? {} : {z: current.z})}); if (changed) return;}
    }
    setDraft(undefined);
  }
  const cancel = () => finish(false);
  window.addEventListener('blur', cancel);
  onCleanup(() => {cancel(); window.removeEventListener('blur', cancel);});

  return <div ref={layer} class="floating-layer" popover="manual" aria-label="Floating windows">
    {/* Render in a stable order (by id) and stack with z-index. Ordering by
        stacking would move nodes when a window is raised, and a moved node is
        detached: embedded pages drop their surface and scroll positions reset. */}
    <For each={props.open.map(row => row.id).sort()}>{id => {
      // A closed window's content still reads its row while it unmounts (cleanups,
      // late listeners). Keep the last saved row: an error there aborts Solid's
      // teardown and leaves every window stuck on screen, unable to move or close.
      const row = createMemo<FloatingWindow>(last => byId(id) ?? last!);
      return <Show when={byId(id)}>
        <section class="floating-window" role="dialog" aria-label={props.title(row())} data-floating-id={id}
          classList={{pinned: !!row().pinnedTabId, dragging: gesture()?.windowId === id, compact: !!props.compact?.(row())}}
          style={{left: `${rect(row()).x}px`, top: `${rect(row()).y}px`, width: `${rect(row()).width}px`, height: `${rect(row()).height}px`,
            'z-index': String(stacking().indexOf(id) + 1)}}
          onPointerDown={event => {
            // A compact window also drags from the empty space of its content's toolbar.
            const target = event.target as HTMLElement;
            if (props.compact?.(row()) && target.matches('.wb-browser-navigation')) begin(event, row(), 'move');
            // As on whiteboard browser cards, dragging the idle address moves the window.
            else if (props.compact?.(row()) && target.closest('input[data-card-drag-input="true"]')) begin(event, row(), 'move', target.closest<HTMLElement>('input')!);
            else raise(row());
          }} on:focusin={() => raise(row())}>
          <header class="floating-titlebar" onPointerDown={event => {if (!(event.target as Element).closest('button')) begin(event, row(), 'move');}}
            onDblClick={event => {if (!(event.target as Element).closest('button')) props.patch(id, {minimized: 1});}}>
            <span class="floating-grip" aria-hidden="true"/>
            <span class="floating-icon">{props.icon(row())}</span>
            <span class="floating-title">{props.title(row())}</span>
            <Show when={props.working?.(row())}><span class="tab-working floating-working" role="img" aria-label="Agent is working" title="Agent is working"><span class="tab-working-ring"/></span></Show>
            <div class="floating-controls">
              <FloatingStateMenu window={row()} pinnedTitle={props.pinnedTitle(row())} target={props.pinTarget()} targetTitle={props.pinTargetTitle()}
                pin={tabId => props.patch(id, {pinnedTabId: tabId})} openAsTab={() => props.openAsTab(row())}/>
              <button type="button" class="floating-control" aria-label="Minimize" title="Minimize" onClick={() => props.patch(id, {minimized: 1})}><Icon name="minimize" size={15}/></button>
              <button type="button" class="floating-control close" aria-label="Close window" title="Close" onClick={() => props.close(row())}><Icon name="close" size={15}/></button>
            </div>
          </header>
          <div class="floating-body">{props.render(row)}</div>
          <For each={EDGES}>{edge => <div class={`floating-edge floating-edge-${edge}`} aria-hidden="true" onPointerDown={event => begin(event, row(), edge)}/>}</For>
        </section>
      </Show>;
    }}</For>
    <FloatingTaskbar windows={props.minimized} title={props.title} icon={props.icon} pinnedTitle={props.pinnedTitle} working={props.working}
      restore={row => {const z = Math.max(0, ...props.all.map(zOf)) + 1; hold(row.id, z); props.patch(row.id, {minimized: 0, z});}} close={props.close}/>
    <div ref={shield} class="floating-shield" popover="manual" tabIndex={-1}
      onPointerMove={move} onPointerUp={event => {if (gesture()?.id === event.pointerId) finish(true);}}
      onPointerCancel={cancel} onLostPointerCapture={() => finish(true)}
      onKeyDown={event => {if (event.key === 'Escape' && gesture()) {event.preventDefault(); cancel();}}}/>
  </div>;
}

/**
 * Minimized windows collect in the bottom-right corner as one icon with a
 * count. Hovering or focusing it expands a taskbar listing each window.
 */
export function FloatingTaskbar(props: {windows: FloatingWindow[]; title: (window: FloatingWindow) => string; icon: (window: FloatingWindow) => JSX.Element;
  pinnedTitle: (window: FloatingWindow) => string | undefined; working?: (window: FloatingWindow) => boolean;
  restore: (window: FloatingWindow) => void; close: (window: FloatingWindow) => void}) {
  const [expanded, setExpanded] = createSignal(false);
  const latest = () => props.windows.at(-1);
  createEffect(() => {if (!props.windows.length) setExpanded(false);});
  return <Show when={latest()}>{top => <nav class="floating-taskbar" classList={{expanded: expanded()}} aria-label="Minimized windows"
    onPointerEnter={() => setExpanded(true)} onPointerLeave={() => setExpanded(false)}
    onFocusIn={() => setExpanded(true)} onFocusOut={event => {if (!event.currentTarget.contains(event.relatedTarget as Node)) setExpanded(false);}}>
    <ul class="floating-taskbar-list">
      <For each={[...props.windows].reverse()}>{row => <li class="floating-taskbar-item">
        <button type="button" class="floating-taskbar-restore" onClick={() => props.restore(row)} title={row.pinnedTabId ? `Pinned to ${props.pinnedTitle(row) || 'tab'}` : 'Floating everywhere'}>
          <span class="floating-icon">{props.icon(row)}</span>
          <span class="floating-taskbar-text"><strong>{props.title(row)}</strong><small>{row.pinnedTabId ? `Pinned to ${props.pinnedTitle(row) || 'tab'}` : 'Floating everywhere'}</small></span>
          <Show when={props.working?.(row)}><span class="tab-working" role="img" aria-label="Agent is working"><span class="tab-working-ring"/></span></Show>
        </button>
        <IconButton variant="ghost" size="sm" icon="close" label={`Close ${props.title(row)}`} onClick={() => props.close(row)}/>
      </li>}</For>
    </ul>
    <button type="button" class="floating-taskbar-badge" aria-label={`${props.windows.length} minimized ${props.windows.length === 1 ? 'window' : 'windows'}`}
      aria-expanded={expanded()} onClick={() => props.windows.length === 1 ? props.restore(top()) : setExpanded(value => !value)}>
      <span class="floating-icon">{props.icon(top())}</span>
      <span class="floating-taskbar-count">{props.windows.length}</span>
    </button>
  </nav>}</Show>;
}

/**
 * The first title bar control shows where a window lives: a pin while pinned
 * to a tab, the floating-window icon while it floats over every tab. It opens
 * a menu to switch between the two, or to open the window as a tab.
 */
function FloatingStateMenu(props: {window: FloatingWindow; pinnedTitle?: string; target?: string; targetTitle?: string;
  pin: (tabId: string | null) => void; openAsTab: () => void}) {
  let trigger!: HTMLButtonElement, menu!: HTMLDivElement;
  const pinned = () => !!props.window.pinnedTabId;
  const label = () => pinned() ? `Pinned to ${props.pinnedTitle || 'tab'}` : 'Floating over every tab';
  // The menu is a top-layer popover, so it escapes the window's clipping; place it under the button.
  function place() {
    const box = trigger.getBoundingClientRect();
    Object.assign(menu.style, {top: `${box.bottom + 4}px`, left: `${Math.max(8, Math.min(box.left, window.innerWidth - menu.offsetWidth - 8))}px`});
  }
  const choose = (action: () => void) => {menu.hidePopover(); action();};
  return <>
    <button ref={trigger} type="button" class="floating-control floating-state" aria-label={label()} title={label()} aria-haspopup="menu"
      onClick={() => {if (menu.matches(':popover-open')) menu.hidePopover(); else {menu.showPopover(); place();}}}>
      <Icon name={pinned() ? 'pin' : 'float'} size={15}/>
    </button>
    <div ref={menu} class="floating-state-menu" popover="auto" role="menu" aria-label="Window placement">
      <button type="button" role="menuitemradio" aria-checked={pinned()} disabled={!pinned() && !props.target}
        onClick={() => choose(() => {if (!pinned() && props.target) props.pin(props.target);})}>
        <Icon name="pin" size={15}/><span>Pin to this tab<small>{pinned() ? props.pinnedTitle || 'Tab' : props.targetTitle || 'No tab open'}</small></span>
        <Show when={pinned()}><Icon name="check" size={15} class="floating-state-check"/></Show>
      </button>
      <button type="button" role="menuitemradio" aria-checked={!pinned()} onClick={() => choose(() => {if (pinned()) props.pin(null);})}>
        <Icon name="float" size={15}/><span>Float over every tab<small>Stays as you switch tabs</small></span>
        <Show when={!pinned()}><Icon name="check" size={15} class="floating-state-check"/></Show>
      </button>
      <hr/>
      <button type="button" role="menuitem" onClick={() => choose(props.openAsTab)}><Icon name="external" size={15}/><span>Open as tab</span></button>
    </div>
  </>;
}
