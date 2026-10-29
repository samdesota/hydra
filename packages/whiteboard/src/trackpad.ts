import {onCleanup, onMount} from 'solid-js';
import type {Viewport} from './viewport';
import {trackpadGesture, type TrackpadFrame} from './trackpad-gesture';

export function nativeTrackpad(viewport: () => HTMLElement, enabled: () => boolean,
  read: () => Viewport, write: (view: Viewport) => void) {
  const gesture = trackpadGesture();
  let suppressUntil = 0;
  const reset = () => gesture.reset();
  onMount(() => {
    const listener = (event: Event) => {
      const frame = (event as CustomEvent<TrackpadFrame>).detail;
      const rect = viewport().getBoundingClientRect();
      if (!enabled() || document.hidden || !frame.command || frame.cancelled || frame.touches.length !== 2) {
        if (gesture.tracking) {suppressUntil = performance.now() + 200;}
        reset(); return;
      }
      if (!gesture.tracking && (frame.anchor.x < rect.left || frame.anchor.x > rect.right || frame.anchor.y < rect.top || frame.anchor.y > rect.bottom)) return;
      const next = gesture.update({...frame, anchor: {x: frame.anchor.x - rect.left, y: frame.anchor.y - rect.top}}, read());
      if (!next) {reset(); return;}
      write(next);
    };
    const abort = () => {reset(); suppressUntil = 0;};
    const release = (event: KeyboardEvent) => {if (event.key === 'Meta') abort();};
    const nativeRelease = (event: Event) => {if ((event as CustomEvent).detail === false) abort();};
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
