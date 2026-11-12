// The opaque app document cannot open popups, and following a link would
// replace the app itself. Hand web links to the host, which opens a browser tab.
export function webLink(value: string | URL | undefined | null, base?: string): string | undefined {
  if (value === undefined || value === null || value === '') return;
  try {
    const url = new URL(String(value), base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {return;}
}

export function enableAppLinks(open: (url: string) => void) {
  const follow = (event: MouseEvent) => {
    if (event.defaultPrevented || (event.type === 'click' ? event.button !== 0 : event.button !== 1)) return;
    const anchor = (event.target as Element)?.closest?.('a[href],area[href]') as HTMLAnchorElement | HTMLAreaElement | null;
    if (!anchor || anchor.hasAttribute('download')) return;
    const href = anchor.getAttribute('href') || '';
    // Same-document fragments scroll within the app as usual.
    if (href.startsWith('#')) return;
    event.preventDefault();
    const url = webLink(anchor.href, document.baseURI);
    if (url) open(url);
  };
  addEventListener('click', follow);
  addEventListener('auxclick', follow);
  window.open = (target?: string | URL) => {
    const url = webLink(target, document.baseURI);
    if (url) open(url);
    return null;
  };
}
