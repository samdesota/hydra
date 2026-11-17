import type {IntegrationLauncherResult} from '../../integrations/src/registry';
import {navigationUrl} from './navigation';
import {appUrl} from '../../app-kit/src/tabs';
import type {Session} from '../../agents/src/types';

export type Suggestion = {kind: 'bookmark' | 'history' | 'search'; title: string; url: string};
export type LauncherResult = {id: string; kind: Suggestion['kind'] | 'url' | 'agent' | 'whiteboard' | 'apps' | 'app' | 'integration'; title: string; detail: string; url?: string};
export type LauncherApp = {id: string; manifest: {name: string; version: string}};

// A single word is a search, unless it has the shape of an address. Do not
// treat navigationUrl's permissive single-label hostname parsing as detection.
export function address(input: string): string | undefined {
  const value = input.trim();
  if (!value || /\s/.test(value) || !(/^[a-z][a-z\d+.-]*:/i.test(value) || /^(localhost|\[[\da-f:]+\]|[^/]+\.[^/]+)(?:[:/?#]|$)/i.test(value))) return;
  try {return navigationUrl(value);} catch {return;}
}
export function agentIntent(input: string) {return !address(input) && input.trim().split(/\s+/).length >= 3;}
export function folderMention(input: string, caret: number) {
  const before = input.slice(0, caret), match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  return match ? {start: caret - match[1]!.length - 1, end: caret, query: match[1]!} : undefined;
}
export function latestFolders(sessions: Session[]) {
  // The sessions endpoint orders by creation time, newest first.
  return [...(sessions[0]?.folders || [])];
}
export function launcherResults(input: string, suggestions: Suggestion[], integrations: IntegrationLauncherResult[] = [], searchLabel = 'Search the web', apps: LauncherApp[] = []): LauncherResult[] {
  const query = input.trim(), url = address(query);
  const result: LauncherResult[] = [];
  if (url) result.push({id: 'url', kind: 'url', title: query, detail: 'Open website', url});
  const lower = query.toLowerCase();
  // "New agent" is a command like "New whiteboard": typing it opens a blank agent
  // rather than asking an agent the words "new agent".
  const newAgent: LauncherResult = {id: 'new-agent', kind: 'agent', title: 'New agent', detail: 'Start an agent session'};
  const namesNewAgent = !!query && 'new agent'.includes(lower);
  const ask: LauncherResult | undefined = query && !namesNewAgent ? {id: 'agent', kind: 'agent', title: `Ask agent: ${query}`, detail: 'Start an agent session'} : undefined;
  if (ask && agentIntent(query)) result.push(ask);
  if (!query || 'new whiteboard'.includes(lower)) result.push({id: 'whiteboard', kind: 'whiteboard', title: 'New whiteboard', detail: 'Create a blank canvas'});
  if (namesNewAgent) result.push(newAgent);
  if (!query || 'apps manage installed apps'.includes(lower)) result.push({id: 'apps', kind: 'apps', title: 'Apps', detail: 'Manage installed apps'});
  for (const app of apps) if (!query || app.manifest.name.toLowerCase().includes(lower))
    result.push({id: `app:${app.id}`, kind: 'app', title: app.manifest.name, detail: `App · ${app.manifest.version}`, url: appUrl(app.id)});
  result.push(...integrations.map(item => ({...item, kind: 'integration' as const})));
  const seen = new Set(url ? [url] : []);
  for (const row of suggestions) {
    if (row.kind === 'search' || seen.has(row.url)) continue;
    seen.add(row.url);
    result.push({id: `${row.kind}:${row.url}`, ...row, detail: `${row.kind === 'bookmark' ? 'Bookmark' : 'Recent history'} · ${row.url}`});
  }
  // The action belongs to the current input, not to a debounced suggestion response.
  // Resolve its provider URL on activation so a pending edit never opens an old query.
  if (query) result.push({id: 'search', kind: 'search', title: `${searchLabel}: ${query}`, detail: 'Search the web'});
  if (ask && !agentIntent(query)) result.push(ask);
  if (!query) result.push(newAgent);
  return result;
}
