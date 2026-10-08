import type {BrowserApi, NativeTab} from './controller';

function siteKey(url: string) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:', 'chrome-extension:'].includes(parsed.protocol)
      ? `${parsed.protocol}//${parsed.host}` : '';
  } catch { return ''; }
}

export function createTabFaviconCache() {
  const icons = new Map<string, {site: string; src: string}>();
  return {
    update(native: NativeTab[], live: ReturnType<BrowserApi['tabs']['list']>): NativeTab[] {
      const tabs = new Map(live.map(tab => [tab.id, tab]));
      const present = new Set(native.map(tab => tab.id));
      for (const id of icons.keys()) if (!present.has(id)) icons.delete(id);
      return native.map(tab => {
        const site = siteKey(tab.url);
        if (!site || icons.get(tab.id)?.site !== site) icons.delete(tab.id);
        const current = tabs.get(tab.nativeId);
        // The bridge reads URL, validity, and image together. Chromium's tab
        // API also sends default globes, which must never replace a site icon.
        // Older native builds can still render icons, but cannot retain them.
        const src = tab.faviconValid === undefined ? current?.favicon?.dataUrl : tab.faviconUrl;
        if (site && src && tab.faviconValid === true) icons.set(tab.id, {site, src});
        const retained = icons.get(tab.id)?.src;
        return {...tab, faviconUrl: retained || src};
      });
    },
  };
}
