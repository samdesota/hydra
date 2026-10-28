import {address, type Suggestion} from './new-tab-model';
import {navigationUrl} from './navigation';

export type AddressResult = {id: string; kind: 'url' | 'search' | 'history' | 'bookmark'; title: string; detail: string; url: string};
export type AddressSearch = (query: string) => Promise<Suggestion[]>;
export function addressResults(input: string, suggestions: Suggestion[]): AddressResult[] {
  const query = input.trim(), rows: AddressResult[] = [];
  let url = address(query);
  if (!url && /^https?:\/\//i.test(query)) {
    try {url = navigationUrl(query);} catch {}
  }
  if (url) rows.push({id: url, kind: 'url', title: `Go to ${url}`, detail: 'Open website', url});
  if (query) {
    const search = 'https://www.google.com/search?q=' + encodeURIComponent(query);
    rows.push({id: search, kind: 'search', title: query, detail: 'Search Google', url: search});
  }
  const seen = new Set(rows.map(row => row.url));
  for (const row of suggestions) {
    // The address bar explicitly offers Google; native results supply local
    // history/bookmarks, independently of the profile's default search engine.
    if (row.kind === 'search' || seen.has(row.url)) continue;
    let target: URL;
    try {target = new URL(navigationUrl(row.url));} catch {continue;}
    seen.add(row.url);
    const search = /^(www\.)?google\.[a-z.]+$/.test(target.hostname) && target.pathname === '/search' ? target.searchParams.get('q') : null;
    rows.push({id: row.url, kind: row.kind, title: search || row.title || row.url,
      detail: `${search ? 'Recent search' : row.kind === 'history' ? 'Recent history' : 'Bookmark'} · ${row.url}`, url: row.url});
    if (rows.length >= 10) break;
  }
  return rows;
}
