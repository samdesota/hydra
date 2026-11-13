import {trackSessionRead} from './session-read';
import {implementShortcut} from './implement-shortcut';
import {sessionActivity} from './model';
import {createSignal, createEffect, onMount, onCleanup, Show} from 'solid-js';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type {Connection} from './client';
import type {Session, ImplementationRun} from './model';
import type {JSX} from 'solid-js';

export async function sessionAction(connection: Connection, url: string, body: unknown) {
  const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', 'x-factory-token': connection.token}, body: JSON.stringify(body)});
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Session request failed.'), {status: response.status});
  return result;
}
export function SessionTerminal(props: {connection: Connection; session: Session; active: boolean; run?: ImplementationRun; actions?: JSX.Element; onImplement?: () => Promise<void>}) {
  let host!: HTMLDivElement;
  const [rendered, setRendered] = createSignal(0);
  // Hide replayed history until it is fully written, so it appears at once.
  const [loading, setLoading] = createSignal(true);
  const [connectionState, setConnectionState] = createSignal('Connecting…');
  const [error, setError] = createSignal('');
  const [stopping, setStopping] = createSignal(false);
  const [implementing, setImplementing] = createSignal(false), [command, setCommand] = createSignal('');
  let requestId: string | undefined;
  const canImplement = () => props.session.kind !== 'implement' && props.session.state !== 'merged' && !implementing() && !['implementing', 'reviewing'].includes(props.run?.state || '') && !['working', 'waiting', 'starting'].includes(sessionActivity(props.session));
  async function implement(instructions = '') {
    if (!canImplement()) return;
    setImplementing(true); setError('');
    try {
      requestId ||= crypto.randomUUID();
      await sessionAction(props.connection, `/api/sessions/${props.session.id}/implement`, {requestId, instructions});
      requestId = undefined; setConnectionState('Connected'); await props.onImplement?.();
    } catch (error) {setError(String(error)); if (error instanceof Error && 'status' in error) requestId = undefined;} finally {setImplementing(false);}
  }
  const running = () => ['starting', 'running'].includes(props.session.state);
  onMount(() => {
    // Use xterm’s maximum buffer size; Factory does not impose a scrollback cap.
    const terminal = new Terminal({cursorBlink: true, fontSize: 12, fontFamily: 'Menlo, monospace', scrollback: 0xFFFFFFFF, theme: {background: '#18191c', foreground: '#dddde5'}});
    trackSessionRead(props.connection, () => props.session, terminal, rendered, () => props.active);
    const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(host);
    let socket: WebSocket, disposed = false, ready = false, reconnect: ReturnType<typeof setTimeout>, frame = 0;
    function send(message: unknown) {if (ready && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));}
    function resize() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {if (props.active && host.clientWidth && host.clientHeight) {fit.fit(); send({type: 'resize', cols: terminal.cols, rows: terminal.rows});}});
    }
    let position = 0;
    function connect() {
      ready = false; setRendered(0); setConnectionState('Connecting…');
      const current = socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/sessions/${props.session.id}/terminal`);
      socket.onopen = () => socket.send(JSON.stringify({type: 'auth', token: props.connection.token, offset: position}));
      socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (current !== socket || disposed) return;
        if (message.type === 'history') {
          // A snapshot replaces the terminal with the server's rendered state at `offset`.
          if (message.snapshot !== undefined || message.offset !== position || position === 0) {terminal.reset(); terminal.resize(message.cols, message.rows); setLoading(true); setConnectionState('Loading…');}
          if (message.snapshot) terminal.write(message.snapshot);
          position = message.offset;
        } else if (message.type === 'output') {
          terminal.write(message.data, () => {
            if (disposed) return;
            position = message.next;
            if (current === socket && current.readyState === WebSocket.OPEN) {
              current.send(JSON.stringify({type: 'ack', offset: position}));
              if (ready) setRendered(value => value + 1);
            }
          });
        } else if (message.type === 'caught-up' || message.type === 'exit') {
          ready = true; setRendered(value => value + 1); resize();
          if (loading()) terminal.write('', () => requestAnimationFrame(() => {if (!disposed) {terminal.scrollToBottom(); setLoading(false);}}));
          setConnectionState(message.type === 'exit' ? 'Session ended' : 'Connected');
        }
      };

      socket.onclose = event => {
        ready = false; if (!disposed) setRendered(0);
        if (disposed) return;
        if (event.code === 1008) {setConnectionState('Connection rejected. Refresh Factory.'); return;}
        setConnectionState('Disconnected · reconnecting…'); reconnect = setTimeout(() => terminal.write('', () => {if (!disposed) connect();}), 1500);
      };
      socket.onerror = () => {};
    }
    const shortcut = implementShortcut(data => send({type: 'input', data}), instructions => void implement(instructions), setCommand);
    createEffect(() => shortcut.enable(canImplement() && sessionActivity(props.session) === 'idle'));
    const input = terminal.onData(data => {if (props.active) shortcut.input(data);});
    createEffect(() => {
      if (props.active) resize();
      else terminal.blur();
    });
    const observer = new ResizeObserver(resize); observer.observe(host); connect();
    onCleanup(() => {disposed = true; clearTimeout(reconnect); cancelAnimationFrame(frame); observer.disconnect(); input.dispose(); socket?.close(); terminal.dispose();});
  });
  async function resume() {
    setImplementing(true); setError('');
    try {await sessionAction(props.connection, `/api/sessions/${props.session.id}/resume`, {}); setConnectionState('Connected');}
    catch (error) {setError(String(error));} finally {setImplementing(false);}
  }
  async function stop() {
    setStopping(true); setError('');
    try {await sessionAction(props.connection, `/api/sessions/${props.session.id}/stop`, {});}
    catch (error) {setError(String(error));} finally {setStopping(false);}
  }
  return <section class="session-terminal" aria-label="Codex session" onKeyDown={event => event.stopPropagation()}>
    <div class="session-toolbar"><span class={`session-state ${sessionActivity(props.session)}`}>{sessionActivity(props.session)}</span><span class="muted">{connectionState()}</span><Show when={props.session.state !== 'merged'}><Show when={!running() && props.session.snapshot.threadId}><button type="button" class="text-button" disabled={implementing()} onClick={resume}>{implementing() ? 'Resuming…' : 'Resume session'}</button></Show><Show when={props.session.kind !== 'implement'}><button type="button" class="text-button implement-button" disabled={!canImplement()} onClick={() => void implement()}>{implementing() ? 'Starting…' : '/implement'}</button></Show></Show><Show when={running()}><button type="button" class="text-button" disabled={stopping()} onClick={stop}>{stopping() ? 'Stopping…' : 'Stop session'}</button></Show><Show when={props.actions}><div class="session-change-actions">{props.actions}</div></Show></div>
    <Show when={error() || props.session.error}><div role="alert" class="session-error">{error() || props.session.error}</div></Show>
    <Show when={props.session.kind === 'implement' && props.session.state !== 'merged'}><p class="revision-hint">Ask for changes here. The agent explicitly submits each completed revision to refresh the walkthrough. This session stays open until merge.</p></Show>
    <div class="terminal-host" classList={{loading: loading()}} ref={host}/>
    <Show when={command()}><div class="factory-command">{command()} <span class="muted">↵ implement · Esc cancel</span></div></Show>
  </section>;
}
