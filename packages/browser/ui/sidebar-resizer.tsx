import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import {DEFAULT_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH} from './model';

// --hydra-sidebar-width is the sidebar's own width; --hydra-sidebar is the space
// content leaves for it, which is zero while the sidebar is collapsed.
export function SidebarResizer(props: {host: HTMLElement; initialWidth?: number; collapsed?: boolean; save: (width: number) => void}) {
  // Read the profile default once. Other windows' saves must not move this sidebar.
  const [preferredWidth, setPreferredWidth] = createSignal(props.initialWidth ?? DEFAULT_SIDEBAR_WIDTH);
  const [availableWidth, setAvailableWidth] = createSignal(props.host.clientWidth);
  const [dragging, setDragging] = createSignal(false);
  const maximum = createMemo(() => Math.max(0, Math.floor(Math.min(MAX_SIDEBAR_WIDTH,
    availableWidth() - Math.min(320, availableWidth() / 2) - 8))));
  const minimum = () => Math.min(MIN_SIDEBAR_WIDTH, maximum());
  const clamp = (value: number) => Math.round(Math.max(minimum(), Math.min(maximum(), value)));
  const width = createMemo(() => clamp(preferredWidth()));
  let handle!: HTMLDivElement;
  let shield!: HTMLDivElement;
  let drag: {id: number; x: number; width: number; previous: number} | undefined;

  createEffect(() => props.host.style.setProperty('--hydra-sidebar-width', `${width()}px`));
  createEffect(() => props.host.style.setProperty('--hydra-sidebar', props.collapsed ? '0px' : `${width()}px`));
  const observer = new ResizeObserver(() => setAvailableWidth(props.host.clientWidth));
  observer.observe(props.host);

  function finish(commit: boolean) {
    if (!drag) return;
    const previous = drag.previous;
    const pointerId = drag.id;
    drag = undefined;
    setDragging(false);
    if (shield.hasPointerCapture(pointerId)) shield.releasePointerCapture(pointerId);
    shield.hidePopover();
    if (!commit) setPreferredWidth(previous);
    else if (preferredWidth() !== previous) {
      props.save(Math.max(MIN_SIDEBAR_WIDTH, width()));
    }
  }
  const cancel = () => finish(false);
  window.addEventListener('blur', cancel);
  onCleanup(() => {
    cancel();
    observer.disconnect();
    window.removeEventListener('blur', cancel);
    props.host.style.removeProperty('--hydra-sidebar');
    props.host.style.removeProperty('--hydra-sidebar-width');
  });

  return <>
    {/* The top layer intercepts input above Chromium's embedded tab surfaces. */}
    <div ref={shield} class="sidebar-resize-shield" popover="manual"
      onPointerMove={event => {
        if (drag?.id === event.pointerId) setPreferredWidth(clamp(drag.width + event.clientX - drag.x));
      }}
      onPointerUp={event => { if (drag?.id === event.pointerId) finish(true); }}
      onPointerCancel={event => { if (drag?.id === event.pointerId) cancel(); }}
      onLostPointerCapture={cancel}/>
    <div ref={handle} class="sidebar-resizer" classList={{dragging: dragging()}}
      role="separator" aria-label="Sidebar width" aria-orientation="vertical" aria-controls="hydra-sidebar"
      aria-valuemin={minimum()} aria-valuemax={maximum()} aria-valuenow={width()} tabIndex={0}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || drag) return;
        event.preventDefault();
        handle.focus({preventScroll: true});
        shield.showPopover();
        shield.setPointerCapture(event.pointerId);
        drag = {id: event.pointerId, x: event.clientX, width: width(), previous: preferredWidth()};
        setDragging(true);
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && drag) { event.preventDefault(); cancel(); return; }
        if (drag || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = clamp(event.key === 'Home' ? minimum() : event.key === 'End' ? maximum()
          : width() + (event.key === 'ArrowLeft' ? -10 : 10));
        if (next === width()) return;
        setPreferredWidth(next);
        props.save(Math.max(MIN_SIDEBAR_WIDTH, next));
      }}/>
  </>;
}
