import type {EditorView, NodeViewConstructor} from 'prosemirror-view';
import {clampImageWidth, imageSource, parseImageSource, type ImageResolver} from './markdown-image';
import {pointerDrag} from './pointer-drag';

// Choose the boundary between top-level blocks nearest the pointer, so a dropped
// image always becomes its own row instead of splitting a list or table.
export function dropPosition(view: EditorView, x: number, y: number) {
  const {doc} = view.state, found = view.posAtCoords({left: x, top: y});
  if (!found) return doc.content.size;
  const $pos = doc.resolve(found.pos);
  if (!$pos.depth) return $pos.pos;
  const block = view.nodeDOM($pos.before(1)) as HTMLElement | null, rect = block?.getBoundingClientRect();
  return rect && y < rect.top + rect.height / 2 ? $pos.before(1) : $pos.after(1);
}

export function imageView(resolve: ImageResolver): NodeViewConstructor {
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
      stopEvent: event => handle.contains(event.target as Node),
      ignoreMutation: () => true,
      destroy() {loaded = undefined; cancelDrag?.();},
    };
  };
}
