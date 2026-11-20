// Hydra windows of one profile share saved tabs, but a live page renders in
// exactly one window. Each window announces which tabs it shows and which it
// wants (a placeholder stands in for a page owned elsewhere), so a page can
// follow the user: it moves only when its owner stops showing it, and only to
// the most recently focused window that wants it.

export interface WindowPresence {
  id: string;
  /** When the window opened; the oldest live window adopts orphaned temporary tabs. */
  startedAt: number;
  /** Last focus time; breaks ties between windows that want the same page. */
  focusedAt: number;
  /** Tabs and embedded pages this window renders or is about to render. */
  shown: string[];
  /** Pages owned by another window that this window shows a placeholder for. */
  wanted: string[];
}
type Message = {type: 'state'; window: WindowPresence} | {type: 'hello'; window: WindowPresence} | {type: 'bye'; id: string};
export type PresenceChannel = Pick<BroadcastChannel, 'postMessage' | 'onmessage' | 'close'>;

/** A window not heard from for this long is treated as closed. */
export const PRESENCE_TIMEOUT = 4000;
/** How long a new window waits for replies before trusting what it has heard. */
export const PRESENCE_SETTLE = 600;

export interface PresenceView {
  self: WindowPresence;
  others: WindowPresence[];
}
/** True when another live window renders this page. */
export const shownElsewhere = (view: PresenceView, id: string) => view.others.some(row => row.shown.includes(id));
/**
 * Whether this window should take a page it wants from the window that owns it.
 * The owner keeps a page it shows; otherwise the most recently focused window
 * that wants it takes it, so two placeholders never pull it back and forth.
 */
export function shouldClaim(view: PresenceView, id: string) {
  if (shownElsewhere(view, id)) return false;
  const rank = (row: WindowPresence) => [row.focusedAt, row.id] as const;
  const [focus, key] = rank(view.self);
  return !view.others.some(row => {
    if (!row.wanted.includes(id)) return false;
    const [otherFocus, otherKey] = rank(row);
    return otherFocus > focus || (otherFocus === focus && otherKey > key);
  });
}
/** The oldest live window adopts temporary tabs whose window has closed. */
export function isAdopter(view: PresenceView) {
  return !view.others.some(row => row.startedAt < view.self.startedAt || (row.startedAt === view.self.startedAt && row.id < view.self.id));
}

export function createWindowPresence({id, channel, now = Date.now, heartbeat = 1000, startedAt = now()}: {
  id: string; channel: PresenceChannel; now?: () => number; heartbeat?: number; startedAt?: number;
}) {
  const changes = new EventTarget();
  const self: WindowPresence = {id, startedAt, focusedAt: now(), shown: [], wanted: []};
  const seen = new Map<string, {window: WindowPresence; at: number}>();
  const opened = now();
  let closed = false;
  // Pages being moved here count as shown before they arrive, so the window
  // that loses them never pulls them straight back.
  const arriving = new Map<string, number>();
  // Pages that just left are not reclaimed until the new owner has announced itself.
  const departed = new Map<string, number>();
  const ANNOUNCE = 3000;
  const emit = () => changes.dispatchEvent(new Event('change'));
  const shownNow = () => {
    for (const [key, until] of arriving) if (until <= now()) arriving.delete(key);
    return [...new Set([...self.shown, ...arriving.keys()])].sort();
  };
  const post = (type: 'state' | 'hello') => {if (!closed) channel.postMessage({type, window: {...self, shown: shownNow(), wanted: [...self.wanted]}} satisfies Message);};
  channel.onmessage = event => {
    const message = event.data as Message;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'bye') {if (seen.delete(message.id)) emit(); return;}
    if ((message.type === 'state' || message.type === 'hello') && message.window?.id && message.window.id !== id) {
      const before = JSON.stringify(seen.get(message.window.id)?.window);
      seen.set(message.window.id, {window: message.window, at: now()});
      if (message.type === 'hello') post('state');
      if (before !== JSON.stringify(message.window)) emit();
    }
  };
  const prune = () => {
    let changed = false;
    for (const [key, row] of seen) if (now() - row.at > PRESENCE_TIMEOUT) {seen.delete(key); changed = true;}
    if (changed) emit();
  };
  const timer = setInterval(() => {prune(); post('state');}, heartbeat);
  post('hello');
  // Once settled, let waiting placeholders decide again.
  const settle = setTimeout(emit, PRESENCE_SETTLE);
  const held = (tabId: string) => (departed.get(tabId) ?? 0) > now();
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index]);
  const view = (): PresenceView => ({self: {...self}, others: [...seen.values()].filter(row => now() - row.at <= PRESENCE_TIMEOUT).map(row => row.window)});
  return {
    id,
    changes,
    view,
    /** Until other windows have had a chance to answer, nothing is claimed or adopted. */
    settled: () => now() - opened >= PRESENCE_SETTLE,
    live: (windowId: string) => windowId === id || view().others.some(row => row.id === windowId),
    shownElsewhere: (tabId: string) => shownElsewhere(view(), tabId),
    shouldClaim: (tabId: string) => now() - opened >= PRESENCE_SETTLE && !held(tabId) && shouldClaim(view(), tabId),
    isAdopter: () => now() - opened >= PRESENCE_SETTLE && isAdopter(view()),
    update(values: {shown?: string[]; wanted?: string[]}) {
      const shown = values.shown ? [...new Set(values.shown)].sort() : self.shown;
      const wanted = values.wanted ? [...new Set(values.wanted)].sort() : self.wanted;
      if (same(shown, self.shown) && same(wanted, self.wanted)) return;
      self.shown = shown; self.wanted = wanted;
      post('state');
    },
    /** Called just before moving a page here. */
    announce(tabId: string) {arriving.set(tabId, now() + ANNOUNCE); post('state');},
    /** Called when a page left for another window. */
    departed(tabId: string) {
      departed.set(tabId, now() + ANNOUNCE);
      setTimeout(() => {if ((departed.get(tabId) ?? 0) <= now()) {departed.delete(tabId); emit();}}, ANNOUNCE + 10);
    },
    focus() {self.focusedAt = Math.max(now(), self.focusedAt + 1); post('state');},
    dispose() {
      if (closed) return;
      channel.postMessage({type: 'bye', id} satisfies Message);
      closed = true; clearInterval(timer); clearTimeout(settle); channel.onmessage = null; channel.close();
    },
  };
}
export type Presence = ReturnType<typeof createWindowPresence>;

/** Each shell keeps its window identity across reloads of the shell page. */
export function windowIdentity(storage: Pick<Storage, 'getItem' | 'setItem'>) {
  let value = storage.getItem('hydra.window');
  if (!value) {value = crypto.randomUUID(); storage.setItem('hydra.window', value);}
  return value;
}
