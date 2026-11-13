import {createEffect, onCleanup} from 'solid-js';
import type {Terminal} from '@xterm/xterm';
import type {Connection} from './client';
import {sessionUnread, type Session} from './model';

// Only acknowledge output in a visible, focused session after xterm renders it.
export function trackSessionRead(connection: Connection, session: () => Session, terminal: Terminal, rendered: () => number, active: () => boolean) {
  let disposed = false, pending = false, frame = 0, retry: ReturnType<typeof setTimeout>;
  async function read() {
    const row = session();
    if (disposed || pending || !active() || !rendered() || !sessionUnread(row) || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    if (terminal.buffer.active.viewportY < terminal.buffer.active.baseY) return;
    pending = true;
    try {await connection.client.dispatch('markSessionRead', {id: row.id, turnId: row.completedTurn!});}
    catch {if (!disposed) retry = setTimeout(schedule, 2000);}
    finally {pending = false; if (!disposed && session().completedTurn !== row.completedTurn) schedule();}
  }
  function schedule() {cancelAnimationFrame(frame); frame = requestAnimationFrame(() => void read());}
  createEffect(() => {session().completedTurn; rendered(); active(); schedule();});
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('focus', schedule);
  const scroll = terminal.onScroll(schedule);
  onCleanup(() => {disposed = true; cancelAnimationFrame(frame); clearTimeout(retry); scroll.dispose(); document.removeEventListener('visibilitychange', schedule); window.removeEventListener('focus', schedule);});
}
