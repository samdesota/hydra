import {render} from 'solid-js/web';
import {createResource, createSignal, For, onCleanup, onMount, Show} from 'solid-js';
import {Route, useNavigate, useParams} from '@solidjs/router';
import {connectApp} from '@hydra/app-kit';
import {HydraRouter} from '@hydra/app-kit/router';
import {Banner, Box, Button, Content, EmptyState, ListGroup, ListRow, Row, Spacer, Stack, IconButton} from '@hydra/app-kit/ui';
import {css} from '@hydra/app-kit/css';
import {Terminal, type ITheme} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import './terminal.css';
import {commands, functions, reads} from './model.ts';

const styles = {
  hint: css({paddingInline: 'inset', fontSize: 'sm', color: 'text-muted'}),
};
const themes: Record<'light' | 'dark', ITheme> = {
  dark: {background: '#1b1b1d', foreground: '#e6e6e6', cursor: '#e6e6e6', selectionBackground: '#4a5a7a80'},
  light: {background: '#fbfbfa', foreground: '#1f1f1f', cursor: '#1f1f1f', selectionBackground: '#a8c2ff80',
    black: '#1f1f1f', red: '#c4302b', green: '#2f7d32', yellow: '#8a6d00', blue: '#2557c7', magenta: '#a33ea1', cyan: '#147a85', white: '#6b6b6b',
    brightBlack: '#5c5c5c', brightRed: '#d9473f', brightGreen: '#3a8f3e', brightYellow: '#9e7e00', brightBlue: '#3468db', brightMagenta: '#b54db3', brightCyan: '#1b8f9b', brightWhite: '#8a8a8a'},
};
const mode = () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Routes: `/` lists the profile's terminals, `/t/:id` shows one. Launcher and
// whiteboard entries open `/t/<new uuid>`, so each tab or card gets its own shell.
async function start() {
  const app = await connectApp({commands, reads, functions});

  // Keyed on the id, so navigating to another terminal mounts a fresh view.
  function TerminalRoute() {
    const params = useParams<{id: string}>();
    return <Show when={params.id} keyed>{id => <TerminalView id={id}/>}</Show>;
  }
  function TerminalView(props: {id: string}) {
    const [status, setStatus] = createSignal('Connecting…');
    const [exited, setExited] = createSignal<number | null | undefined>(undefined);
    const [closed, setClosed] = createSignal(false);
    let element!: HTMLDivElement;
    onMount(() => {
      const id = props.id;
      const term = new Terminal({fontFamily: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace', fontSize: 12, lineHeight: 1.15,
        cursorBlink: true, scrollback: 5000, theme: themes[mode()], macOptionIsMeta: true, allowProposedApi: false});
      const fit = new FitAddon();
      term.loadAddon(fit); term.open(element);
      const fitNow = () => {if (element.clientWidth && element.clientHeight) fit.fit();};
      fitNow();
      let disposed = false, offset = 0, stream: {cancel(): void} | undefined;
      // Keystrokes are sent in order, batched while a send is in flight.
      let pending = '', sending = false;
      async function flush() {
        if (sending || !pending) return;
        sending = true;
        try {while (pending && !disposed) {const data = pending.slice(0, 64 * 1024); pending = pending.slice(data.length); await app.call('input', {id, data});}}
        catch (error) {setStatus(`Input failed: ${error instanceof Error ? error.message : String(error)}`);}
        finally {sending = false;}
      }
      term.onData(data => {
        if (exited() !== undefined) {
          if (data === '\r') void restart();
          return;
        }
        pending += data; void flush();
      });
      let resizeTimer: ReturnType<typeof setTimeout> | undefined;
      term.onResize(({cols, rows}) => {clearTimeout(resizeTimer); resizeTimer = setTimeout(() => void app.call('resize', {id, cols, rows}).catch(() => {}), 60);});
      const observer = new ResizeObserver(() => fitNow()); observer.observe(element);
      const themeObserver = new MutationObserver(() => {term.options.theme = themes[mode()];});
      themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
      async function restart() {
        setExited(undefined); setStatus('Restarting…');
        await app.call('open', {id, cols: term.cols, rows: term.rows, restart: true});
        setStatus('');
      }
      // Attach, and reattach from the last offset whenever the stream ends
      // (time limits, a worker restart or a module update).
      async function attach() {
        while (!disposed) {
          try {
            const summary = await app.call('open', {id, cols: term.cols, rows: term.rows});
            if (!summary.running) setExited(summary.exitCode);
            const current = app.stream('attach', {id, offset});
            stream = current; setStatus('');
            for await (const chunk of current) {
              if (disposed) return;
              if (chunk.type === 'snapshot') {term.reset(); term.write(chunk.data); offset = chunk.next;}
              else if (chunk.type === 'output') {term.write(chunk.data); offset = chunk.next; if (exited() !== undefined) setExited(undefined);}
              else if (chunk.type === 'exit') setExited(chunk.exitCode);
              else {setClosed(true); return;}
            }
          } catch (error) {
            if (disposed) return;
            setStatus(`Reconnecting… ${error instanceof Error ? error.message : ''}`);
          }
          await wait(500);
        }
      }
      void attach();
      term.focus();
      onCleanup(() => {disposed = true; stream?.cancel(); observer.disconnect(); themeObserver.disconnect(); clearTimeout(resizeTimer); term.dispose();});
    });
    return <div class="terminal-page">
      <Show when={status() || exited() !== undefined || closed()}>
        <div class="terminal-status" role="status">
          {closed() ? 'This terminal was closed.' : exited() !== undefined ? `Process exited${exited() === null ? '' : ` with code ${exited()}`}. Press Enter to restart.` : status()}
        </div>
      </Show>
      <div class="terminal-surface" ref={element}/>
    </div>;
  }

  function Terminals() {
    const navigate = useNavigate();
    const [error, setError] = createSignal('');
    const [list, {refetch}] = createResource(() => app.call('list', {}));
    const timer = setInterval(() => void refetch(), 3000); onCleanup(() => clearInterval(timer));
    return <Content><Stack space={4}>
      <Row space={2}><Spacer/><Button size="sm" variant="primary" onClick={() => navigate(`/t/${crypto.randomUUID()}`)}>New terminal</Button></Row>
      <Show when={error() || list.error}><Box><Banner tone="danger" title="Terminal host unavailable">{error() || String(list.error)}</Banner></Box></Show>
      <Show when={list()?.length} fallback={<EmptyState icon="note" title="No terminals running" description="Open one from the new-tab launcher or a whiteboard’s add menu."/>}>
        <ListGroup label="Running terminals"><For each={list()}>{item => <ListRow title={item.title} subtitle={`${item.cwd} · ${item.running ? 'running' : `exited${item.exitCode === null ? '' : ` (${item.exitCode})`}`} · ${item.viewers} open`}
          onClick={() => navigate(`/t/${item.id}`)}
          trailing={<IconButton size="sm" variant="ghost" icon="trash" label="Close terminal" onClick={event => {event.stopPropagation(); void app.call('kill', {id: item.id}).then(() => refetch(), cause => setError(String(cause)));}}/>}/>}</For></ListGroup>
      </Show>
      <p class={styles.hint}>Terminals keep running when you switch tabs, update the module or restart Hydra. Uninstalling the module closes them.</p>
    </Stack></Content>;
  }

  render(() => <HydraRouter>
    <Route path="/t/:id" component={TerminalRoute}/>
    <Route path="*" component={Terminals}/>
  </HydraRouter>, document.getElementById('root')!);
}
void start().catch(error => {const root = document.getElementById('root')!; root.textContent = `Unable to open the terminal: ${error.message}`; root.setAttribute('role', 'alert');});
