import {TextSelection} from 'prosemirror-state';
import type {EditorView} from 'prosemirror-view';
import {changeColumn, type ColumnAction} from './markdown-table';

// Keep hover controls outside ProseMirror's editable DOM and saved Markdown.
export function tableColumnButtons(view: EditorView, host: HTMLElement) {
  const overlay = document.createElement('div');
  overlay.className = 'wb-column-controls';
  overlay.hidden = true;
  let header: HTMLTableCellElement | undefined;
  let action: ColumnAction = 'after';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'wb-column-add';
  button.addEventListener('pointerdown', event => {event.preventDefault(); event.stopPropagation();});
  button.addEventListener('click', event => {
    event.preventDefault(); event.stopPropagation();
    if (!header || !view.dom.contains(header)) return;
    const position = view.posAtDOM(header, 0);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
    changeColumn(action)(view.state, view.dispatch);
    hide();
    view.focus();
  });
  overlay.append(button);
  host.append(overlay);
  function hide() {overlay.hidden = true; header = undefined;}
  function hover(event: PointerEvent) {
    const target = event.target as HTMLElement;
    if (overlay.contains(target)) return;
    const cell = target.closest<HTMLTableCellElement>('th');
    if (!cell || !view.dom.contains(cell)) {hide(); return;}
    header = cell;
    const rect = cell.getBoundingClientRect(), bounds = host.getBoundingClientRect();
    const scale = bounds.width / host.offsetWidth;
    overlay.hidden = false;
    action = event.clientX < (rect.left + rect.right) / 2 ? 'before' : 'after';
    button.title = `Add column ${action}`;
    button.setAttribute('aria-label', `Add column ${action} column ${cell.cellIndex + 1}`);
    button.style.left = `${((action === 'before' ? rect.left : rect.right) - bounds.left) / scale}px`;
    button.style.top = `${(rect.top - bounds.top) / scale}px`;
  }
  const scroller = host.closest('.wb-card-content');
  host.addEventListener('pointermove', hover);
  host.addEventListener('pointerleave', hide);
  scroller?.addEventListener('scroll', hide);
  window.addEventListener('resize', hide);
  return () => {
    host.removeEventListener('pointermove', hover);
    host.removeEventListener('pointerleave', hide);
    scroller?.removeEventListener('scroll', hide);
    window.removeEventListener('resize', hide);
    overlay.remove();
  };
}
