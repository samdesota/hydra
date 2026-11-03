import type {TrackpadFrame} from './trackpad-gesture';

// Device points and native monotonic milliseconds, independent of JS delivery lag.
const tapDuration = 180, secondTapDelay = 300, fingerArrival = 80, movement = 3;
export function doubleTapGesture() {
  let phase: 'idle' | 'first' | 'release' | 'waiting' | 'second' | 'active' | 'blocked' = 'idle';
  let started = 0, released = 0, lastTime = -Infinity;
  let pair: TrackpadFrame['touches'] = [];
  const reset = () => {phase = 'idle'; pair = []; lastTime = -Infinity;};
  const ids = (touches: TrackpadFrame['touches']) => JSON.stringify(touches.map(t => t.id).sort());
  const validPair = (touches: TrackpadFrame['touches']) => touches.length === 2 &&
    touches.every(t => typeof t.id === 'string' && Number.isFinite(t.x) && Number.isFinite(t.y)) && touches[0].id !== touches[1].id;
  return {
    reset,
    update(frame: TrackpadFrame): boolean {
      const now = frame.timestamp;
      if (frame.command || frame.cancelled || now === undefined || !Number.isFinite(now) || now < lastTime) {reset(); return false;}
      lastTime = now;
      const touches = frame.touches;
      if (phase === 'active') {
        if (validPair(touches) && ids(touches) === ids(pair)) return true;
        phase = touches.length ? 'blocked' : 'idle';
        return false;
      }
      if (touches.length > 2) phase = 'blocked';
      if (phase === 'blocked') {if (!touches.length) phase = 'idle'; return false;}
      if (phase === 'waiting' && now - released > secondTapDelay) phase = 'idle';
      if (phase === 'idle' || phase === 'waiting') {
        if (!touches.length) return false;
        phase = phase === 'waiting' ? 'second' : 'first';
        started = now; pair = [];
      }
      if (phase === 'second') {
        if (now - started > fingerArrival || !touches.length) {phase = touches.length ? 'blocked' : 'idle'; return false;}
        if (validPair(touches)) {pair = touches.map(t => ({...t})); phase = 'active'; return true;}
        return false;
      }
      if (now - started > tapDuration) {phase = touches.length ? 'blocked' : 'idle'; return false;}
      if (!pair.length) {
        if (validPair(touches) && now - started <= fingerArrival) pair = touches.map(t => ({...t}));
        else if (!touches.length || now - started > fingerArrival) phase = touches.length ? 'blocked' : 'idle';
        return false;
      }
      // Check each finger, including the last lifted finger; a scroll or pinch
      // must never arm the next contact. Finger order in AppKit is arbitrary.
      if (touches.some(t => {const origin = pair.find(p => p.id === t.id); return !origin ||
        !Number.isFinite(t.x) || !Number.isFinite(t.y) || Math.hypot(t.x - origin.x, t.y - origin.y) > movement;})) {
        phase = 'blocked'; return false;
      }
      if (phase === 'release' && touches.length === 2) {phase = 'blocked'; return false;}
      if (touches.length < 2) phase = 'release';
      if (!touches.length) {released = now; phase = 'waiting';}
      return false;
    },
  };
}
