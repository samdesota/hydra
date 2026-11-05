import {createEffect, onCleanup, onMount} from 'solid-js';
import {doubleTapGesture} from './double-tap';
import type {Viewport} from './viewport';
import {trackpadGesture, type TrackpadFrame} from './trackpad-gesture';

export function nativeTrackpad(viewport: () => HTMLElement, enabled: () => boolean,
  read: () => Viewport, write: (view: Viewport) => void, setActive: (active: boolean) => void) {
  const gesture = trackpadGesture();
  const doubleTap = doubleTapGesture();
  let suppressUntil = 0;
  let activated = false;
  let renderFrame = 0;
  let pending: Viewport | undefined;
  const cancel = () => {cancelAnimationFrame(renderFrame); renderFrame = 0; pending = undefined;};
  const flush = () => {const next = pending; cancel(); if (next) write(next);};
  const schedule = (next: Viewport) => {
    pending = next;
    if (!renderFrame) renderFrame = requestAnimationFrame(flush);
  };
  const activate = (value: boolean) => {activated = value; setActive(value);};
  const reset = () => {cancel(); gesture.reset(); doubleTap.reset(); activate(false);};
  createEffect(() => {if (!enabled()) reset();});
  onMount(() => {
    const listener = (event: Event) => {
      const frame = (event as CustomEvent<TrackpadFrame>).detail;
      const rect = viewport().getBoundingClientRect();
      if (!enabled() || document.hidden) {
        if (gesture.tracking) {suppressUntil = performance.now() + 200;}
        reset(); return;
      }
      if (!gesture.tracking && (frame.anchor.x < rect.left || frame.anchor.x > rect.right || frame.anchor.y < rect.top || frame.anchor.y > rect.bottom)) {reset(); return;}
      const active = doubleTap.update(frame);
      activate(active);
      if ((!frame.command && !active) || frame.cancelled || frame.touches.length !== 2) {
        if (gesture.tracking) suppressUntil = performance.now() + 200;
        // Preserve the final movement on a normal lift; interruptions discard it.
        if (!frame.cancelled && frame.touches.length < 2) flush(); else cancel();
        gesture.reset(); return;
      }
      // A replacement contact must rebase on the latest result, even before paint.
      const next = gesture.update({...frame, command: frame.command || active, anchor: {x: frame.anchor.x - rect.left, y: frame.anchor.y - rect.top}}, pending ?? read());
      if (!next) {reset(); return;}
      schedule(next);
    };
    const abort = () => {reset(); suppressUntil = 0;};
    const release = (event: KeyboardEvent) => {if (event.key === 'Meta' && !activated) abort();};
    const nativeRelease = (event: Event) => {if ((event as CustomEvent).detail === false && !activated) abort();};
    const visibility = () => {if (document.hidden) abort();};
    window.addEventListener('hydra-trackpad', listener);
    window.addEventListener('hydra-command-state', nativeRelease);
    window.addEventListener('blur', abort);
    window.addEventListener('keyup', release, true);
    document.addEventListener('visibilitychange', visibility);
    onCleanup(() => {
      window.removeEventListener('hydra-trackpad', listener);
      window.removeEventListener('hydra-command-state', nativeRelease);
      window.removeEventListener('blur', abort);
      window.removeEventListener('keyup', release, true);
      document.removeEventListener('visibilitychange', visibility);
      reset();
    });
  });
  // AppKit also emits wheel/pinch events for these touches. Do not apply them
  // twice, including momentum and the final pinch event after fingers lift.
  return (_event: WheelEvent) => {
    if (!enabled()) {reset(); suppressUntil = 0; return false;}
    if (gesture.tracking) return gesture.wheel();
    if (performance.now() < suppressUntil) {suppressUntil = performance.now() + 200; return true;}
    return false;
  };
}
