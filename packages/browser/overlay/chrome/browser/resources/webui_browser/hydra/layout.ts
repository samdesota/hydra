import type {ContentRegionElement} from '../content_region.js';
import type {HydraApi} from './api.js';
// Move/resize live surfaces with CSS. Never detach their DOM nodes: detaching
// tears down Chromium's embedding connector and can interrupt tab input.
import {diagnostic} from './api.js';

export function createLayout(api: HydraApi, region: ContentRegionElement) {
  let panes: string[] = [];
  let managed: (string | null)[] | null = null;
  let onPaneFocus: ((id: string) => boolean) | undefined;
  // Widths of managed panes as fractions of the region; equal shares when absent.
  let fractions: number[] | null = null;
  // Managed panes that draw their page from the top, with no navigation bar above.
  let bare: boolean[] = [];
  let ratio = 0.5;
  let selectedPane = 0;
  let frame = 0;
  const focusListeners = new WeakSet();

  function render() {
    frame = 0;
    const tabs = api.tabs.list();
    panes = panes.filter(id => tabs.some(tab => tab.id === id));
    if (panes.length < 2) panes = [];
    const active = tabs.find(tab => tab.isActive);
    if (panes.length && active) {
      const index = panes.indexOf(active.id);
      if (index === -1) panes[selectedPane] = active.id;
      else selectedPane = index;
    }
    const visiblePanes = managed ?? panes;
    for (const view of region.shadowRoot.querySelectorAll('cr-tab-webview')) {
      if (view.dataset['hydraEmbedded']) continue;
      const index = visiblePanes.indexOf(view.tabId);
      if (index !== -1) {
        const widths = managed ? (fractions?.length === managed.length ? fractions : managed.map(() => 1 / managed!.length))
          : [ratio, 1 - ratio];
        const left = widths.slice(0, index).reduce((sum, width) => sum + width, 0);
        // The shell sets --hydra-pane-bar to the height of its per-pane navigation bar.
        const top = managed && bare[index] ? '0px' : 'var(--hydra-pane-bar, 0px)';
        Object.assign(view.style, {
          visibility: 'visible', position: 'absolute', top, bottom: '0',
          left: `${left * 100}%`, width: `${(widths[index] ?? 0) * 100}%`,
          height: `calc(100% - ${top})`, boxSizing: 'border-box',
          borderLeft: index > 0 ? '1px solid var(--ds-border)' : 'none',
        });
      } else {
        view.removeAttribute('style');
        if (managed || panes.length) view.style.visibility = 'hidden';
      }
      if (!focusListeners.has(view)) {
        focusListeners.add(view);
        view.addEventListener('focusin', () => {
          if (view.dataset['hydraEmbedded']) return;
          const tab = api.tabs.list().find(item => item.id === view.tabId);
          if (tab && managed && onPaneFocus && !onPaneFocus(tab.id)) return;
          if (tab && !tab.isActive) api.tabs.activate(tab.id).catch(console.error);
        });
      }
    }
    region.dataset['hydraLayout'] = visiblePanes.length > 1 ? 'split' : 'single';
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }
  api.changes.addEventListener('change', schedule);
  new MutationObserver(schedule).observe(region.shadowRoot, {childList: true});
  // Upstream updates active classes independently of our observer stream.
  region.addEventListener('focusin', schedule);
  schedule();

  return Object.freeze({
    showPanes(ids: (string | null)[], focus?: (id: string) => boolean, widths?: number[], barePanes: boolean[] = []) {
      // Keep an explicit diagnostic split until single(), closure, or a stack split.
      if (managed === null && panes.length > 1 && ids.length < 2) return;
      panes = [];
      managed = [...ids];
      onPaneFocus = focus;
      fractions = widths ? [...widths] : null;
      bare = [...barePanes];
      render();
    },
    split(leftId: string, rightId: string, fraction = 0.5) {
      if (leftId === rightId) throw new Error('Choose two different tabs');
      const ids = new Set(api.tabs.list().map(tab => tab.id));
      if (!ids.has(leftId) || !ids.has(rightId)) throw new Error('Unknown split tab');
      if (!Number.isFinite(fraction) || fraction < 0.2 || fraction > 0.8) {
        throw new Error('Split ratio must be between 0.2 and 0.8');
      }
      managed = null;
      panes = [leftId, rightId];
      ratio = fraction;
      render();
      diagnostic('layout-split', {panes, ratio});
    },
    single() {
      managed = null;
      panes = [];
      render();
      diagnostic('layout-single');
    },
    state: () => ({panes: [...(managed ?? panes)], ratio, fractions: fractions ? [...fractions] : null}),
  });
}
