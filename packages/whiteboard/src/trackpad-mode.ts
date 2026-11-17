import {createRoot, createSignal} from 'solid-js';

// Which background trackpad gesture moves a whiteboard. Two fingers is the
// default; three fingers leaves two-finger scrolling to page content.
export type TrackpadFingers = 2 | 3;
export const TRACKPAD_FINGERS_KEY = 'hydra.whiteboard.trackpadFingers';

const read = (): TrackpadFingers => {
  try {return localStorage.getItem(TRACKPAD_FINGERS_KEY) === '3' ? 3 : 2;} catch {return 2;}
};

const store = createRoot(() => {
  const [fingers, setFingers] = createSignal<TrackpadFingers>(typeof localStorage === 'undefined' ? 2 : read());
  if (typeof window !== 'undefined') window.addEventListener('storage', event => {
    if (event.storageArea === localStorage && (event.key === TRACKPAD_FINGERS_KEY || event.key === null)) setFingers(read());
  });
  return {fingers, setFingers};
});

export const trackpadFingers = store.fingers;
export function setTrackpadFingers(value: TrackpadFingers) {
  store.setFingers(value);
  try {localStorage.setItem(TRACKPAD_FINGERS_KEY, String(value));} catch {}
}
