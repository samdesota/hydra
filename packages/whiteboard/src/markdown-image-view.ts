import {NodeSelection} from 'prosemirror-state';
import {closeHistory} from 'prosemirror-history';
import {deleteImageRow} from './markdown-insert';
import type {MarkdownImage} from './markdown-image';
import type {EditorView, NodeViewConstructor} from 'prosemirror-view';
import {clampImageWidth, imageSource, parseImageSource, type ImageResolver} from './markdown-image';
import {pointerDrag} from './pointer-drag';

// Choose the boundary between top-level blocks nearest the pointer, so a dropped
// image always becomes its own row instead of splitting a list or table.
export function dropPosition(view: EditorView, _x: number, y: number) {
  // Geometry also works beneath the card-drag shield, where posAtCoords cannot
  // hit the editor. Client rectangles already include canvas zoom and scrolling.
  let position = view.state.doc.content.size;
  view.state.doc.forEach((_node, offset) => {
    if (position !== view.state.doc.content.size) return;
    const block = view.nodeDOM(offset) as HTMLElement | null, rect = block?.getBoundingClientRect();
    if (rect && y < rect.top + rect.height / 2) position = offset;
  });
  return position;
}

export type ImageDrag = (event: PointerEvent, image: MarkdownImage, remove: () => void) => void;

export function imageView(resolve: ImageResolver, onDrag?: ImageDrag): NodeViewConstructor {
  return (initial, view, getPos) => {
    let node = initial, loaded: string | undefined, cancelDrag: (() => void) | undefined;
    const dom = document.createElement('span'), image = document.createElement('img');
    const missing = document.createElement('span'), handle = document.createElement('button');
    dom.className = 'wb-markdown-image';
    image.draggable = false;
    missing.className = 'wb-markdown-image-missing';
    handle.className = 'wb-markdown-image-resize';
    handle.type = 'button'; handle.tabIndex = 0; handle.title = 'Resize image';
    handle.setAttribute('aria-label', 'Resize image');
    const fail = () => {
      image.remove(); handle.remove();
      missing.textContent = `${node.attrs.alt || 'Image'} (image unavailable)`;
      dom.append(missing);
    };
    function render() {
      const source = parseImageSource(node.attrs.src);
      dom.style.width = `${source?.width ?? 100}%`;
      image.alt = node.attrs.alt || '';
      if (!source) {loaded = undefined; fail(); return;}
      if (source.assetId === loaded) return;
      const assetId = loaded = source.assetId;
      void resolve(assetId).then(data => {
        if (loaded !== assetId) return;
        if (!data) {fail(); return;}
        missing.remove(); image.src = data; dom.append(image, handle);
      });
    }
    function commit(width: number) {
      const source = parseImageSource(node.attrs.src), pos = getPos();
      if (source && pos !== undefined) view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, {...node.attrs, src: imageSource(source.assetId, width)}));
    }
    image.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !onDrag) return;
      event.preventDefault(); event.stopPropagation();
      const pos = getPos();
      if (pos === undefined) return;
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
      view.focus();
      const start = {x: event.clientX, y: event.clientY};
      const clear = () => {
        image.removeEventListener('pointermove', move);
        image.removeEventListener('pointerup', clear);
        image.removeEventListener('pointercancel', clear);
        if (image.hasPointerCapture(event.pointerId)) image.releasePointerCapture(event.pointerId);
        cancelDrag = undefined;
      };
      const move = (next: PointerEvent) => {
        if (Math.hypot(next.clientX - start.x, next.clientY - start.y) < 4) return;
        clear();
        const source = parseImageSource(node.attrs.src);
        if (!source) return;
        onDrag(next, {...source, alt: node.attrs.alt || ''}, () => {
          const current = getPos();
          if (current === undefined) return;
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, current)));
          if (!deleteImageRow(view.state, tr => view.dispatch(closeHistory(tr)))) view.dispatch(closeHistory(view.state.tr).deleteSelection());
        });
      };
      image.setPointerCapture(event.pointerId);
      image.addEventListener('pointermove', move);
      image.addEventListener('pointerup', clear);
      image.addEventListener('pointercancel', clear);
      cancelDrag = clear;
    });
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      // Keep the gesture away from card dragging and board panning.
      event.preventDefault(); event.stopPropagation();
      const start = dom.getBoundingClientRect(), row = dom.parentElement!.getBoundingClientRect().width, top = event.clientY;
      let width: number | undefined;
      // The bar follows the image's bottom edge, so vertical movement sets its height.
      // All values are screen pixels, so board zoom cancels out of the percentage.
      // Finishing focuses the target; the editor keeps the bar hover-only afterwards.
      cancelDrag = pointerDrag(event, {target: view.dom as HTMLElement, cursor: 'ns-resize', move: next => {
        width = clampImageWidth((start.width + (next.clientY - top) * start.width / start.height) / row * 100);
        dom.style.width = `${width}%`;
      }, finish: done => {
        cancelDrag = undefined;
        if (done && width !== undefined) commit(width); else render();
      }});
    });
    handle.addEventListener('keydown', event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault(); event.stopPropagation();
      commit((parseImageSource(node.attrs.src)?.width ?? 100) + (event.key === 'ArrowDown' ? 5 : -5));
    });
    render();
    return {dom,
      update(next) {if (next.type !== node.type) return false; node = next; render(); return true;},
      stopEvent: event => handle.contains(event.target as Node) || (!!onDrag && event.type.startsWith('pointer') && event.target === image),
      ignoreMutation: () => true,
      destroy() {loaded = undefined; cancelDrag?.();},
    };
  };
}
