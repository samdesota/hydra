import type {Tab, Container} from '/tab_strip_api/tab_strip_api_data_model.mojom-webui.js';
import type {WebuiBrowserAppElement} from '../app.js';
// All dependencies on experimental Chromium APIs live in this adapter.
import {TabStripService} from '/tab_strip_api/tab_strip_api.mojom-webui.js';
import {TabStripObservation} from '/tab_strip_api/tab_strip_observation.js';
import {browserProxyFactory, GuestHandlerRemote} from '../browser.mojom-webui.js';

export function diagnostic(event: string, detail: Record<string, unknown> = {}) {
  console.info('[hydra] ' + JSON.stringify({event, time: performance.now(), ...detail}));
}

export async function connect(app: WebuiBrowserAppElement) {
  const service = TabStripService.getRemote();
  const tabs = new Map<string, Tab>();
  const embedded = new Map<string, HTMLElement>();
  const guests = new Map<string, GuestHandlerRemote>();
  const changes = new EventTarget();
  const region = app.$.contentRegion;
  const emit = () => changes.dispatchEvent(new Event('change'));
  const remember = (tab: Tab) => tabs.set(tab.id, {...tab});
  const walk = (node: Container) => {
    if (node.data.tab) remember(node.data.tab);
    for (const child of node.children || []) walk(child);
  };
  const observer = new TabStripObservation({
    onTabsCreated(event) {
      for (const item of event.tabs) remember(item.tab);
      emit();
    },
    onNodesClosed(event) {
      for (const id of event.nodeIds) {
        tabs.delete(id);
        embedded.delete(id);
        guests.get(id)?.$.close();
        guests.delete(id);
      }
      emit();
    },
    onDataChanged(event) {
      if (event.tab) remember(event.tab.data);
      emit();
    },
    onCollectionCreated() { emit(); },
    onNodeMoved() { emit(); },
  });
  const snapshot = await service.getTabs();
  walk(snapshot.tabStrip);
  observer.bind(snapshot.stream.handle);

  function requireTab(id: string) {
    const tab = tabs.get(id);
    if (!tab) throw new Error(`Unknown tab: ${id}`);
    return tab;
  }

  function surface(id: string) {
    requireTab(id);
    return embedded.get(id) || [...region.shadowRoot.querySelectorAll('cr-tab-webview')]
        .find(view => view.tabId === id) || null;
  }

  async function guest(id: string) {
    requireTab(id);
    if (!guests.has(id)) {
      const remote = new GuestHandlerRemote();
      await browserProxyFactory.getInstance().handler.getGuestIdForTabId(
          id, remote.$.bindNewPipeAndPassReceiver());
      // A tab can close while its interface is being bound.
      if (!tabs.has(id)) {
        remote.$.close();
        throw new Error('Tab closed while binding navigation interface');
      }
      guests.set(id, remote);
    }
    return guests.get(id)!;
  }

  const api = Object.freeze({
    version: 1,
    changes,
    tabs: Object.freeze({
      list: () => [...tabs.values()].map(tab => ({...tab})),
      async create(url = 'chrome://newtab/') {
        const tab = await service.createTabAt(null, url);
        diagnostic('tab-created', {id: tab.id});
        return {...tab};
      },
      async activate(id: string) {
        requireTab(id);
        await service.activateTab(id);
      },
      async close(id: string) {
        requireTab(id);
        await service.closeNodes([id]);
        diagnostic('tab-closed', {id});
      },
      async navigate(id: string, url: string) {
        const parsed = new URL(url);
        if (!['http:', 'https:', 'about:', 'chrome:', 'chrome-extension:'].includes(parsed.protocol)) {
          throw new Error('Unsupported navigation protocol');
        }
        (await guest(id)).navigate(parsed.href);
      },
      async back(id: string) { (await guest(id)).goBack(); },
      async forward(id: string) { (await guest(id)).goForward(); },
      async reload(id: string) { (await guest(id)).reload(); },
      async history(id: string) {
        const remote = await guest(id);
        const [back, forward] = await Promise.all([remote.canGoBack(), remote.canGoForward()]);
        return {canGoBack: back.canGoBack, canGoForward: forward.canGoForward};
      },
      surface,
      mount(id: string, host: HTMLElement) {
        const view = surface(id);
        if (!view) throw new Error('Browser surface is not ready');
        if (!host.isConnected || !('moveBefore' in host)) throw new Error('State-preserving browser embedding is unavailable');
        // Atomic moves keep the surface connector alive. appendChild/remove
        // would detach it and break input routing.
        embedded.set(id, view);
        view.dataset['hydraEmbedded'] = 'true';
        Object.assign(view.style, {position: 'absolute', inset: '0', width: '100%', height: '100%',
          visibility: 'visible', border: '0'});
        host.moveBefore(view, null);
      },
      park(id: string) {
        const view = embedded.get(id);
        if (!view) return;
        view.style.visibility = 'hidden';
        view.inert = true;
        region.shadowRoot.moveBefore(view, null);
      },
    }),
  });
  diagnostic('api-connected', {tabs: tabs.size});
  return {api, region};
}

export type HydraApi = Awaited<ReturnType<typeof connect>>['api'];
