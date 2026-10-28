import type {ContentRegionElement} from '../content_region.js';
import type {HydraApi} from './api.js';
// Move/resize live surfaces with CSS. Never detach their DOM nodes: detaching
// tears down Chromium's embedding connector and can interrupt tab input.
import {diagnostic} from './api.js';

export function createLayout(api: HydraApi, region: ContentRegionElement) {
  let panes: string[] = [];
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
    for (const view of region.shadowRoot.querySelectorAll('cr-tab-webview')) {
      if (view.dataset['hydraEmbedded']) continue;
      const index = panes.indexOf(view.tabId);
      if (index !== -1) {
        Object.assign(view.style, {
          visibility: 'visible', position: 'absolute', top: '0', bottom: '0',
          left: index === 0 ? '0' : `${ratio * 100}%`,
          width: `${(index === 0 ? ratio : 1 - ratio) * 100}%`,
          height: '100%', boxSizing: 'border-box',
          borderLeft: index === 1 ? '1px solid #9aadb9' : 'none',
        });
      } else {
        view.removeAttribute('style');
        if (panes.length) view.style.visibility = 'hidden';
      }
      if (!focusListeners.has(view)) {
        focusListeners.add(view);
        view.addEventListener('focusin', () => {
          if (view.dataset['hydraEmbedded']) return;
          const tab = api.tabs.list().find(item => item.id === view.tabId);
          if (tab && !tab.isActive) api.tabs.activate(tab.id).catch(console.error);
        });
      }
    }
    region.dataset['hydraLayout'] = panes.length ? 'split' : 'single';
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
    split(leftId: string, rightId: string, fraction = 0.5) {
      if (leftId === rightId) throw new Error('Choose two different tabs');
      const ids = new Set(api.tabs.list().map(tab => tab.id));
      if (!ids.has(leftId) || !ids.has(rightId)) throw new Error('Unknown split tab');
      if (!Number.isFinite(fraction) || fraction < 0.2 || fraction > 0.8) {
        throw new Error('Split ratio must be between 0.2 and 0.8');
      }
      panes = [leftId, rightId];
      ratio = fraction;
      render();
      diagnostic('layout-split', {panes, ratio});
    },
    single() {
      panes = [];
      render();
      diagnostic('layout-single');
    },
    state: () => ({panes: [...panes], ratio}),
  });
}
