// App URLs are `hydra-app://<installation-id>` plus an optional in-app route,
// e.g. `hydra-app://notes/notes/42?view=edit#body`. Tabs and whiteboard cards
// store the full URL so reopening an app returns to the same screen.
const pattern = /^hydra-app:\/\/([a-z][a-z0-9-]{0,63})(\/.*)?$/s;
const MAX_ROUTE = 2048;

// Canonical app-relative route ("/", "/notes/42?x=1#h"), or undefined. Routes
// come from untrusted app documents: no origins, backslashes or control chars.
export function appRoute(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.length > MAX_ROUTE) return;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return;
  try {
    const url = new URL(value, 'https://app.invalid');
    if (url.origin !== 'https://app.invalid') return;
    const route = url.pathname + url.search + url.hash;
    return route.length <= MAX_ROUTE ? route : undefined;
  } catch {return;}
}

export function parseAppUrl(url: string): {id: string; route: string} | undefined {
  const match = pattern.exec(url); if (!match) return;
  const route = match[2] === undefined ? '/' : appRoute(match[2]);
  return route ? {id: match[1], route} : undefined;
}

export const appUrl = (id: string, route = '/') => {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error('Invalid app installation');
  const path = appRoute(route); if (!path) throw new Error('Invalid app route');
  return `hydra-app://${id}${path === '/' ? '' : path}`;
};
export function appIdFromUrl(url: string): string | undefined {return parseAppUrl(url)?.id;}
