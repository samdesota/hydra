import {createRoot, createSignal, onCleanup, onMount, type Accessor, type JSX} from 'solid-js';
import {insert} from 'solid-js/web';

// Views that outlive the component showing them, like browser cards' native
// tabs (api.mount/park). Each key owns one live element; a slot borrows it
// while mounted and parks it when unmounted. moveBefore keeps iframes running
// across moves, so apps retain their document, scroll, and in-memory state.
type Entry<P> = {container: HTMLDivElement; dispose: () => void; setProps: (props: P) => void; slots: HTMLElement[]};
type Movable = HTMLElement & {moveBefore?: (node: Node, child: Node | null) => void};

export function createKeptViews<P>(parking: HTMLElement, render: (key: string, props: Accessor<P>) => JSX.Element) {
  const entries = new Map<string, Entry<P>>();
  function move(container: HTMLDivElement, parent: Movable) {
    if (container.parentNode === parent) return;
    // A fresh container has no running document yet, so a plain append is fine.
    if (container.isConnected && parent.isConnected && parent.moveBefore) parent.moveBefore(container, null);
    else parent.append(container);
  }
  function park(key: string, entry: Entry<P>) {
    // Already detached (removed before cleanup ran): its document is gone, so
    // drop the entry and let the next view start fresh.
    if (!entry.container.isConnected) {remove(key); return;}
    // Keep the last size so a parked app does not reflow to zero.
    const rect = entry.container.getBoundingClientRect();
    if (rect.width && rect.height) Object.assign(entry.container.style, {width: `${rect.width}px`, height: `${rect.height}px`});
    // Hide the view itself, as api.park does. Parking under an inert, hidden
    // container outside #hydra-shell tripped a Blink style DCHECK on move.
    entry.container.inert = true; entry.container.style.visibility = 'hidden';
    move(entry.container, parking);
  }
  function show(entry: Entry<P>, slot: HTMLElement) {
    move(entry.container, slot);
    Object.assign(entry.container.style, {width: '100%', height: '100%', visibility: ''}); entry.container.inert = false;
  }
  function create(key: string, props: P) {
    const container = document.createElement('div');
    container.className = 'kept-view';
    const [current, setProps] = createSignal(props);
    const dispose = createRoot(dispose => {insert(container, () => render(key, current)); return dispose;});
    const entry: Entry<P> = {container, dispose, setProps: value => setProps(() => value), slots: []};
    entries.set(key, entry);
    return entry;
  }
  function view(key: string, props: P): JSX.Element {
    const slot = document.createElement('div');
    slot.className = 'kept-view-slot';
    onMount(() => {
      const entry = entries.get(key) || create(key, props);
      entry.setProps(props);
      entry.slots.push(slot);
      show(entry, slot);
    });
    onCleanup(() => {
      const entry = entries.get(key);
      if (!entry) return;
      entry.slots = entry.slots.filter(item => item !== slot);
      if (entry.container.parentNode !== slot) return;
      const previous = [...entry.slots].reverse().find(item => item.isConnected);
      if (previous) show(entry, previous); else park(key, entry);
    });
    return slot;
  }
  function remove(key: string) {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    entry.dispose();
    entry.container.remove();
  }
  return {
    view,
    /**
     * Starts a view that has never been shown, parked at a default size, so
     * agents can drive an app tab the user has not opened yet. When a slot
     * shows it later, the running view moves there.
     */
    ensure(key: string, props: P) {
      if (entries.has(key)) return;
      const entry = create(key, props);
      Object.assign(entry.container.style, {width: '1000px', height: '760px', visibility: 'hidden'});
      entry.container.inert = true;
      move(entry.container, parking);
    },
    /** Disposes every view whose key is not in `keys` (its tab or card was closed). */
    retain(keys: ReadonlySet<string>) {for (const key of [...entries.keys()]) if (!keys.has(key)) remove(key);},
  };
}
