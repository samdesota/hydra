import {Index, createSignal, onCleanup} from 'solid-js';
import {paneOffsets, resizePanes} from './pane-sizes';

/** Draggable dividers between split panes. Widths are fractions of the area right of the sidebar. */
export function PaneResizer(props: {host: HTMLElement; fractions: number[]; resize: (fractions: number[]) => void}) {
  const [dragging, setDragging] = createSignal<number>();
  let shield!: HTMLDivElement;
  let drag: {id: number; x: number; divider: number; start: number[]; total: number} | undefined;
  const contentWidth = () => props.host.clientWidth - (parseFloat(getComputedStyle(props.host).getPropertyValue('--hydra-sidebar')) || 0);

  function finish(commit: boolean) {
    if (!drag) return;
    const {id, start} = drag;
    drag = undefined;
    setDragging(undefined);
    if (shield.hasPointerCapture(id)) shield.releasePointerCapture(id);
    shield.hidePopover();
    shield.blur();
    if (!commit) props.resize(start);
  }
  const cancel = () => finish(false);
  window.addEventListener('blur', cancel);
  onCleanup(() => { cancel(); window.removeEventListener('blur', cancel); });

  return <>
    {/* The top layer intercepts input above Chromium's embedded tab surfaces while dragging. */}
    <div ref={shield} class="pane-resize-shield" popover="manual"
      onPointerMove={event => {
        if (drag?.id === event.pointerId) props.resize(resizePanes(drag.start, drag.divider, event.clientX - drag.x, drag.total));
      }}
      onPointerUp={event => { if (drag?.id === event.pointerId) finish(true); }}
      onPointerCancel={event => { if (drag?.id === event.pointerId) cancel(); }}
      onLostPointerCapture={cancel}
      // The invisible shield holds focus while dragging so Escape cancels without leaving the handle highlighted afterwards.
      tabIndex={-1} onKeyDown={event => { if (event.key === 'Escape' && drag) { event.preventDefault(); cancel(); } }}/>
    <Index each={paneOffsets(props.fractions).slice(1)}>{(offset, i) =>
      <div class="pane-resizer" classList={{dragging: dragging() === i}} data-divider={i}
        style={{left: `calc(var(--hydra-sidebar) + (100% - var(--hydra-sidebar)) * ${offset()})`}}
        role="separator" aria-label="Pane width" aria-orientation="vertical" tabIndex={0}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(offset() * 100)}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary || drag) return;
          event.preventDefault();
          shield.showPopover();
          shield.setPointerCapture(event.pointerId);
          shield.focus({preventScroll: true});
          drag = {id: event.pointerId, x: event.clientX, divider: i, start: props.fractions, total: contentWidth()};
          setDragging(i);
        }}
        onKeyDown={event => {
          if (drag || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.preventDefault();
          props.resize(resizePanes(props.fractions, i, event.key === 'ArrowLeft' ? -20 : 20, contentWidth()));
        }}/>}
    </Index>
  </>;
}
