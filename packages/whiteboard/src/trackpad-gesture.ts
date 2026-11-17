import {transformViewport, type Viewport} from './viewport';

type Point = {x: number; y: number};
export type TrackpadFrame = {timestamp?: number; command: boolean; cancelled: boolean; anchor: Point; touches: (Point & {id?: string})[];
  // Contacts the gesture expects; defaults to two.
  fingers?: number;
  // Explicit intent (Command held) applies movement immediately. Otherwise
  // the gesture waits for confirmation; defaults to `command`.
  confirmed?: boolean};

// Device points are physical trackpad movement, not accelerated wheel deltas.
// Keep this gain constant throughout and between gestures; never infer it from
// separately delivered wheel callbacks. Positive gain follows the fingers.
const panGain = 6.5;
const zoomDeadZone = .15;
// Unconfirmed contacts become a gesture once their centroid travels this far
// (device points) or their spread changes by this ratio. Two-finger gestures
// are normally confirmed sooner by AppKit's own scroll/magnify recognition,
// which already rejects resting palms and brushes; see `wheel()`.
export const confirmTravel = {2: 8, 3: 3} as Record<number, number>;
const confirmSpread = .08;
// With three or more fingers every contact must move, so a thumb resting
// beside a two-finger scroll never counts as a deliberate gesture.
const coherentTravel = 1;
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

type Geometry = {center: Point; spread: number; anchor: Point; view: Viewport; ids: string; points: Map<string, Point>};

function geometry(frame: TrackpadFrame, view: Viewport): Geometry | undefined {
  const touches = frame.touches, count = touches.length;
  if (!count) return;
  const center = {x: touches.reduce((sum, touch) => sum + touch.x, 0) / count, y: touches.reduce((sum, touch) => sum + touch.y, 0) / count};
  // Mean distance from the centroid; for two fingers, half their separation.
  const spread = touches.reduce((sum, touch) => sum + Math.hypot(touch.x - center.x, touch.y - center.y), 0) / count;
  if (![center.x, center.y, spread, frame.anchor.x, frame.anchor.y].every(Number.isFinite) || spread < .5) return;
  const points = new Map(touches.map((touch, index) => [touch.id ?? String(index), {x: touch.x, y: touch.y}]));
  // AppKit's set order is arbitrary. Rebase only when the contact set
  // changes, including replacement of a resting finger.
  const ids = JSON.stringify(touches.map(touch => touch.id ?? '').sort());
  return {center, spread, anchor: {...frame.anchor}, view: {zoom: view.zoom, pan: {...view.pan}}, ids, points};
}

export function trackpadGesture() {
  // Reference geometry. Before confirmation it is the first contact, used
  // only to measure intent; confirmation rebases it so nothing jumps.
  let initial: Geometry | undefined;
  let latest: Geometry | undefined;
  let confirmed = false;
  let samples: (Point & {time: number})[] = [];
  const reset = () => {initial = latest = undefined; confirmed = false; samples = [];};
  const confirm = (from: Geometry) => {initial = from; confirmed = true; samples = [];};
  return {
    reset,
    get tracking() {return !!initial;},
    get confirmed() {return confirmed;},
    // Raw geometry owns both components from first contact. Native wheel and
    // magnify events describe the same movement and must not be applied again.
    // AppKit only emits them for a recognized gesture, so one arriving during
    // an unconfirmed contact confirms it from the latest geometry.
    wheel() {
      if (latest && !confirmed) confirm(latest);
      return !!initial;
    },
    // Viewport pixels per millisecond at release, if the fingers were moving.
    fling(time: number): Point | undefined {
      const recent = samples.filter(sample => time - sample.time <= flingWindow);
      const first = recent[0], last = recent.at(-1);
      if (!first || !last || last.time <= first.time || time - last.time > flingPause) return;
      const elapsed = last.time - first.time;
      return {x: (last.x - first.x) / elapsed, y: (last.y - first.y) / elapsed};
    },
    update(frame: TrackpadFrame, view: Viewport): Viewport | undefined {
      const fingers = frame.fingers ?? 2;
      if (!frame.command || frame.cancelled || frame.touches.length !== fingers) {reset(); return;}
      const current = geometry(frame, view);
      if (!current) {reset(); return;}
      latest = current;
      if (!initial || initial.ids !== current.ids) {
        initial = current;
        samples = [];
      }
      if (!confirmed) {
        const travel = Math.hypot(current.center.x - initial.center.x, current.center.y - initial.center.y);
        const ratio = current.spread / initial.spread;
        const start = initial;
        const coherent = fingers < 3 || [...current.points].every(([id, point]) => {
          const from = start.points.get(id);
          return !!from && Math.hypot(point.x - from.x, point.y - from.y) >= coherentTravel;
        });
        const intended = travel > (confirmTravel[fingers] ?? 3) || Math.abs(ratio - 1) > confirmSpread;
        // Explicit intent (Command) confirms at once. Either way movement
        // starts here, so the confirmation threshold never becomes a jump.
        if ((frame.confirmed ?? frame.command) || (intended && coherent)) confirm(current);
        else return view;
      }
      // Always evaluate against the reference, not the previous rendered frame.
      // Returning to the starting geometry restores the starting view, even
      // after hitting a zoom limit or taking a different path between frames.
      const translation = {x: (current.center.x - initial.center.x) * panGain, y: (current.center.y - initial.center.y) * panGain};
      const time = frame.timestamp ?? performance.now();
      samples = [...samples.filter(sample => time - sample.time <= flingWindow), {...translation, time}];
      const ratio = current.spread / initial.spread;
      // A continuous dead zone, not a latched mode switch: only separation
      // beyond +/-15% contributes zoom. Returning inside restores initial zoom.
      const scale = ratio > 1 + zoomDeadZone ? ratio / (1 + zoomDeadZone)
        : ratio < 1 - zoomDeadZone ? ratio / (1 - zoomDeadZone) : 1;
      return transformViewport(initial.view, scale, initial.anchor, translation);
    },
  };
}
