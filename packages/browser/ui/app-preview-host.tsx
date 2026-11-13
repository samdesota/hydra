import {For, Show, createSignal, type Accessor, type Setter} from 'solid-js';
import {render} from 'solid-js/web';
// @ts-ignore Chromium-provided bridge
import {sendWithPromise, addWebUiListener} from 'chrome://resources/js/cr.js';
import {AppFrame, type AppEvents, type AppFrameControl} from '../../app-kit/src/frame';
import {browserAgentTransport} from '../../agents/src/client';
import {boardRpc} from '../../whiteboard/src/bridge';

// Hydra's hidden preview renderer. The browser keeps this page in an offscreen,
// windowless WebContents and never shows it to the user. Agents render, drive
// and capture unpublished app previews here through the app service queue.
type Command = {app: string; route?: string; width?: number; height?: number; theme?: 'light' | 'dark'; reset?: boolean; capture?: boolean; act?: unknown};
// Matches the native capture surface; larger requests are clamped.
const MAX_WIDTH = 1600, MAX_HEIGHT = 1600;
// Previews kept mounted at once; the least recently used is remounted on demand.
const MAX_VIEWS = 4;
const clamp = (value: number | undefined, fallback: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, Number.isFinite(value) ? value! : fallback)));
const frames = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// One mounted app per preview installation. Each keeps its own route, size,
// theme and in-app UI state, so agents previewing different working copies
// do not disturb each other. Only the active view sits in the capture area.
type View = {
  app: string; used: number; control?: AppFrameControl; settledAt: number; waiters: Set<() => void>;
  mount: Accessor<number>; setMount: Setter<number>;
  route: Accessor<string>; setRoute: Setter<string>;
  size: Accessor<{width: number; height: number}>; setSize: Setter<{width: number; height: number}>;
  theme: Accessor<'light' | 'dark' | undefined>; setTheme: Setter<'light' | 'dark' | undefined>;
};
function createView(app: string, route: string): View {
  const [mount, setMount] = createSignal(1), [current, setRoute] = createSignal(route);
  const [size, setSize] = createSignal({width: 900, height: 760}), [theme, setTheme] = createSignal<'light' | 'dark' | undefined>();
  return {app, used: 0, settledAt: 0, waiters: new Set(), mount, setMount, route: current, setRoute, size, setSize, theme, setTheme};
}
// Resolves true once the view's app reports a quiet DOM after `since`, false on timeout.
function settled(view: View, since: number, timeout: number) {
  return new Promise<boolean>(resolve => {
    if (view.settledAt > since) return resolve(true);
    const wake = () => {if (view.settledAt > since) finish(true);};
    const timer = setTimeout(() => finish(false), timeout);
    const finish = (value: boolean) => {clearTimeout(timer); view.waiters.delete(wake); resolve(value);};
    view.waiters.add(wake);
  });
}

export async function startAppPreviewHost() {
  document.title = 'Hydra app preview renderer';
  document.querySelector('webui-browser-app')?.remove();
  for (const element of [document.documentElement, document.body]) {element.style.margin = '0'; element.style.overflow = 'hidden';}
  const transport = browserAgentTransport(message => sendWithPromise('hydraAgentRequest', message), true);
  const rpc = boardRpc(transport, '/apps');
  const listeners = new Set<(event: any) => void>();
  const [views, setViews] = createSignal<View[]>([]);
  const [active, setActive] = createSignal<string>();
  const remove = (app: string) => setViews(list => list.filter(view => view.app !== app));
  addWebUiListener('hydra-app-event', (json: string) => {
    const event = JSON.parse(json);
    if (event.previewHost) void drain();
    if (typeof event.previewClosed === 'string') remove(event.previewClosed);
    for (const listener of listeners) listener(event);
  });
  const events: AppEvents = receive => {listeners.add(receive); return () => {listeners.delete(receive);};};
  const appSource = (code: string) => 'chrome-untrusted://hydra-app/?' + encodeURIComponent(code);

  function viewFor(command: Command) {
    let view = views().find(item => item.app === command.app);
    if (!view) {
      view = createView(command.app, command.route || '/');
      const kept = [...views()].sort((a, b) => b.used - a.used).slice(0, MAX_VIEWS - 1);
      setViews([...kept, view]);
      return {view, fresh: true};
    }
    if (command.reset) {
      view.control = undefined; view.settledAt = 0;
      view.setRoute(command.route || '/'); view.setMount(value => value + 1);
      return {view, fresh: true};
    }
    return {view, fresh: false};
  }

  async function run(command: Command) {
    const {view, fresh} = viewFor(command);
    view.used = performance.now();
    // Omitted dimensions and theme keep the view's last ones, so actions don't reflow the app.
    const width = clamp(command.width, view.size().width, 240, MAX_WIDTH), height = clamp(command.height, view.size().height, 200, MAX_HEIGHT);
    if (command.theme) view.setTheme(command.theme);
    view.setSize({width, height});
    setActive(command.app);
    let start = performance.now(), ready = true;
    if (fresh) ready = await settled(view, start, 15000);
    else if (command.route && command.route !== view.route()) {
      view.setRoute(command.route);
      ready = await settled(view, start, 2000);
    } else ready = await settled(view, start, 400) || view.settledAt > 0;
    let action: unknown;
    if (command.act) {
      if (!view.control) throw new Error('The preview app is not running; check apps_logs for startup errors.');
      start = performance.now();
      action = await view.control.act(command.act);
      ready = await settled(view, start, 1500);
    }
    let png: string | undefined;
    if (command.capture) {
      // Let the out-of-process app frame paint its latest layout.
      await frames(); await delay(150);
      png = await sendWithPromise('hydraPreviewCapture', width, height);
    }
    return {width, height, route: view.route(), settled: ready, ...(action !== undefined ? {action} : {}), ...(png ? {png} : {})};
  }

  let draining = false, again = false;
  async function drain() {
    if (draining) {again = true; return;}
    draining = true;
    try {
      do {
        again = false;
        const commands = await rpc<{id: string; command: Command}[]>({type: 'previewHost.next'});
        for (const {id, command} of commands) {
          try {await rpc({type: 'previewHost.result', id, result: await run(command)});}
          catch (error) {await rpc({type: 'previewHost.result', id, error: error instanceof Error ? error.message : String(error)}).catch(() => {});}
        }
        if (commands.length) again = true;
      } while (again);
    } catch (error) {console.error('Preview renderer failed to read commands', error);}
    finally {draining = false;}
  }

  const mount = document.createElement('main');
  document.body.append(mount);
  // Inactive views stay mounted (keeping their state) but are parked outside the capture area.
  render(() => <For each={views()}>{view => <div class="app-preview-host" data-theme={view.theme() ?? ''} style={{position: 'fixed', top: '0',
    left: active() === view.app ? '0' : `-${MAX_WIDTH + 100}px`, width: `${view.size().width}px`, height: `${view.size().height}px`,
    overflow: 'hidden', background: 'var(--ds-app-bg, var(--ds-surface))'}}>
    <Show when={view.mount()} keyed>{(_mount: number) => <AppFrame id={view.app} route={view.route()} onRoute={view.setRoute} rpc={rpc} events={events} previewSource={appSource}
      onSettled={() => {view.settledAt = performance.now(); for (const wake of [...view.waiters]) wake();}} control={value => {view.control = value;}}/>}</Show>
  </div>}</For>, mount);
  document.documentElement.dataset.hydraReady = 'true';
  void drain();
}
