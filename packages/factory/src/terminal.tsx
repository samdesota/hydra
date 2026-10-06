import {createSignal, onMount, onCleanup, Show} from 'solid-js';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type {Connection} from './client';
import type {Session} from './model';

export async function sessionAction(connection: Connection, url: string, body: unknown) {
  const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', 'x-factory-token': connection.token}, body: JSON.stringify(body)});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Session request failed.');
  return result;
}
export function SessionTerminal(props: {connection: Connection; session: Session}) {
  let host!: HTMLDivElement;
  const [connectionState, setConnectionState] = createSignal('Connecting…');
  const [error, setError] = createSignal('');
  const [stopping, setStopping] = createSignal(false);
  const running = () => ['starting', 'running'].includes(props.session.state);
  onMount(() => {
    const terminal = new Terminal({cursorBlink: true, fontSize: 12, fontFamily: 'Menlo, monospace', scrollback: 5000, theme: {background: '#18191c', foreground: '#dddde5'}});
    const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(host);
    let socket: WebSocket, disposed = false, ready = false, reconnect: ReturnType<typeof setTimeout>, frame = 0;
    function send(message: unknown) {if (ready && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));}
    function resize() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {if (host.clientWidth && host.clientHeight) {fit.fit(); send({type: 'resize', cols: terminal.cols, rows: terminal.rows});}});
    }
    function connect() {
      ready = false; setConnectionState('Connecting…');
      socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/sessions/${props.session.id}/terminal`);
      socket.onopen = () => socket.send(JSON.stringify({type: 'auth', token: props.connection.token}));
      socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.type === 'history') {
          terminal.reset(); terminal.resize(message.cols, message.rows);
          terminal.write(message.data, () => {if (!disposed) {ready = true; resize();}});
          setConnectionState(message.truncated ? 'Connected · history limit reached' : 'Connected');
        } else if (message.type === 'output') terminal.write(message.data);
        else if (message.type === 'exit') setConnectionState('Session ended');
      };
      socket.onclose = event => {
        ready = false;
        if (disposed) return;
        if (event.code === 1008) {setConnectionState('Connection rejected. Refresh Factory.'); return;}
        setConnectionState('Disconnected · reconnecting…'); reconnect = setTimeout(connect, 1500);
      };
      socket.onerror = () => {};
    }
    const input = terminal.onData(data => send({type: 'input', data}));
    const observer = new ResizeObserver(resize); observer.observe(host); connect();
    onCleanup(() => {disposed = true; clearTimeout(reconnect); cancelAnimationFrame(frame); observer.disconnect(); input.dispose(); socket?.close(); terminal.dispose();});
  });
  async function stop() {
    setStopping(true); setError('');
    try {await sessionAction(props.connection, `/api/sessions/${props.session.id}/stop`, {});}
    catch (error) {setError(String(error));} finally {setStopping(false);}
  }
  return <section class="session-terminal" aria-label="Codex session" onKeyDown={event => event.stopPropagation()}>
    <div class="session-toolbar"><span class={`session-state ${props.session.state}`}>{props.session.state}</span><span class="muted">{connectionState()}</span><Show when={running()}><button type="button" class="text-button" disabled={stopping()} onClick={stop}>{stopping() ? 'Stopping…' : 'Stop session'}</button></Show></div>
    <Show when={error() || props.session.error}><div role="alert" class="session-error">{error() || props.session.error}</div></Show>
    <div class="terminal-host" ref={host}/>
  </section>;
}
