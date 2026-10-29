import {createSignal, onCleanup, onMount} from 'solid-js';

// Browser pages report modifier changes through the window's native keyboard
// handler. Ordinary DOM content uses the same state without a native bridge.
export function commandShield() {
  const [held, setHeld] = createSignal(false);
  onMount(() => {
    const keyboard = (event: KeyboardEvent) => setHeld(event.metaKey);
    const pointer = (event: PointerEvent) => setHeld(event.metaKey);
    const native = (event: Event) => {
      const value = (event as CustomEvent<unknown>).detail;
      if (typeof value === 'boolean') setHeld(value);
    };
    const reset = () => setHeld(false);
    const visibility = () => {if (document.hidden) reset();};
    window.addEventListener('keydown', keyboard, true);
    window.addEventListener('keyup', keyboard, true);
    window.addEventListener('pointermove', pointer, true);
    window.addEventListener('hydra-command-state', native);
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', visibility);
    onCleanup(() => {
      window.removeEventListener('keydown', keyboard, true);
      window.removeEventListener('keyup', keyboard, true);
      window.removeEventListener('pointermove', pointer, true);
      window.removeEventListener('hydra-command-state', native);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', visibility);
    });
  });
  return held;
}
