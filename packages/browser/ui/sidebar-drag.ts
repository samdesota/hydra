import {createSignal, onCleanup, type Accessor} from 'solid-js';
import type {SidebarMove} from './folder-model';

export type SidebarItem = {id: string; folderId: string | null; kind: 'tab' | 'folder'; depth: number};
export function createSidebarDrag(options: {
  list: () => HTMLElement; line: () => HTMLDivElement; shield: () => HTMLDivElement; items: Accessor<SidebarItem[]>;
  workspace: Accessor<string>; selected: Accessor<string[]>; move: (move: SidebarMove) => Promise<void>;
  report: (error: unknown) => void; preview: (items: SidebarItem[] | null) => void;
}) {
  type Drag = {id: string; ids: string[]; pointerId: number; x: number; y: number; startX: number; startY: number;
    offsetX: number; offsetY: number; workspace: string; original: SidebarItem[]; active: boolean; target?: SidebarMove;
    focus: HTMLElement | null; height: number; centers: number[]};
  let drag: Drag | undefined, ghost: HTMLDivElement | undefined, frame = 0, pending = false, suppressClick = false;
  let workspaceMenu: HTMLElement | undefined;
  const [active, setActive] = createSignal(false);
  const [announcement, setAnnouncement] = createSignal('');
  const root = () => options.list().getRootNode() as ShadowRoot;
  const rows = () => [...options.list().querySelectorAll<HTMLElement>('[data-item-id]')];
  function clearMarks() {options.line().hidden = true; for (const row of root().querySelectorAll('[data-folder-drop], [data-tab-drop-target]')) {
    row.removeAttribute('data-folder-drop'); row.removeAttribute('data-tab-drop-target');
  }}
  function cleanup() {
    const previous = drag; drag = undefined; cancelAnimationFrame(frame); clearMarks();
    if (previous && options.shield().hasPointerCapture(previous.pointerId)) options.shield().releasePointerCapture(previous.pointerId);
    options.shield().hidePopover(); workspaceMenu?.hidePopover(); workspaceMenu = undefined; ghost?.remove(); ghost = undefined; setActive(false); options.preview(null);
    if (previous?.focus?.isConnected) previous.focus.focus({preventScroll: true});
  }
  function cancel() {if (!pending) {cleanup(); setAnnouncement('Reordering cancelled.');}}
  function update() {
    const state = drag;
    if (!state?.active || !ghost) return;
    // Keep the preview below the pointer so it does not cover the insertion line.
    ghost.style.transform = `translate3d(${state.x - state.offsetX}px, ${state.y + 12}px, 0)`;
    clearMarks(); state.target = undefined;
    const contains = (element: HTMLElement) => {const r = element.getBoundingClientRect(); return state.x >= r.left && state.x <= r.right && state.y >= r.top && state.y <= r.bottom;};
    const trigger = root().querySelector<HTMLElement>('.workspace-selector-trigger');
    if (trigger && contains(trigger)) {
      const menu = root().querySelector<HTMLElement>('.workspace-selector-menu');
      if (menu && !menu.matches(':popover-open')) {workspaceMenu = menu; menu.showPopover();}
    }
    const workspace = [...root().querySelectorAll<HTMLElement>('[data-workspace-id]')].find(element => element.dataset.workspaceId !== state.workspace && contains(element));
    if (workspace) {
      workspace.setAttribute('data-tab-drop-target', '');
      state.target = {ids: state.ids, workspaceId: workspace.dataset.workspaceId!, folderId: null, beforeId: null}; return;
    }
    const rect = options.list().getBoundingClientRect();
    if (state.x < rect.left - 24 || state.x > rect.right + 24 || state.y < rect.top - 24 || state.y > rect.bottom + 24) return;
    if (state.original.every(item => item.kind === 'tab' && !item.folderId) && state.ids.length === 1) {
      const center = state.y - state.offsetY + state.height / 2 - rect.top + options.list().scrollTop;
      let index = 0;
      for (let i = 1; i < state.centers.length; i++) if (center > (state.centers[i - 1] + state.centers[i]) / 2) index = i;
      const next = state.original.filter(item => item.id !== state.id);
      next.splice(index, 0, state.original.find(item => item.id === state.id)!);
      state.target = {ids: state.ids, workspaceId: state.workspace, folderId: null, beforeId: next[index + 1]?.id ?? null};
      options.preview(next); return;
    }
    const elements = rows();
    const hit = elements.find(row => {
      const r = row.getBoundingClientRect();
      return state.x >= r.left && state.x <= r.right && state.y >= r.top - 3 && state.y < r.top + 2;
    }) ?? elements.find(contains);
    const item = state.original.find(item => item.id === hit?.dataset.itemId);
    let folderId: string | null = null, beforeId: string | null = null;
    if (item && !state.ids.includes(item.id)) {
      const r = hit!.getBoundingClientRect();
      if (item.kind === 'folder' && state.y > r.top + 8 && state.y < r.bottom - 8) {
        folderId = item.id; hit!.setAttribute('data-folder-drop', '');
      } else {
        folderId = item.folderId;
        const siblings = state.original.filter(row => row.folderId === folderId && !state.ids.includes(row.id));
        const target = item;
        const index = siblings.findIndex(row => row.id === target?.id);
        beforeId = state.y < r.top + r.height / 2 ? target?.id ?? null : siblings[index + 1]?.id ?? null;
      }
    } else if (item) {
      folderId = item.folderId;
      const siblings = state.original.filter(row => row.folderId === folderId);
      beforeId = siblings.slice(siblings.findIndex(row => row.id === item.id) + 1).find(row => !state.ids.includes(row.id))?.id ?? null;
    }
    // Reject a drop into the dragged folder or any of its visible descendants.
    let ancestor = folderId;
    const seen = new Set<string>();
    while (ancestor && !seen.has(ancestor)) {
      if (state.ids.includes(ancestor)) {clearMarks(); return;}
      seen.add(ancestor); ancestor = state.original.find(row => row.id === ancestor)?.folderId ?? null;
    }
    state.target = {ids: state.ids, workspaceId: state.workspace, folderId, beforeId};
    if (!hit?.hasAttribute('data-folder-drop')) showInsertion(state.original, folderId, beforeId);
  }
  function showInsertion(items: SidebarItem[], folderId: string | null, beforeId: string | null) {
    const elements = rows(), parent = items.find(item => item.id === folderId);
    const depth = parent ? parent.depth + 1 : 0;
    let target = beforeId ? elements.find(row => row.dataset.itemId === beforeId) : undefined;
    let top: number;
    if (target) top = target.offsetTop - 2;
    else {
      // The append line follows all visible descendants of the destination.
      const start = folderId ? items.findIndex(item => item.id === folderId) : -1;
      let end = start;
      for (let i = start + 1; i < items.length; i++) {
        if (folderId && items[i].depth < depth) break;
        end = i;
      }
      target = elements.find(row => row.dataset.itemId === items[end]?.id);
      top = target ? target.offsetTop + target.offsetHeight + 1 : 1;
    }
    const line = options.line();
    line.style.top = `${top}px`; line.style.left = `${depth * 12}px`; line.hidden = false;
  }
  function tick() {
    if (!drag?.active) return;
    const rect = options.list().getBoundingClientRect();
    if (drag.x >= rect.left && drag.x <= rect.right) {
      if (drag.y < rect.top + 40) options.list().scrollTop -= 9;
      else if (drag.y > rect.bottom - 40) options.list().scrollTop += 9;
    }
    update(); frame = requestAnimationFrame(tick);
  }
  function start(event: PointerEvent, item: SidebarItem) {
    suppressClick = false;
    if (event.button !== 0 || !event.isPrimary || drag || pending || event.shiftKey || event.metaKey || event.ctrlKey
      || (event.target as Element).closest('input, .tab-close, .folder-close')) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const selected = options.selected();
    let parent = item.folderId, covered = selected.includes(item.id);
    while (parent) {
      if (selected.includes(parent)) covered = true;
      parent = options.items().find(row => row.id === parent)?.folderId ?? null;
    }
    drag = {id: item.id, ids: covered ? selected : [item.id], pointerId: event.pointerId,
      x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY,
      offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top,
      height: rect.height, centers: rows().map(row => row.offsetTop + row.offsetHeight / 2),
      workspace: options.workspace(), original: [...options.items()], active: false, focus: root().activeElement as HTMLElement | null};
  }
  function move(event: PointerEvent) {
    if (!drag || pending || drag.pointerId !== event.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    if (!drag.active) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 5) return;
      const source = rows().find(row => row.dataset.itemId === drag!.id)!;
      ghost = document.createElement('div'); ghost.className = 'tab-drag-preview'; ghost.style.width = `${source.getBoundingClientRect().width}px`;
      const clone = source.cloneNode(true) as HTMLElement; clone.removeAttribute('data-item-id'); clone.removeAttribute('data-tab-id');
      clone.classList.add('tab-drag-lift'); ghost.append(clone);
      if (drag.ids.length > 1) {const count = document.createElement('span'); count.className = 'folder-drag-count'; count.textContent = `${drag.ids.length} items`; ghost.append(count);}
      options.shield().append(ghost); options.shield().showPopover(); options.shield().setPointerCapture(event.pointerId);
      drag.active = true; suppressClick = true; setActive(true); frame = requestAnimationFrame(tick);
    }
    event.preventDefault(); update();
  }
  async function finish(event: PointerEvent) {
    setTimeout(() => {suppressClick = false;}, 0);
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {drag = undefined; return;}
    drag.x = event.clientX; drag.y = event.clientY; update();
    const target = drag.target;
    if (!target) {cancel(); return;}
    pending = true; cancelAnimationFrame(frame);
    try {await options.move(target); setAnnouncement('Sidebar items moved.');}
    catch (error) {options.report(error); setAnnouncement('Could not save the move. Original order restored.');}
    finally {pending = false; cleanup();}
  }
  const key = (event: KeyboardEvent) => {if (event.key === 'Escape' && drag?.active) {event.preventDefault(); event.stopPropagation(); cancel();}};
  window.addEventListener('pointermove', move, {passive: false}); window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', cancel); window.addEventListener('blur', cancel); window.addEventListener('keydown', key, true);
  onCleanup(() => {cleanup(); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', cancel); window.removeEventListener('blur', cancel); window.removeEventListener('keydown', key, true);});
  return {start, active, announcement, cancel, suppress: () => suppressClick,
    invalidate: (workspace: string, items: SidebarItem[]) => {if (drag && (workspace !== drag.workspace
      || items.map(item => `${item.id}:${item.folderId}`).join() !== drag.original.map(item => `${item.id}:${item.folderId}`).join())) cancel();}};
}
