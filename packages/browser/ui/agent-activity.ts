import {createSignal, onCleanup, onMount} from 'solid-js';

/** Shell-owned polling survives switching away from a running conversation. */
export function createAgentActivity(request: <T>(path: string) => Promise<T>) {
  const [active, setActive] = createSignal<ReadonlySet<string>>(new Set());
  const [completed, setCompleted] = createSignal<Record<string, number>>({});
  const [ready, setReady] = createSignal(false);
  let disposed = false, timer: ReturnType<typeof setTimeout> | undefined;
  async function refresh() {
    let delay = 500;
    try {
      const snapshot = await request<{active: string[]; completed: Record<string, number>}>('/activity');
      const ids = snapshot.active;
      if (!disposed) {
        setActive(previous => ids.length === previous.size && ids.every(id => previous.has(id)) ? previous : new Set(ids));
        setCompleted(previous => JSON.stringify(previous) === JSON.stringify(snapshot.completed) ? previous : snapshot.completed);
        setReady(true);
      }
    } catch {
      // Do not leave a stale working indicator after losing the worker.
      if (!disposed) setActive(new Set<string>());
      delay = 2000;
    }
    if (!disposed) timer = setTimeout(refresh, delay);
  }
  onMount(() => void refresh());
  onCleanup(() => {disposed = true; clearTimeout(timer);});
  return {active, completed, ready};
}
