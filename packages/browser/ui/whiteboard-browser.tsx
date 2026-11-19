import {WhiteboardLinkContext} from '../../whiteboard/src/link-menu';
// @ts-ignore Chromium-provided bridge
import {sendWithPromise, addWebUiListener, removeWebUiListener} from 'chrome://resources/js/cr.js';
import {AddressBar} from './address-bar';
import {BrowserControls} from './browser-controls';
import type {AddressSearch} from './address-results';
import {createSignal, onCleanup, onMount, Show, useContext} from 'solid-js';
import type {BrowserRenderer} from '../../whiteboard/src/editor';
import {type NavigationApi} from './navigation';

interface EmbeddedApi extends NavigationApi {
  surface(id: string): HTMLElement | null;
  mount(id: string, host: HTMLElement): void;
  park(id: string): void;
}
export function WhiteboardBrowser(props: Parameters<BrowserRenderer>[0] & {
  search: AddressSearch; api: EmbeddedApi; changes: EventTarget;
  ensure: (id: string, url: string) => Promise<string>;
  snapshot: () => Promise<{nativeId: string; url: string; title: string; whiteboardLinks?: boolean}[]>;
  /** Reports the page title as it changes (floating windows show it). */
  onTitle?: (title: string) => void;
  /** Hydra's own pages (agent conversations) show no navigation controls. */
  bare?: boolean;
}) {
  let host!: HTMLDivElement;
  const links = useContext(WhiteboardLinkContext);
  let routing = false;
  let listener: unknown;
  let disposed = false;
  let bound: string | undefined;
  let frame = 0, revision = 0;
  const [nativeId, setNativeId] = createSignal('');
  const [page, setPage] = createSignal({url: props.card().content, title: ''});
  const [history, setHistory] = createSignal({canGoBack: false, canGoForward: false});
  const [error, setError] = createSignal('');
  const report = (cause: unknown) => {if (!disposed) setError(String(cause instanceof Error ? cause.message : cause));};
  async function refresh() {
    const id = nativeId(), request = ++revision;
    if (!id) return;
    try {
      const [tabs, state] = await Promise.all([props.snapshot(), props.api.history(id)]);
      if (disposed || request !== revision) return;
      const tab = tabs.find(tab => tab.nativeId === id);
      if (!tab) {setError('This browser was closed. Reopen the board to restore it.'); return;}
      if (links && tab.whiteboardLinks && !routing) {
        routing = true;
        await sendWithPromise('hydraWhiteboardLinks', id, true);
        if (disposed || request !== revision) return;
      }
      setHistory(state);
      setPage({url: tab.url, title: tab.title});
      if (tab.title) props.onTitle?.(tab.title);
      // Cards that block autoplay open blank before loading their URL; never save that placeholder.
      if (tab.url && tab.url !== 'about:blank' && tab.url !== props.card().content) props.onNavigate(tab.url);
    } catch (cause) {report(cause);}
  }
  onMount(() => {
    listener = addWebUiListener('hydra-whiteboard-link', (event: {id: string; url: string; x: number; y: number}) => {
      if (event.id !== nativeId() || disposed) return;
      const rect = host.getBoundingClientRect();
      const point = event.x >= rect.left && event.x <= rect.right && event.y >= rect.top && event.y <= rect.bottom
        ? {x: event.x, y: event.y} : {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
      // A conversation card keeps its conversation: links open as tabs or cards, never inline.
      links?.open(event.url, point, host, props.bare ? undefined : url => {setError(''); props.api.navigate(event.id, url).catch(report);});
    });
    props.changes.addEventListener('change', refresh);
    void props.ensure(props.card().id, props.card().content || 'about:blank').then(id => {
      bound = id;
      const attach = (attempt = 0) => {
        if (disposed) {props.api.park(id); return;}
        if (!props.api.surface(id)) {
          if (attempt > 300) {report('Browser surface did not become ready'); return;}
          frame = requestAnimationFrame(() => attach(attempt + 1)); return;
        }
        try {
          const surface = props.api.surface(id)!;
          surface.inert = false; surface.style.pointerEvents = 'auto';
          props.api.mount(id, host); setNativeId(id); void refresh();
        } catch (cause) {report(cause);}
      };
      attach();
    }).catch(report);
  });
  onCleanup(() => {
    disposed = true; revision++;
    if (listener) removeWebUiListener(listener);
    if (routing && nativeId()) void sendWithPromise('hydraWhiteboardLinks', nativeId(), false).catch(() => {});
    cancelAnimationFrame(frame);
    props.changes.removeEventListener('change', refresh);
    // Park before Solid removes the card. Switching boards retains the live
    // page, form values and history without detaching the native connector.
    if (bound) props.api.park(bound);
  });
  async function navigate(action: 'back' | 'forward' | 'reload') {
    const id = nativeId(); if (!id) return;
    setError('');
    try {
      await props.api[action](id);
    } catch (cause) {report(cause);}
  }
  return <div class="wb-browser" classList={{'wb-browser-bare': !!props.bare}}>
    <Show when={!props.bare}><nav class="wb-browser-navigation" aria-label="Browser card navigation">
      <BrowserControls history={history()} disabled={!nativeId()} navigate={action => void navigate(action)}/>
      <AddressBar display="title-url" identity={nativeId()} url={page().url} title={page().title} label="Browser address" disabled={!nativeId()}
        search={props.search} navigate={url => props.api.navigate(nativeId(), url)}/>
    </nav></Show>
    <div ref={host} class="wb-browser-surface" tabindex="-1"/>
    <Show when={error()}><div class="wb-browser-error" role="alert">{error()}</div></Show>
  </div>;
}
