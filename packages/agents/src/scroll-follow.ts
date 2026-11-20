// Keeps a conversation's scroll position under the reader's control while an
// agent streams. A new turn follows its output only until a short stretch of
// the response is visible, then the view holds so the reader can start at the
// top. Reaching the bottom never re-attaches; the reader jumps there on request.
export interface ScrollFollower {
  /** Content changed: keep up with it while following, and report whether more lies below. */
  follow(): void;
  /**
   * Follow a new turn's output until `generated()` (the response's height in
   * pixels) reaches the limit, then stop with that much of it in view.
   */
  followTurn(generated: () => number | undefined): void;
  /** Scroll to the bottom once without following. */
  toBottom(): void;
  /** Whether new output currently moves the view. */
  following(): boolean;
  dispose(): void;
}

const upKeys = new Set(['ArrowUp', 'PageUp', 'Home']);
const editable = (target: EventTarget | null) =>
  !!(target as Element | null)?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])');

export function scrollFollower(root: HTMLElement, options: {threshold?: number; limit?: number; moreBelow?: (more: boolean) => void} = {}): ScrollFollower {
  const threshold = options.threshold ?? 8, limit = options.limit ?? 300;
  // An opened conversation shows its latest output, and keeps it in view while
  // the page settles, until the reader scrolls up or a new turn starts.
  let pinned = true, frame = 0, more: boolean | undefined;
  let turn: (() => number | undefined) | undefined;
  const maxTop = () => root.scrollHeight - root.clientHeight;
  const report = () => {
    const next = maxTop() - root.scrollTop > threshold;
    if (next !== more) {more = next; options.moreBelow?.(next);}
  };
  const release = () => {pinned = false; turn = undefined;};
  function run() {
    frame = 0;
    if (turn) {
      const generated = turn();
      if (generated === undefined) root.scrollTop = maxTop();
      else if (generated < limit) root.scrollTop = maxTop();
      else {
        // Stop where exactly `limit` of the response is in view, even when a
        // large chunk arrived since the last frame.
        root.scrollTop = Math.max(root.scrollTop, maxTop() - (generated - limit));
        turn = undefined;
      }
    } else if (pinned) root.scrollTop = maxTop();
    report();
  }
  const schedule = () => {if (!frame) frame = requestAnimationFrame(run);};
  let last = root.scrollTop;
  function onScroll() {
    const top = root.scrollTop;
    // Moving up releases, unless the content shrank and clamped the view to its end.
    if (top < last - 1 && top < maxTop() - 1) release();
    last = top;
    report();
  }
  const onWheel = (event: WheelEvent) => {if (event.deltaY < 0) release();};
  let touchY: number | undefined;
  const onTouchStart = (event: TouchEvent) => {touchY = event.touches[0]?.clientY;};
  // A finger moving down drags the content down, revealing earlier output.
  const onTouchMove = (event: TouchEvent) => {
    const y = event.touches[0]?.clientY;
    if (touchY !== undefined && y !== undefined && y > touchY) release();
    touchY = y;
  };
  const onKey = (event: KeyboardEvent) => {
    if (editable(event.target)) return;
    if (upKeys.has(event.key) || (event.key === ' ' && event.shiftKey)) release();
  };
  root.addEventListener('scroll', onScroll, {passive: true});
  root.addEventListener('wheel', onWheel, {passive: true});
  root.addEventListener('touchstart', onTouchStart, {passive: true});
  root.addEventListener('touchmove', onTouchMove, {passive: true});
  root.addEventListener('keydown', onKey);
  return {
    follow: schedule,
    followTurn(generated) {pinned = false; turn = generated; schedule();},
    toBottom() {release(); root.scrollTop = maxTop(); last = root.scrollTop; report();},
    following: () => pinned || !!turn,
    dispose() {
      if (frame) cancelAnimationFrame(frame);
      root.removeEventListener('scroll', onScroll);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('touchstart', onTouchStart);
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('keydown', onKey);
    },
  };
}
