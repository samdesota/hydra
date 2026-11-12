import {createSignal, onCleanup, onMount} from 'solid-js';
import type {Workspace} from './model';

// Two-finger horizontal swipes over the sidebar move between workspaces. One value,
// `progress` (0 → 1 toward `targetId`), drives everything the swipe animates: the
// sidebar crossfade, the hue blend and the pills. It follows the fingers both ways;
// on release it settles to the target (committing the switch) or back to 0.
//
// Release is the moment the fingers lift, reported by patch 0024's `hydra-trackpad`
// events (no fingers left touching). macOS keeps sending momentum wheel events for a
// second or two after that; waiting for them to stop delayed the switch, so they are
// ignored until fingers touch again. Without those events, a quiet gap ends the swipe.
const IDLE = 140, COMMIT = 0.3, FLING = 0.8; // ms without wheel events; progress; px per ms
const SETTLE = 240; // ms for a full 0 → 1 settle

// `fromId` is the workspace the swipe started in; it stays fixed even once the switch lands.
export type SwipeState = {fromId: string; targetId: string; progress: number} | null;

export function createWorkspaceSwipe(options: {
  element: () => HTMLElement | undefined;
  workspaces: () => Workspace[];
  currentId: () => string;
  select: (id: string) => Promise<unknown> | unknown;
  disabled: () => boolean;
}) {
  const [state, setState] = createSignal<SwipeState>(null);
  let tracking = false, settling = false, offset = 0, idle = 0, frame = 0, velocity = 0, last = 0;
  // Fingers lifted after a swipe: the wheel events still arriving are momentum.
  let coasting = false;
  const neighbor = (direction: number) => {
    const list = options.workspaces(), index = list.findIndex(row => row.id === options.currentId());
    return index < 0 ? undefined : list[index + direction];
  };
  function follow() {
    const width = options.element()?.getBoundingClientRect().width || 240;
    const target = neighbor(Math.sign(offset));
    // At the first or last workspace there is nothing to reveal.
    setState(target && offset ? {fromId: options.currentId(), targetId: target.id, progress: Math.min(1, Math.abs(offset) / width)} : null);
  }
  function settle(commit: boolean) {
    const current = state();
    if (!current) {settling = false; return;}
    settling = true;
    // Start the switch now, alongside the settle animation, rather than after it.
    const switched = commit ? Promise.resolve(options.select(current.targetId)).catch(() => {}) : Promise.resolve();
    const from = current.progress, to = commit ? 1 : 0, start = performance.now();
    const duration = SETTLE * Math.abs(to - from), ease = (t: number) => 1 - (1 - t) ** 3;
    const step = async (now: number) => {
      const t = duration ? Math.min(1, (now - start) / duration) : 1;
      setState({...current, progress: from + (to - from) * ease(t)});
      if (t < 1) {frame = requestAnimationFrame(step); return;}
      // Keep the finished frame (target fully shown) until the switch has landed.
      await switched;
      setState(null); settling = false; offset = 0;
    };
    frame = requestAnimationFrame(step);
  }
  function release() {
    tracking = false;
    const current = state();
    if (!current) {offset = 0; return;}
    const flung = Math.abs(velocity) > FLING && Math.sign(velocity) === Math.sign(offset);
    settle(current.progress >= COMMIT || flung);
  }
  function wheel(event: WheelEvent) {
    if (settling || coasting) {
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) event.preventDefault();
      // Momentum ends with a quiet gap; then a new gesture may start.
      clearTimeout(idle); idle = window.setTimeout(() => {coasting = false;}, IDLE);
      return;
    }
    if (options.disabled() || options.workspaces().length < 2) return;
    // Lock the axis when a gesture starts, so vertical scrolling stays scrolling.
    if (!tracking) {
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      tracking = true; offset = 0; velocity = 0; last = event.timeStamp;
    }
    event.preventDefault();
    const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaX * 16 : event.deltaX;
    offset += delta;
    velocity = delta / Math.max(1, event.timeStamp - last); last = event.timeStamp;
    follow();
    clearTimeout(idle); idle = window.setTimeout(release, IDLE);
  }
  function trackpad(event: Event) {
    const touches = (event as CustomEvent<{touches?: unknown[]}>).detail?.touches?.length ?? 0;
    if (touches >= 2) {coasting = false; return;}
    if (touches === 0 && tracking) {clearTimeout(idle); coasting = true; release();}
  }
  onMount(() => {
    const element = options.element();
    element?.addEventListener('wheel', wheel, {passive: false});
    window.addEventListener('hydra-trackpad', trackpad);
    onCleanup(() => {element?.removeEventListener('wheel', wheel); window.removeEventListener('hydra-trackpad', trackpad); clearTimeout(idle); cancelAnimationFrame(frame);});
  });
  /** The hue between the current and target workspaces, the short way around. */
  const hue = () => {
    const current = state(), list = options.workspaces();
    if (!current) return undefined;
    const from = list.find(row => row.id === current.fromId)?.hue, to = list.find(row => row.id === current.targetId)?.hue;
    if (from === undefined || to === undefined) return undefined;
    const turn = ((to - from + 540) % 360) - 180;
    return (from + turn * current.progress + 360) % 360;
  };
  return {state, hue, active: () => !!state()};
}
export type WorkspaceSwipe = ReturnType<typeof createWorkspaceSwipe>;
