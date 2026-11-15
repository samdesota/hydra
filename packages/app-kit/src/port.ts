import {parseWire, stringifyWire} from '@438d/hyapp/wire';
import type {AppManifest} from './protocol.ts';
import type {AppConnection, AppRouteChannel, StreamBatch} from './client.ts';
import {appRoute} from './tabs.ts';
import {applyHostTheme} from './host-theme.ts';
export function portConnection(port: MessagePort, manifest: AppManifest, installationId: string, initialRoute?: unknown): AppConnection & {navigate(path: unknown): void; currentRoute(): string} {
  let sequence = 0;
  const routeListeners = new Set<(path: string) => void>();
  // The app's own latest route; the host learns it only after a debounce.
  let current = appRoute(initialRoute) || '/';
  const route: AppRouteChannel = {initial: current,
    report(path) {const value = appRoute(path); if (value) {current = value; port.postMessage({type: 'route', path: value});}},
    follow(listener) {routeListeners.add(listener); return () => {routeListeners.delete(listener);};}};
  const navigate = (path: unknown) => {const value = appRoute(path); if (value) for (const listener of [...routeListeners]) listener(value);};
  const pending = new Map<number, {resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: ReturnType<typeof setTimeout>}>();
  const subscriptions = new Map<number, {receive: (value: unknown) => void; onError?: (error: unknown) => void}>();
  port.onmessage = event => {
    if (event.data?.type === 'navigate') {navigate(event.data.path); return;}
    if (event.data?.type === 'theme') {applyHostTheme(event.data.theme); return;}
    if (event.data?.subscription !== undefined) {
      const listener = subscriptions.get(event.data.subscription); if (!listener) return;
      if (event.data.error) listener.onError?.(new Error(event.data.error));
      else {try {listener.receive(parseWire(event.data.value));} catch (error) {listener.onError?.(error);}}
      return;
    }
    const entry = pending.get(event.data?.id); if (!entry) return;
    pending.delete(event.data.id); clearTimeout(entry.timer);
    if (event.data.error) entry.reject(new Error(event.data.error)); else {
      try {entry.resolve(parseWire(event.data.value));} catch (error) {entry.reject(error as Error);}
    }
  };
  const connection: AppConnection & {navigate(path: unknown): void; currentRoute(): string} = {manifest, installationId, route, navigate, currentRoute: () => current,
    subscribe(name, receive, onError) {
      const subscription = ++sequence;
      subscriptions.set(subscription, {receive, onError});
      void connection.call('subscribe', {subscription, name}).catch(error => {
        if (subscriptions.delete(subscription)) onError?.(error);
      });
      return () => {
        if (!subscriptions.delete(subscription)) return;
        void connection.call('unsubscribe', {subscription}).catch(error => onError?.(error));
      };
    },
    // Streams reuse subscription delivery: each notification carries a batch of
    // chunks; the final batch (done) releases the listener.
    stream(name, input, receive, onError) {
      const subscription = ++sequence;
      subscriptions.set(subscription, {onError, receive(value) {
        if ((value as StreamBatch)?.done) subscriptions.delete(subscription);
        receive(value as StreamBatch);
      }});
      void connection.call('stream', {subscription, name, input}).catch(error => {
        if (subscriptions.delete(subscription)) onError?.(error);
      });
      return () => {
        if (!subscriptions.delete(subscription)) return;
        void connection.call('unsubscribe', {subscription}).catch(() => {});
      };
    }, call(operation, input) {
    if (pending.size >= 64) return Promise.reject(new Error('Too many pending app requests'));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {pending.delete(id); reject(new Error('App host disconnected. Reopen the app.'));}, 35000);
      pending.set(id, {resolve, reject, timer}); port.postMessage({id, operation, input: stringifyWire(input ?? null)});
    });
  }};
  return connection;
}
