export function navigationUrl(input: string): string {
  const value = input.trim();
  if (!value) throw new Error('Enter a URL');
  // Hostnames with ports are addresses, not URL schemes.
  const hostWithPort = /^(localhost|[^/:\s]+\.[^/:\s]+):\d+(?:[/?#]|$)/i.test(value);
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(value) && !hostWithPort;
  let url: URL;
  try { url = new URL(hasScheme ? value : `https://${value}`); }
  catch { throw new Error('Enter a valid URL'); }
  if (!['http:', 'https:', 'about:', 'chrome:', 'chrome-extension:'].includes(url.protocol)) {
    throw new Error('Unsupported navigation protocol');
  }
  return url.href;
}

export interface NavigationApi {
  navigate(id: string, url: string): Promise<void>;
  back(id: string): Promise<void>;
  forward(id: string): Promise<void>;
  reload(id: string): Promise<void>;
  history(id: string): Promise<{canGoBack: boolean; canGoForward: boolean}>;
}
