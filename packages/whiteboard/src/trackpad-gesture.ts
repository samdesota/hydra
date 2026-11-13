import {transformViewport, type Viewport} from './viewport';

type Point = {x: number; y: number};
export type TrackpadFrame = {timestamp?: number; command: boolean; cancelled: boolean; anchor: Point; touches: (Point & {id?: string})[]};

// Device points are physical trackpad movement, not accelerated wheel deltas.
// Keep this gain constant throughout and between gestures; never infer it from
// separately delivered wheel callbacks. Positive gain follows the fingers.
const panGain = 6.5;
const zoomDeadZone = .15;
// Milliseconds for a coast to lose about 63% of its speed.
export const coastTime = 325;

// Release speed comes from the final movement only; a pause before lifting
// leaves nothing to carry.
const flingWindow = 80;
const flingPause = 40;

// Exact exponential decay, so distance does not depend on the frame rate.
export function coastStep(velocity: Point, elapsed: number) {
  const decay = Math.exp(-elapsed / coastTime);
  const travel = coastTime * (1 - decay);
  return {velocity: {x: velocity.x * decay, y: velocity.y * decay}, travel: {x: velocity.x * travel, y: velocity.y * travel}};
}

export function trackpadGesture() {
  let initial: {center: Point; distance: number; anchor: Point; view: Viewport; ids: string} | undefined;
  let samples: (Point & {time: number})[] = [];
  const reset = () => {initial = undefined; samples = [];};
  return {
    reset,
    get tracking() {return !!initial;},
    // Raw geometry owns both components from first contact. Native wheel and
    // magnify events describe the same movement and must not be applied again.
    wheel() {return !!initial;},
    // Viewport pixels per millisecond at release, if the fingers were moving.
    fling(time: number): Point | undefined {
      const recent = samples.filter(sample => time - sample.time <= flingWindow);
      const first = recent[0], last = recent.at(-1);
      if (!first || !last || last.time <= first.time || time - last.time > flingPause) return;
      const elapsed = last.time - first.time;
      return {x: (last.x - first.x) / elapsed, y: (last.y - first.y) / elapsed};
    },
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
        samples = [];
      }
      // Always evaluate against finger-down, not the previous rendered frame.
      // Returning to the starting geometry restores the starting view, even
      // after hitting a zoom limit or taking a different path between frames.
      const translation = {x: (center.x - initial.center.x) * panGain, y: (center.y - initial.center.y) * panGain};
      const time = frame.timestamp ?? performance.now();
      samples = [...samples.filter(sample => time - sample.time <= flingWindow), {...translation, time}];
      const ratio = distance / initial.distance;
      // A continuous dead zone, not a latched mode switch: only separation
      // beyond +/-15% contributes zoom. Returning inside restores initial zoom.
      const scale = ratio > 1 + zoomDeadZone ? ratio / (1 + zoomDeadZone)
        : ratio < 1 - zoomDeadZone ? ratio / (1 - zoomDeadZone) : 1;
      return transformViewport(initial.view, scale, initial.anchor, translation);
    },
  };
}
