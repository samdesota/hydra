import {createSignal} from 'solid-js';

// A collapsed sidebar peeks in when the pointer rests at the window's left
// edge, and slides away shortly after the pointer leaves it. The reveal waits
// briefly so a pointer that crosses the edge on its way off the window (or to
// another screen) does not open it.
export const PEEK_DELAY = 50;
export const HIDE_DELAY = 250;

export type SidebarCollapse = ReturnType<typeof createSidebarCollapse>;

export function createSidebarCollapse(options: {
  /** False while the peeking sidebar is in use (an open menu, a drag, typing); hiding retries later. */
  canHide: () => boolean;
}) {
  const [collapsed, setCollapsed] = createSignal(false);
  const [peeking, setPeeking] = createSignal(false);
  let reveal: ReturnType<typeof setTimeout> | undefined, conceal: ReturnType<typeof setTimeout> | undefined;
  // The pointer is over the header's window-drag area, where the shell gets no
  // pointer events (macOS owns them for dragging the window).
  let overDragArea = false;
  const cancelReveal = () => {clearTimeout(reveal); reveal = undefined;};
  const cancelConceal = () => {clearTimeout(conceal); conceal = undefined;};
  function scheduleConceal(delay = HIDE_DELAY) {
    cancelConceal();
    conceal = setTimeout(() => {
      conceal = undefined;
      if (!peeking()) return;
      if (options.canHide()) setPeeking(false); else scheduleConceal();
    }, delay);
  }
  return {
    collapsed,
    peeking,
    /** Pins or collapses the sidebar. A peeking sidebar becomes pinned in place. */
    toggle() {
      cancelReveal(); cancelConceal(); overDragArea = false;
      setPeeking(false);
      setCollapsed(!collapsed());
    },
    edgeEnter() {
      if (!collapsed() || peeking() || reveal) return;
      reveal = setTimeout(() => {reveal = undefined; if (collapsed()) {cancelConceal(); setPeeking(true);}}, PEEK_DELAY);
    },
    edgeLeave: cancelReveal,
    panelEnter() {overDragArea = false; cancelConceal();},
    /** `intoDragArea`: the pointer "left" into the header's window-drag area, so it is still over the sidebar. */
    panelLeave(intoDragArea = false) {
      overDragArea = intoDragArea && peeking();
      if (overDragArea) cancelConceal(); else if (peeking()) scheduleConceal();
    },
    /** The pointer showed up elsewhere in the shell, so it has really left. */
    pointerElsewhere() {if (overDragArea) {overDragArea = false; scheduleConceal();}},
    /** Hides a peeking sidebar now, e.g. when the window loses focus. */
    conceal() {cancelReveal(); cancelConceal(); overDragArea = false; setPeeking(false);},
    dispose() {cancelReveal(); cancelConceal();},
  };
}
