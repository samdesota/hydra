import {For, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX} from 'solid-js';
import type {SavedTab} from './model';

const easing = 'cubic-bezier(.2,.8,.2,1)';
const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

type Drag = {
  id: string; pointerId: number; x: number; y: number; startX: number; startY: number;
  offsetX: number; offsetY: number; width: number; height: number; workspaceId: string;
  original: SavedTab[]; centers: number[]; active: boolean; target?: HTMLElement;
  focus: HTMLElement | null;
};

export function SidebarTabs(props: {
  tabs: SavedTab[]; workspaceId: string; selectedId: string;
  renderTab: (tab: () => SavedTab) => JSX.Element;
  reorder: (id: string, beforeId: string | null, workspaceId: string) => Promise<void>;
  move: (id: string, workspaceId: string) => Promise<void>;
  report: (error: unknown) => void;
}) {
  let list!: HTMLElement;
  let shield!: HTMLDivElement;
  let ghost: HTMLElement | undefined;
  let drag: Drag | undefined;
  let frame = 0;
  let lastFrame = 0;
  let suppressClick = false;
  let pending: string[] | undefined;
  let alive = true;
  const animations = new Map<HTMLElement, Animation>();
  const [preview, setPreview] = createSignal<SavedTab[] | null>(null);
  const [dragId, setDragId] = createSignal('');
  const [announcement, setAnnouncement] = createSignal('');
  const displayed = createMemo(() => preview() ?? props.tabs);
  // Key rows by persistent identity so query refreshes never replace a pressed button.
  const tabById = createMemo(() => new Map(displayed().map(tab => [tab.id, tab])));
  const ids = createMemo(() => displayed().map(tab => tab.id));
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rows = () => Array.from(list.querySelectorAll<HTMLElement>(':scope > .tab-row'));

  function animateOrder(next: SavedTab[]) {
    const previous = new Map(rows().map(row => [row.dataset.tabId!, row.getBoundingClientRect().top]));
    for (const animation of animations.values()) animation.cancel();
    animations.clear();
    setPreview(next);
    // Solid flushes the keyed list at the end of the input event.
    queueMicrotask(() => {
      if (!alive || reducedMotion()) return;
      for (const row of rows()) {
        const top = previous.get(row.dataset.tabId!);
        if (top === undefined || row.dataset.tabId === dragId()) continue;
        const delta = top - row.getBoundingClientRect().top;
        if (Math.abs(delta) < .5) continue;
        const animation = row.animate([{transform: `translateY(${delta}px)`}, {transform: 'translateY(0)'}],
          {duration: 220, easing});
        animations.set(row, animation);
        animation.finished.then(() => { if (animations.get(row) === animation) animations.delete(row); }).catch(() => {});
      }
    });
  }

  function clearTarget() {
    drag?.target?.removeAttribute('data-tab-drop-target');
    if (drag) drag.target = undefined;
  }

  function cleanup() {
    const previous = drag;
    drag = undefined;
    previous?.target?.removeAttribute('data-tab-drop-target');
    cancelAnimationFrame(frame);
    frame = 0;
    if (previous && shield.hasPointerCapture(previous.pointerId)) shield.releasePointerCapture(previous.pointerId);
    shield.hidePopover();
    ghost?.remove();
    ghost = undefined;
    setDragId('');
    if (previous?.focus?.isConnected) previous.focus.focus({preventScroll: true});
  }

  function cancel() {
    if (!drag) return;
    const active = drag.active;
    cleanup();
    if (active) animateOrder(props.tabs);
    setPreview(null);
    setAnnouncement(active ? 'Reordering cancelled.' : '');
  }

  function update() {
    const state = drag;
    if (!state?.active || !ghost) return;
    ghost.style.transform = `translate3d(${state.x - state.offsetX}px, ${state.y - state.offsetY}px, 0)`;
    const root = list.getRootNode() as ShadowRoot;
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-workspace-id]')).find(element => {
      const rect = element.getBoundingClientRect();
      return state.x >= rect.left && state.x <= rect.right && state.y >= rect.top && state.y <= rect.bottom
        && element.dataset.workspaceId !== state.workspaceId;
    });
    if (target !== state.target) {
      clearTarget();
      state.target = target;
      target?.setAttribute('data-tab-drop-target', '');
    }
    const rect = list.getBoundingClientRect();
    if (target || state.x < rect.left - 24 || state.x > rect.right + 24) return;
    const center = state.y - state.offsetY + state.height / 2 - rect.top + list.scrollTop;
    let index = 0;
    for (let i = 1; i < state.centers.length; i++) {
      if (center > (state.centers[i - 1]! + state.centers[i]!) / 2) index = i;
    }
    const next = state.original.filter(tab => tab.id !== state.id);
    next.splice(index, 0, state.original.find(tab => tab.id === state.id)!);
    if (!sameOrder(next.map(tab => tab.id), displayed().map(tab => tab.id))) {
      animateOrder(next);
      setAnnouncement(`Position ${index + 1} of ${next.length}.`);
    }
  }

  function tick(time: number) {
    if (!drag?.active) return;
    const rect = list.getBoundingClientRect();
    const dt = Math.min(32, time - lastFrame || 16);
    lastFrame = time;
    if (!drag.target && drag.x >= rect.left - 24 && drag.x <= rect.right + 24
      && drag.y >= rect.top - 24 && drag.y <= rect.bottom + 24) {
      const edge = Math.min(40, rect.height / 3);
      const speed = drag.y < rect.top + edge ? -Math.min(1, (rect.top + edge - drag.y) / edge)
        : drag.y > rect.bottom - edge ? Math.min(1, (drag.y - rect.bottom + edge) / edge) : 0;
      list.scrollTop += speed * dt * .55;
    }
    update();
    frame = requestAnimationFrame(tick);
  }

  function start(event: PointerEvent, id: string) {
    suppressClick = false;
    if (event.button !== 0 || !event.isPrimary || drag || pending
      || (event.target as Element).closest('.tab-close')) return;
    const row = event.currentTarget as HTMLElement;
    const rect = row.getBoundingClientRect();
    const root = list.getRootNode() as ShadowRoot;
    drag = {id, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      startX: event.clientX, startY: event.clientY, offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top, width: rect.width, height: rect.height,
      workspaceId: props.workspaceId, original: [...props.tabs], active: false,
      centers: rows().map(row => row.offsetTop + row.offsetHeight / 2), focus: root.activeElement as HTMLElement | null};
  }

  function move(event: PointerEvent) {
    const state = drag;
    if (!state || event.pointerId !== state.pointerId) return;
    state.x = event.clientX; state.y = event.clientY;
    if (!state.active) {
      if (Math.hypot(state.x - state.startX, state.y - state.startY) < 5) return;
      const source = rows().find(row => row.dataset.tabId === state.id)!;
      state.focus = (list.getRootNode() as ShadowRoot).activeElement as HTMLElement | null;
      ghost = document.createElement('div');
      ghost.className = 'tab-drag-preview';
      ghost.style.width = `${state.width}px`;
      ghost.style.height = `${state.height}px`;
      const clone = source.cloneNode(true) as HTMLElement;
      clone.removeAttribute('data-tab-id');
      clone.classList.add('tab-drag-lift');
      ghost.append(clone);
      shield.append(ghost);
      shield.showPopover();
      shield.setPointerCapture(state.pointerId);
      state.active = true;
      suppressClick = true;
      setPreview(state.original);
      setDragId(state.id);
      lastFrame = 0;
      frame = requestAnimationFrame(tick);
    }
    event.preventDefault();
    update();
  }

  async function finish(event: PointerEvent) {
    // The browser may synthesize a click after pointerup, including after Escape.
    setTimeout(() => { suppressClick = false; }, 0);
    const state = drag;
    if (!state || state.pointerId !== event.pointerId) return;
    if (!state.active) { drag = undefined; return; }
    state.x = event.clientX; state.y = event.clientY;
    update();
    const target = state.target?.dataset.workspaceId;
    const rect = list.getBoundingClientRect();
    if (!target && (state.x < rect.left - 24 || state.x > rect.right + 24
      || state.y < rect.top - 24 || state.y > rect.bottom + 24)) { cancel(); return; }
    cancelAnimationFrame(frame);
    clearTarget();
    const next = displayed();
    const ids = next.map(tab => tab.id);
    const index = ids.indexOf(state.id);
    const changed = !sameOrder(ids, state.original.map(tab => tab.id));
    pending = ids;
    // Release pointer capture before waiting for persistence or the settling animation.
    if (shield.hasPointerCapture(state.pointerId)) shield.releasePointerCapture(state.pointerId);
    drag = undefined;
    const destination = rows().find(row => row.dataset.tabId === state.id)!.getBoundingClientRect();
    const animation = !target && !reducedMotion() ? ghost?.animate([
      {transform: ghost.style.transform}, {transform: `translate3d(${destination.left}px, ${destination.top}px, 0)`},
    ], {duration: 170, easing, fill: 'forwards'}) : undefined;
    if (animation) ghost?.firstElementChild?.animate([
      {transform: 'scale(1.025)'}, {transform: 'scale(1)', boxShadow: 'none'},
    ], {duration: 170, easing, fill: 'forwards'});
    try {
      await Promise.all([
        target ? props.move(state.id, target) : changed ? props.reorder(state.id, ids[index + 1] ?? null, state.workspaceId) : Promise.resolve(),
        animation?.finished.catch(() => {}),
      ]);
      setAnnouncement(target ? 'Tab moved to workspace.' : `Tab moved to position ${index + 1} of ${ids.length}.`);
    } catch (error) {
      props.report(error);
      setAnnouncement('Could not save tab order. Original order restored.');
    } finally {
      pending = undefined;
      cleanup();
      setPreview(null);
      if (state.focus?.isConnected) state.focus.focus({preventScroll: true});
    }
  }

  const escape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && drag?.active) { event.preventDefault(); event.stopPropagation(); cancel(); }
  };
  const lostCapture = () => { if (!pending) cancel(); };
  createEffect(() => {
    const tabs = props.tabs;
    const workspace = props.workspaceId;
    if (drag && (workspace !== drag.workspaceId
      || !sameOrder(tabs.map(tab => tab.id), drag.original.map(tab => tab.id)))) cancel();
  });
  window.addEventListener('pointermove', move, {passive: false});
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('blur', cancel);
  window.addEventListener('keydown', escape, true);
  const click = (event: MouseEvent) => {
    if (suppressClick) { event.preventDefault(); event.stopPropagation(); suppressClick = false; }
  };
  onMount(() => list.addEventListener('click', click, true));
  onCleanup(() => {
    list.removeEventListener('click', click, true);
    alive = false;
    cleanup();
    for (const animation of animations.values()) animation.cancel();
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('blur', cancel);
    window.removeEventListener('keydown', escape, true);
  });

  return <>
    <nav ref={list} class="tab-list" aria-label="Tabs" classList={{'tabs-dragging': !!dragId()}}
      onDragStart={event => event.preventDefault()}>
      <For each={ids()}>{id => {
        const initial = tabById().get(id)!;
        return <div class="tab-row" data-tab-id={id}
          classList={{selected: props.selectedId === id, 'tab-drag-source': dragId() === id}}
          onPointerDown={event => start(event, id)}>{props.renderTab(() => tabById().get(id) ?? initial)}</div>;
      }}</For>
    </nav>
    <div ref={shield} class="tab-drag-shield" popover="manual" aria-hidden="true" onLostPointerCapture={lostCapture}/>
    <span class="tab-reorder-announcement" role="status" aria-live="polite">{announcement()}</span>
  </>;
}
