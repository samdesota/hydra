import {stringifyWire} from '@438d/hyapp/wire';
import {createEffect, createResource, createSignal, on, onCleanup, Show, untrack} from 'solid-js';
import type {AppAppearance} from './appearance.ts';
import type {AppManifest} from './protocol.ts';
import {webLink} from './links.ts';
import {appRoute} from './tabs.ts';
import {readHostTheme} from './host-theme.ts';
export type AppRpc = <T = unknown>(value: unknown) => Promise<T>;
export type AppEvent = {capability?: string; subscription?: number; error?: string; refresh?: boolean; appId?: string; appearance?: AppAppearance};
export type AppEvents = (receive: (event: AppEvent) => void) => () => void;
// `route` is the app's saved in-app route (from its tab or card URL). Route
// changes reported by the app reach `onRoute` (debounced, flushed on close) so
// the host can persist them; later `route` changes navigate the running app.
/** Host-side control of a running app view, used by Hydra's hidden preview renderer and by agents controlling app tabs. */
// `settled` turns true once the connected app first reports a quiet DOM (it has rendered).
export type AppFrameControl = {act(action: unknown): Promise<unknown>; frame(): HTMLIFrameElement | undefined; running(): boolean; settled(): boolean};
export function AppFrame(props: {id: string; route?: string; onRoute?: (route: string) => void; onName?: (name: string) => void; rpc: AppRpc; events: AppEvents; previewSource: (code: string) => string; openLink?: (url: string) => void;
  onSettled?: () => void; control?: (control: AppFrameControl) => void}) {
  let disposed = false, capability: string | undefined, port: MessagePort | undefined, frame: HTMLIFrameElement | undefined, sentTheme = '';
  // Apps follow Hydra's light/dark theme and workspace hue, live.
  const sendTheme = () => {
    if (!frame || !port) return;
    const theme = readHostTheme(frame), key = `${theme.mode}:${theme.hue}`;
    if (key !== sentTheme) {sentTheme = key; port.postMessage({type: 'theme', theme});}
  };
  const themeObserver = new MutationObserver(sendTheme);
  const observeTheme = (element: HTMLIFrameElement) => {
    frame = element; themeObserver.disconnect();
    const root = element.getRootNode(), host = root instanceof ShadowRoot ? root.host : undefined;
    // A scoped [data-theme] ancestor (e.g. one preview among several) overrides the document.
    const scoped = element.parentElement?.closest('[data-theme]');
    for (const target of [document.documentElement, host, scoped]) if (target) themeObserver.observe(target, {attributes: true, attributeFilter: ['data-theme', 'style']});
  };
  let currentRoute = appRoute(untrack(() => props.route)) || '/', pendingRoute: string | undefined, routeTimer: ReturnType<typeof setTimeout> | undefined;
  // Routes we reported that the host has not echoed back through `route` yet.
  const unechoed: string[] = [];
  const flushRoute = () => {
    clearTimeout(routeTimer); routeTimer = undefined; const route = pendingRoute; pendingRoute = undefined;
    if (route && props.onRoute) {unechoed.push(route); if (unechoed.length > 20) unechoed.shift(); props.onRoute(route);}
  };
  const reportRoute = (route: string) => {
    if (route === currentRoute) return;
    currentRoute = pendingRoute = route; clearTimeout(routeTimer); routeTimer = setTimeout(flushRoute, 250);
  };
  createEffect(on(() => appRoute(props.route) || '/', route => {
    const echoed = unechoed.indexOf(route);
    if (echoed >= 0) {unechoed.splice(0, echoed + 1); return;}
    if (route === currentRoute || pendingRoute) return;
    currentRoute = route; port?.postMessage({type: 'navigate', path: route});
  }, {defer: true}));
  let initialized = false, loadGeneration = 0, rendered = false;
  const [failure, setFailure] = createSignal('');
  let actionSequence = 0;
  const actions = new Map<number, {resolve: (value: unknown) => void; reject: (error: Error) => void}>();
  props.control?.({frame: () => frame, running: () => !!port && !disposed, settled: () => !!port && !disposed && rendered, act(action) {
    if (!port) return Promise.reject(new Error('The app is not running yet'));
    const id = ++actionSequence, target = port;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {actions.delete(id); reject(new Error('The app did not respond to the action'));}, 10000);
      actions.set(id, {resolve: value => {clearTimeout(timer); resolve(value);}, reject: error => {clearTimeout(timer); reject(error);}});
      target.postMessage({type: 'preview-action', id, action});
    });
  }});
  const [name, setName] = createSignal('');
  const deliveries = new Map<number, Promise<void>>();
  const stopEvents = props.events(event => {
    if (event.appId === props.id && event.appearance) {setName(event.appearance.name); props.onName?.(event.appearance.name);}
    if (event.error) {port?.close(); setFailure(event.error); return;}
    if (event.refresh && event.capability === capability) {void refetch(); return;}
    if (event.capability !== capability || !Number.isSafeInteger(event.subscription)) return;
    const bound = capability, target = port, subscription = event.subscription!;
    // Keep chunked deliveries ordered even when a later, smaller snapshot could
    // otherwise finish downloading before an earlier one.
    const delivery = (deliveries.get(subscription) ?? Promise.resolve()).then(async () => {
      if (disposed || bound !== capability) return;
      try {
        const value = await props.rpc({type: 'call', capability: bound, operation: 'subscription.read', input: stringifyWire({subscription})});
        if (!disposed && bound === capability) target?.postMessage({subscription, value});
      } catch (error) {if (!disposed && bound === capability) target?.postMessage({subscription, error: String(error)});}
    });
    deliveries.set(subscription, delivery);
    void delivery.then(() => {if (deliveries.get(subscription) === delivery) deliveries.delete(subscription);});
  });
  const [bundle, {refetch}] = createResource(() => props.id, async id => {
    const generation = ++loadGeneration;
    props.onName?.('');
    port?.close(); if (capability) await props.rpc({type: 'close', capability});
    initialized = false; setFailure('');
    const result = await props.rpc<{id: string; manifest: AppManifest; bootstrap: string; code: string; css: string; capability: string}>({type: 'open', id});
    if (disposed || generation !== loadGeneration) {void props.rpc({type: 'close', capability: result.capability}); return;}
    capability = result.capability; setName(result.manifest.name); props.onName?.(result.manifest.name); return result;
  });
  onCleanup(() => {themeObserver.disconnect(); flushRoute(); disposed = true; stopEvents(); port?.close(); if (capability) void props.rpc({type: 'close', capability}).catch(() => {});});
  return <Show when={!bundle.error && !failure()} fallback={<div role="alert">{failure() || String(bundle.error?.message || bundle.error)}</div>}>
    <Show when={bundle()} keyed fallback={<p>Opening app…</p>}>{value => <iframe title={name()} sandbox="allow-scripts" referrerpolicy="no-referrer"
      style={{width: '100%', height: '100%', border: '0', display: 'block'}}
      src={props.previewSource(`<div id="root"></div><script>${value.bootstrap.replace(/<\/script/gi, '<\\/script')}</script>`)}
      onLoad={event => {
        if (initialized) {port?.close(); void props.rpc({type: 'close', capability: value.capability}); setFailure('The app navigated away. Reopen it to reconnect.'); return;}
        initialized = true;
        observeTheme(event.currentTarget);
        port?.close(); const channel = new MessageChannel(); port = channel.port1; rendered = false;
        const bound = value.capability; let pending = 0;
        channel.port1.onmessage = async ({data}) => {
          if (data?.type === 'route') {
            // The app document is untrusted: accept only a bounded relative route.
            const route = !disposed ? appRoute(data.path) : undefined;
            if (route) reportRoute(route);
            return;
          }
          if (data?.type === 'settled') {rendered = true; if (!disposed) props.onSettled?.(); return;}
          if (data?.type === 'preview-action-result') {
            const entry = actions.get(data.id); actions.delete(data.id);
            if (entry) typeof data.error === 'string' ? entry.reject(new Error(data.error)) : entry.resolve(data.result);
            return;
          }
          if (data?.type === 'open-link') {
            // Re-check here: the app document is untrusted.
            const url = !disposed && typeof data.url === 'string' ? webLink(data.url) : undefined;
            if (url) props.openLink?.(url);
            return;
          }
          if (disposed || !Number.isSafeInteger(data?.id) || typeof data?.operation !== 'string' || typeof data?.input !== 'string') return;
          if (++pending > 64) {pending--; channel.port1.postMessage({id: data.id, error: 'Too many pending requests'}); return;}
          try {
            const result = await props.rpc({type: 'call', capability: bound, operation: data.operation, input: data.input});
            if (!disposed) channel.port1.postMessage({id: data.id, value: result});
          } catch (error) {if (!disposed) channel.port1.postMessage({id: data.id, error: error instanceof Error ? error.message : String(error)});}
          finally {pending--;}
        };
        // The token stays in this privileged closure; the app gets only its port.
        const theme = readHostTheme(event.currentTarget); sentTheme = `${theme.mode}:${theme.hue}`;
        event.currentTarget.contentWindow?.postMessage({type: 'hydra-app-connect', id: value.id, manifest: value.manifest, route: currentRoute,
          code: value.code, css: value.css, theme}, '*', [channel.port2]);
      }}/>}</Show>
  </Show>;
}
