import {transformViewport, type Viewport} from './viewport';

type Point = {x: number; y: number};
export type TrackpadFrame = {timestamp?: number; command: boolean; cancelled: boolean; anchor: Point; touches: (Point & {id?: string})[]};

// Device points are physical trackpad movement, not accelerated wheel deltas.
// Keep this gain constant throughout and between gestures; never infer it from
// separately delivered wheel callbacks. Positive gain follows the fingers.
const panGain = 4;
const zoomDeadZone = .1;

export function trackpadGesture() {
  let initial: {center: Point; distance: number; anchor: Point; view: Viewport; ids: string} | undefined;
  const reset = () => {initial = undefined;};
  return {
    reset,
    get tracking() {return !!initial;},
    // Raw geometry owns both components from first contact. Native wheel and
    // magnify events describe the same movement and must not be applied again.
    wheel() {return !!initial;},
    update(frame: TrackpadFrame, view: Viewport): Viewport | undefined {
      if (!frame.command || frame.cancelled || frame.touches.length !== 2) {reset(); return;}
      const [a, b] = frame.touches;
      const center = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2};
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (![center.x, center.y, distance, frame.anchor.x, frame.anchor.y].every(Number.isFinite) || distance < 1) {reset(); return;}
      // AppKit's set order is arbitrary. Rebase only when the contact pair
      // changes, including replacement of a resting finger.
      const ids = JSON.stringify(frame.touches.map(touch => touch.id ?? '').sort());
      if (!initial || initial.ids !== ids) {
        initial = {center, distance, anchor: {...frame.anchor}, view: {zoom: view.zoom, pan: {...view.pan}}, ids};
      }
      // Always evaluate against finger-down, not the previous rendered frame.
      // Returning to the starting geometry restores the starting view, even
      // after hitting a zoom limit or taking a different path between frames.
      const translation = {x: (center.x - initial.center.x) * panGain, y: (center.y - initial.center.y) * panGain};
      const ratio = distance / initial.distance;
      // A continuous dead zone, not a latched mode switch: only separation
      // beyond +/-10% contributes zoom. Returning inside restores initial zoom.
      const scale = ratio > 1 + zoomDeadZone ? ratio / (1 + zoomDeadZone)
        : ratio < 1 - zoomDeadZone ? ratio / (1 - zoomDeadZone) : 1;
      return transformViewport(initial.view, scale, initial.anchor, translation);
    },
  };
}
