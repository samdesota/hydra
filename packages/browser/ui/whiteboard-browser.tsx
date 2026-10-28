import {AddressBar} from './address-bar';
import type {AddressSearch} from './address-results';
import {createEffect, createSignal, onCleanup, onMount, Show} from 'solid-js';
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
  snapshot: () => Promise<{nativeId: string; url: string; title: string}[]>;
}) {
  let host!: HTMLDivElement;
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
      setHistory(state);
      setPage({url: tab.url, title: tab.title});
      if (tab.url && tab.url !== props.card().content) props.onNavigate(tab.url);
    } catch (cause) {report(cause);}
  }
  onMount(() => {
    props.changes.addEventListener('change', refresh);
    void props.ensure(props.card().id, props.card().content || 'about:blank').then(id => {
      bound = id;
      const attach = (attempt = 0) => {
        if (disposed) {props.api.park(id); return;}
        if (!props.api.surface(id)) {
          if (attempt > 300) {report('Browser surface did not become ready'); return;}
          frame = requestAnimationFrame(() => attach(attempt + 1)); return;
        }
        try {props.api.mount(id, host); setNativeId(id); void refresh();} catch (cause) {report(cause);}
      };
      attach();
    }).catch(report);
  });
  createEffect(() => {
    const id = nativeId(), active = props.active();
    const surface = id && props.api.surface(id);
    if (surface) {surface.inert = !active; surface.style.pointerEvents = active ? 'auto' : 'none';}
  });
  onCleanup(() => {
    disposed = true; revision++; cancelAnimationFrame(frame);
    props.changes.removeEventListener('change', refresh);
    // Park before Solid removes the card. Switching boards retains the live
    // page, form values and history without detaching the native connector.
    if (bound) props.api.park(bound);
  });
  async function navigate(action: 'back' | 'forward') {
    const id = nativeId(); if (!id) return;
    setError('');
    try {
      await props.api[action](id);
    } catch (cause) {report(cause);}
  }
  return <div class="wb-browser">
    <nav class="wb-browser-navigation" aria-label="Browser card navigation">
      <button type="button" aria-label="Back" disabled={!history().canGoBack} onClick={() => void navigate('back')}>←</button>
      <button type="button" aria-label="Forward" disabled={!history().canGoForward} onClick={() => void navigate('forward')}>→</button>
      <AddressBar identity={nativeId()} url={page().url} title={page().title} label="Browser address" disabled={!nativeId()}
        search={props.search} navigate={url => props.api.navigate(nativeId(), url)}/>
    </nav>
    <div ref={host} class="wb-browser-surface"/>
    <Show when={error()}><div class="wb-browser-error" role="alert">{error()}</div></Show>
  </div>;
}
