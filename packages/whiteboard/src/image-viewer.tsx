import {createSignal, onCleanup, onMount} from 'solid-js';
import {pointerDrag} from './pointer-drag';

export function ImageViewer(props: {src: string; alt: string; onClose: () => void}) {
  const [zoom, setZoom] = createSignal(1);
  const [pan, setPan] = createSignal({x: 0, y: 0});
  let viewer!: HTMLDivElement;
  let close!: HTMLButtonElement;
  let cancel: (() => void) | undefined;
  onMount(() => close.focus());
  onCleanup(() => cancel?.());
  function zoomTo(value: number, x = 0, y = 0) {
    const next = Math.max(.25, Math.min(16, value)), factor = next / zoom();
    setPan({x: x - (x - pan().x) * factor, y: y - (y - pan().y) * factor}); setZoom(next);
  }
  return <div ref={viewer} class="wb-image-viewer" role="dialog" aria-modal="true" aria-label="Expanded image"
    onKeyDown={event => {
      if (event.key === 'Escape') {event.preventDefault(); props.onClose();}
      if (event.key === 'Tab') {
        const buttons = [...viewer.querySelectorAll('button')];
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        event.preventDefault(); buttons[index < 0 ? (event.shiftKey ? buttons.length - 1 : 0) : (index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
      }
    }}>
    <div class="wb-image-viewer-canvas" tabindex="0" aria-label="Pan image" on:pointerdown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); cancel?.(); const origin = pan(), x = event.clientX, y = event.clientY;
      cancel = pointerDrag(event, {cursor: 'grabbing', move: next => setPan({x: origin.x + next.clientX - x, y: origin.y + next.clientY - y}), finish: commit => {if (!commit) setPan(origin);}});
    }} on:wheel={event => {
      event.preventDefault(); event.stopPropagation();
      if (event.ctrlKey || event.metaKey) {const rect = viewer.getBoundingClientRect(); zoomTo(zoom() * Math.exp(-event.deltaY * .01), event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);}
      else setPan({x: pan().x - event.deltaX, y: pan().y - event.deltaY});
    }} onDblClick={() => {setZoom(1); setPan({x: 0, y: 0});}}>
      <img src={props.src} alt={props.alt} draggable={false} style={{transform: `translate(${pan().x}px, ${pan().y}px) scale(${zoom()})`}}/>
    </div>
    <div class="wb-image-viewer-controls">
      <button aria-label="Zoom image out" onClick={() => zoomTo(zoom() / 1.25)}>−</button>
      <button aria-label="Fit image" onClick={() => {setZoom(1); setPan({x: 0, y: 0});}}>Fit · {Math.round(zoom() * 100)}%</button>
      <button aria-label="Zoom image in" onClick={() => zoomTo(zoom() * 1.25)}>＋</button>
      <button ref={close} aria-label="Close expanded image" onClick={props.onClose}>×</button>
    </div>
  </div>;
}
