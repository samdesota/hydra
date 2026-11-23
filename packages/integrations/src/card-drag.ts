import {createSignal, type Accessor} from 'solid-js';

// Platform drag-and-drop for whiteboard cards. A source (any integration) hands
// the host a serialized card; registered drop targets (whiteboards today)
// decide where it lands. Neither side knows about the other's content.
//
// Drags are pointer-driven instead of HTML5 drag-and-drop: Chromium refuses
// drops from a cross-origin frame into its parent (crbug.com/59081), and
// integrations render untrusted content in sandboxed frames. Such frames relay
// pointer phases with `frameCardDrag`; the trusted integration code builds the
// card, so a frame can only ever drag what its integration allows.
export type PlacedCard = {content: string; width: number; height: number};
export type CardDragItem = PlacedCard & {title: string; preview?: string;
  /** Shell-owned cards (a browser tab dragged onto a board) carry their kind and identity; integrations omit them. */
  kind?: 'integration' | 'browser' | 'app' | 'conversation'; id?: string; sessionId?: string};
export type CardDropPoint = {clientX: number; clientY: number};
export type CardDropTarget = {element: HTMLElement; drop: (item: CardDragItem, point: CardDropPoint) => unknown};
export type CardDragSession = {move: (point: CardDropPoint) => void; end: (point: CardDropPoint) => boolean; cancel: () => void};
export type CardDrag = {
  /** Registers a drop target; returns its unregister function. */
  register: (target: CardDropTarget) => () => void;
  begin: (item: CardDragItem, point: CardDropPoint) => CardDragSession;
  active: Accessor<CardDragItem | undefined>;
  /** The target under a point, honoring anything stacked above it except what `ignore` skips (another drag's layer). */
  targetAt: (point: CardDropPoint, ignore?: (element: Element) => boolean) => CardDropTarget | undefined;
};

export function createCardDrag(options: {layer: () => HTMLElement}): CardDrag {
  const targets: CardDropTarget[] = [];
  const [active, setActive] = createSignal<CardDragItem>();
  let current: {finish: () => void} | undefined;
  function targetAt(point: CardDropPoint, ignore?: (element: Element) => boolean) {
    // Later registrations are newer surfaces; the hit test settles overlaps.
    for (const target of [...targets].reverse()) {
      const root = target.element.getRootNode() as Document | ShadowRoot;
      const hit = ignore ? root.elementsFromPoint?.(point.clientX, point.clientY).find(element => !ignore(element))
        : root.elementFromPoint?.(point.clientX, point.clientY);
      if (hit && target.element.contains(hit)) return target;
    }
  }
  function begin(item: CardDragItem, point: CardDropPoint): CardDragSession {
    current?.finish();
    const ghost = document.createElement('div');
    ghost.className = 'card-drag-ghost'; ghost.setAttribute('aria-hidden', 'true');
    const title = document.createElement('strong'); title.textContent = item.title; ghost.append(title);
    if (item.preview) {const preview = document.createElement('p'); preview.textContent = item.preview; ghost.append(preview);}
    options.layer().append(ghost);
    let over: CardDropTarget | undefined, done = false;
    const hover = (target: CardDropTarget | undefined) => {
      if (target === over) return;
      if (over) delete over.element.dataset.cardDrop;
      over = target; ghost.toggleAttribute('data-over', !!target);
      if (target) target.element.dataset.cardDrop = 'over';
    };
    const move = (next: CardDropPoint) => {
      if (done) return;
      ghost.style.transform = `translate(${next.clientX + 12}px, ${next.clientY + 12}px)`;
      hover(targetAt(next));
    };
    const end = (next: CardDropPoint) => {
      if (done) return false;
      const target = targetAt(next);
      finish();
      if (!target) return false;
      void Promise.resolve().then(() => target.drop(item, next)).catch(() => {});
      return true;
    };
    const key = (event: KeyboardEvent) => {if (event.key === 'Escape') {event.preventDefault(); finish();}};
    // A frame only sees the pointer while it is over that frame; once it
    // crosses into the host, the host's own events carry the drag.
    const hostMove = (event: PointerEvent) => {if (!event.isPrimary) return; if (event.buttons === 0) end(event); else move(event);};
    const hostUp = (event: PointerEvent) => {if (event.isPrimary) end(event);};
    function finish() {
      if (done) return;
      done = true; hover(undefined); ghost.remove(); setActive(undefined);
      removeEventListener('keydown', key, true); removeEventListener('pointermove', hostMove, true); removeEventListener('pointerup', hostUp, true);
      if (current?.finish === finish) current = undefined;
    }
    addEventListener('keydown', key, true); addEventListener('pointermove', hostMove, true); addEventListener('pointerup', hostUp, true);
    current = {finish}; setActive(item); move(point);
    return {move, cancel: finish, end};
  }
  return {
    register(target) {targets.push(target); return () => {const index = targets.indexOf(target); if (index >= 0) targets.splice(index, 1); if (target.element.dataset.cardDrop) delete target.element.dataset.cardDrop;};},
    begin, active, targetAt,
  };
}

/**
 * Starts a drag from a pointerdown in the host document once the pointer moves
 * past a small threshold; a plain click is left alone.
 */
export function pointerCardDrag(event: PointerEvent, drag: CardDrag, item: () => CardDragItem | undefined) {
  if (event.button !== 0 || !event.isPrimary) return;
  const element = event.currentTarget as HTMLElement, id = event.pointerId, start = {x: event.clientX, y: event.clientY};
  let session: CardDragSession | undefined;
  const swallow = (click: Event) => {click.preventDefault(); click.stopPropagation();};
  const move = (next: PointerEvent) => {
    if (next.pointerId !== id) return;
    if (!session) {
      if (Math.hypot(next.clientX - start.x, next.clientY - start.y) < 6) return;
      const value = item(); if (!value) return finish();
      session = drag.begin(value, next);
      // Capture keeps the moves even while the pointer crosses frames on a board.
      // It starts only now so a plain click still reaches its own target.
      try {element.setPointerCapture(id);} catch {/* The pointer already ended. */}
      element.addEventListener('click', swallow, true);
    }
    next.preventDefault(); session.move(next);
  };
  const up = (next: PointerEvent) => {if (next.pointerId === id) {session?.end(next); finish();}};
  const cancel = () => {session?.cancel(); finish();};
  function finish() {
    element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', up); element.removeEventListener('pointercancel', cancel);
    // The click that follows a drop belongs to the drag.
    if (session) setTimeout(() => element.removeEventListener('click', swallow, true));
  }
  element.addEventListener('pointermove', move); element.addEventListener('pointerup', up); element.addEventListener('pointercancel', cancel);
}

/** Converts a point inside a frame's viewport to host coordinates, including any CSS scaling (whiteboard zoom). */
export function framePoint(frame: HTMLIFrameElement, x: number, y: number): CardDropPoint {
  const rect = frame.getBoundingClientRect();
  const scaleX = frame.offsetWidth ? rect.width / frame.offsetWidth : 1, scaleY = frame.offsetHeight ? rect.height / frame.offsetHeight : 1;
  return {clientX: rect.left + (frame.clientLeft + x) * scaleX, clientY: rect.top + (frame.clientTop + y) * scaleY};
}
export type FrameDragMessage = {phase: 'start' | 'move' | 'end' | 'cancel'; x: number; y: number};
export const isFrameDragMessage = (value: unknown): value is FrameDragMessage => {
  const message = value as FrameDragMessage | undefined;
  return !!message && ['start', 'move', 'end', 'cancel'].includes(message.phase) && Number.isFinite(message.x) && Number.isFinite(message.y);
};
/**
 * Relays pointer phases posted by a sandboxed frame into a host drag. The
 * frame captures its pointer, so moves keep arriving after it leaves the frame.
 */
export function frameCardDrag(drag: CardDrag, frame: () => HTMLIFrameElement | undefined) {
  let session: CardDragSession | undefined;
  return (message: FrameDragMessage, item: () => CardDragItem | undefined) => {
    const element = frame(); if (!element) return;
    const point = framePoint(element, message.x, message.y);
    if (message.phase === 'start') {session?.cancel(); const value = item(); session = value && drag.begin(value, point);}
    else if (message.phase === 'move') session?.move(point);
    else if (message.phase === 'end') {session?.end(point); session = undefined;}
    else {session?.cancel(); session = undefined;}
  };
}
