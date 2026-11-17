import {createEffect, on, onCleanup, onMount} from 'solid-js';
import {gestureOwner} from './gesture-owner';
import type {Viewport} from './viewport';
import {coastStep, trackpadGesture, type TrackpadFrame} from './trackpad-gesture';
import type {TrackpadFingers} from './trackpad-mode';

// Pixels per millisecond. Below this a release stays put and a coast ends.
const minCoastSpeed = .05;

export function nativeTrackpad(viewport: () => HTMLElement, enabled: () => boolean,
  read: () => Viewport, write: (view: Viewport) => void, setActive: (active: boolean) => void, background: (point: {x: number; y: number}) => boolean,
  fingers: () => TrackpadFingers = () => 2) {
  const gesture = trackpadGesture();
  const owner = gestureOwner();
  let wheelOwner: boolean | undefined;
  let wheelIdle: ReturnType<typeof setTimeout> | undefined;
  const resetWheel = () => {clearTimeout(wheelIdle); wheelOwner = undefined;};
  let rawContacts = false;
  let suppressUntil = 0;
  // In three-finger mode, the end of a raw contact and the wheel stream that
  // follows it (momentum) belong to page content, never the board.
  let contentWheelUntil = 0;
  let activated = false;
  let renderFrame = 0;
  let pending: Viewport | undefined;
  const cancel = () => {cancelAnimationFrame(renderFrame); renderFrame = 0; pending = undefined;};
  const flush = () => {const next = pending; cancel(); if (next) write(next);};
  const schedule = (next: Viewport) => {
    pending = next;
    if (!renderFrame) renderFrame = requestAnimationFrame(flush);
  };
  let coastFrame = 0;
  const stopCoast = () => {cancelAnimationFrame(coastFrame); coastFrame = 0;};
  const coast = (start: {x: number; y: number}) => {
    if (Math.hypot(start.x, start.y) < minCoastSpeed) return;
    let velocity = start, last = performance.now();
    const step = (now: number) => {
      const next = coastStep(velocity, Math.max(0, now - last));
      const view = read();
      last = now; velocity = next.velocity;
      write({zoom: view.zoom, pan: {x: view.pan.x + next.travel.x, y: view.pan.y + next.travel.y}});
      coastFrame = Math.hypot(velocity.x, velocity.y) < minCoastSpeed ? 0 : requestAnimationFrame(step);
    };
    coastFrame = requestAnimationFrame(step);
  };
  const activate = (value: boolean) => {activated = value; setActive(value);};
  const reset = () => {cancel(); stopCoast(); gesture.reset(); (rawContacts ? owner.cancel() : owner.reset()); resetWheel(); activate(false);};
  createEffect(() => {if (!enabled()) reset();});
  // Switching modes mid-gesture must not reinterpret the contacts.
  createEffect(on(fingers, () => reset(), {defer: true}));
  onMount(() => {
    const listener = (event: Event) => {
      const frame = (event as CustomEvent<TrackpadFrame>).detail;
      resetWheel();
      rawContacts = frame.touches.length > 0 && !frame.cancelled;
      if (fingers() === 3) contentWheelUntil = performance.now() + 300;
      const rect = viewport().getBoundingClientRect();
      // Fingers back on the trackpad catch a coast, like native scrolling.
      if (frame.touches.length >= 2) stopCoast();
      if (!enabled() || document.hidden) {
        if (gesture.tracking) {suppressUntil = performance.now() + 200;}
        reset(); return;
      }
      if (!gesture.tracking && (frame.anchor.x < rect.left || frame.anchor.x > rect.right || frame.anchor.y < rect.top || frame.anchor.y > rect.bottom)) {reset(); return;}
      // Background gestures use the configured finger count; Command
      // gestures always use two fingers.
      // Cards have no three-finger gestures, so in three-finger mode any
      // contact inside the board moves it.
      const active = owner.update(frame.touches.length, frame.cancelled, () => fingers() === 3 || background(frame.anchor), fingers());
      const count = active ? fingers() : 2;
      // Shield only during an actual Command gesture, so Command-clicks still
      // reach embedded pages. Touch frames precede AppKit's wheel/magnify events.
      // Releasing Command still ends a Command gesture; only background gestures persist.
      activated = active;
      setActive(active || (frame.command && !frame.cancelled && frame.touches.length === 2));
      if ((!frame.command && !active) || frame.cancelled || frame.touches.length !== count) {
        if (gesture.tracking) suppressUntil = performance.now() + 200;
        // Preserve the final movement on a normal lift; interruptions discard it.
        const lifted = !frame.cancelled && frame.touches.length < count;
        const fling = lifted ? gesture.fling(frame.timestamp ?? performance.now()) : undefined;
        if (lifted) flush(); else cancel();
        gesture.reset();
        if (fling) coast(fling);
        return;
      }
      // A replacement contact must rebase on the latest result, even before paint.
      // Background contacts wait for intent; see trackpadGesture.
      const next = gesture.update({...frame, fingers: count, confirmed: frame.command, command: frame.command || active, anchor: {x: frame.anchor.x - rect.left, y: frame.anchor.y - rect.top}}, pending ?? read());
      if (!next) {reset(); return;}
      schedule(next);
    };
    const abort = () => {reset(); suppressUntil = 0;};
    // Letting go of Command after a flick must not end the coast.
    const release = (event: KeyboardEvent) => {if (event.key === 'Meta' && !activated && !coastFrame) abort();};
    const nativeRelease = (event: Event) => {if ((event as CustomEvent).detail === false && !activated && !coastFrame) abort();};
    const visibility = () => {if (document.hidden) abort();};
    const surface = viewport();
    surface.addEventListener('pointerdown', stopCoast, true);
    window.addEventListener('hydra-trackpad', listener);
    window.addEventListener('hydra-command-state', nativeRelease);
    window.addEventListener('blur', abort);
    window.addEventListener('keyup', release, true);
    document.addEventListener('visibilitychange', visibility);
    onCleanup(() => {
      surface.removeEventListener('pointerdown', stopCoast, true);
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
  return (event: WheelEvent) => {
    if (!enabled()) {reset(); suppressUntil = 0; return false;}
    if (gesture.tracking) return gesture.wheel();
    if (performance.now() < suppressUntil) {suppressUntil = performance.now() + 200; return true;}
    if (rawContacts) return false;
    if (fingers() === 3 && performance.now() < contentWheelUntil) {contentWheelUntil = performance.now() + 300; return false;}
    // Wheel-only devices have no contact lifecycle. Keep ownership until the
    // stream (including momentum) has been idle for 200ms.
    wheelOwner ??= background({x: event.clientX, y: event.clientY});
    clearTimeout(wheelIdle);
    wheelIdle = setTimeout(() => {resetWheel(); activate(false);}, 200);
    activate(wheelOwner);
    return false;
  };
}
