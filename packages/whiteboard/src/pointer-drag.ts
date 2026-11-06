// A top-layer shield keeps a drag in this document when the pointer crosses an
// interactive code iframe or Hydra's native embedded page surfaces.
export function pointerDrag(event: PointerEvent, options: {
  target?: HTMLElement; cursor: 'grabbing' | 'nwse-resize' | 'ns-resize' | 'crosshair'; move(event: PointerEvent): void; finish(commit: boolean): void;
}) {
  const target = options.target || event.currentTarget as HTMLElement;
  const document = target.ownerDocument;
  const shield = document.createElement('div');
  shield.setAttribute('popover', 'manual');
  shield.tabIndex = -1;
  shield.setAttribute('aria-label', 'Dragging card or canvas');
  shield.style.cssText = `position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;outline:none;background:transparent;pointer-events:auto;touch-action:none;user-select:none;cursor:${options.cursor}`;
  target.closest('.wb')!.append(shield);
  let ended = false;
  const finish = (commit: boolean) => {
    if (ended) return;
    ended = true;
    document.removeEventListener('keydown', key, true);
    document.defaultView?.removeEventListener('blur', cancel);
    if (shield.hasPointerCapture(event.pointerId)) shield.releasePointerCapture(event.pointerId);
    shield.hidePopover(); shield.remove(); target.focus({preventScroll: true}); options.finish(commit);
  };
  const cancel = () => finish(false);
  const key = (e: KeyboardEvent) => {if (e.key === 'Escape') {e.preventDefault(); e.stopPropagation(); cancel();}};
  shield.addEventListener('pointermove', e => {if (e.pointerId === event.pointerId) options.move(e);});
  shield.addEventListener('pointerup', e => {if (e.pointerId === event.pointerId) finish(true);});
  shield.addEventListener('pointercancel', cancel);
  shield.addEventListener('lostpointercapture', cancel);
  document.addEventListener('keydown', key, true);
  document.defaultView?.addEventListener('blur', cancel);
  shield.showPopover(); shield.focus({preventScroll: true}); shield.setPointerCapture(event.pointerId);
  return cancel;
}
