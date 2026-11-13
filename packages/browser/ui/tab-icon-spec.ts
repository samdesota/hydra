import {appIdFromUrl} from '../../app-kit/src/tabs';
import type {AppIcon} from '../../app-kit/src/appearance';
import {matchIntegrationTab} from '../../integrations/src/bundled';
import {bookRoute} from '../../epub/src/model';
import {boardIdFromUrl} from '../../whiteboard/src/model';
import type {IconName} from './design-system/icons';

/**
 * The single source of truth for what icon represents a URL. Every surface
 * (sidebar, subtabs, favorites, launcher, parent picker) renders through
 * this, so an icon changes everywhere by changing it here.
 */
export type TabIconSpec =
  | {type: 'glyph'; name: IconName}
  | {type: 'emoji'; value: string}
  | {type: 'image'; src: string}
  | {type: 'book'; id: string}
  | {type: 'web'; url: string};

/** Icons for launcher actions that are not yet a tab. */
export const actionIcons = {agent: 'layers', whiteboard: 'grid', search: 'search'} as const satisfies Record<string, IconName>;

/**
 * The profile's stored favicon for a page that has no live tab (history,
 * bookmarks). Served by Chromium's favicon2 source; an empty response for an
 * unknown page makes the image fail, so the shared globe fallback appears.
 */
export function storedFaviconUrl(url: string) {
  if (!/^https?:/i.test(url)) return undefined;
  const favicon = new URL('chrome://favicon2/');
  favicon.searchParams.set('pageUrl', url);
  favicon.searchParams.set('size', '16');
  favicon.searchParams.set('scaleFactor', '2x');
  favicon.searchParams.set('allowGoogleServerFallback', '0');
  favicon.searchParams.set('forceEmptyDefaultFavicon', '1');
  return favicon.toString();
}

export function tabIconSpec(url: string, context: {boardEmoji?: (id: string) => string | undefined; appIcon?: (id: string) => AppIcon | undefined} = {}): TabIconSpec {
  const app = appIdFromUrl(url);
  if (app) return context.appIcon?.(app) || {type: 'glyph', name: 'layers'};
  if (!matchIntegrationTab(url)) return {type: 'web', url};
  const board = boardIdFromUrl(url);
  if (board) {
    const emoji = context.boardEmoji?.(board);
    return emoji ? {type: 'emoji', value: emoji} : {type: 'glyph', name: actionIcons.whiteboard};
  }
  const book = bookRoute(url);
  if (book === 'library') return {type: 'emoji', value: '📚'};
  if (book === 'library/highlights') return {type: 'glyph', name: 'highlight'};
  if (book) return {type: 'book', id: book};
  return {type: 'glyph', name: actionIcons.agent};
}

/**
 * The icon for a saved tab: its live native icon when loaded, otherwise the
 * profile's stored icon, so restored tabs keep their icons after a restart
 * without loading their pages.
 */
export function tabFaviconUrl(url: string, live?: string) {
  return live || storedFaviconUrl(url);
}
