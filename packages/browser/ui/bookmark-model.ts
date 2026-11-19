import {hydb, integer, text} from '@438d/hydb';
import {z} from 'zod';
import type {Suggestion} from './new-tab-model';

// Hydra keeps its own bookmarks in the profile database; Chromium's bookmark
// model is unused. Bookmarks are shared by every workspace and keyed by URL,
// so a page is either bookmarked or not. A bookmark sits at the top level
// (folderId null) or in one folder; folders do not nest. Positions order
// bookmarks within their folder, and folders among themselves.
export const bookmarks = hydb.table('bookmarks', {
  url: text().primaryKey(), title: text().notNull(), createdAt: integer().notNull(),
  folderId: text(), position: text().notNull(),
});
export const bookmarkFolders = hydb.table('bookmarkFolders', {
  id: text().primaryKey(), name: text().notNull(), position: text().notNull(),
});
const bookmarkUrl = z.string().trim().min(1).max(8192);
const folderName = z.string().trim().min(1).max(100);
export const bookmarkRow = z.object({url: bookmarkUrl, title: z.string().max(500), createdAt: z.number().int().nonnegative(),
  folderId: z.uuid().nullable(), position: z.string()});
export const bookmarkFolderRow = z.object({id: z.uuid(), name: folderName, position: z.string()});
export type Bookmark = z.infer<typeof bookmarkRow>;
export type BookmarkFolder = z.infer<typeof bookmarkFolderRow>;
export const bookmarksQuery = hydb.query(bookmarks).orderBy(row => row.position.asc()).many();
export const bookmarkFoldersQuery = hydb.query(bookmarkFolders).orderBy(row => row.position.asc()).many();
/** Snapshot rows always name every column. */
export const bookmarkSnapshotRow = (row: Record<string, unknown>) => bookmarkRow.parse({...row, folderId: row.folderId ?? null});
export const bookmarkInputs = {
  addBookmark: z.object({url: bookmarkUrl, title: bookmarkRow.shape.title, folderId: z.uuid().nullable().optional()}),
  updateBookmark: z.object({url: bookmarkUrl, title: bookmarkRow.shape.title, newUrl: bookmarkUrl}),
  removeBookmark: z.object({url: bookmarkUrl}),
  moveBookmarks: z.object({urls: z.array(bookmarkUrl).min(1), folderId: z.uuid().nullable(), beforeUrl: bookmarkUrl.nullable()}),
  createBookmarkFolder: z.object({id: z.uuid(), name: folderName}),
  renameBookmarkFolder: z.object({id: z.uuid(), name: folderName}),
  moveBookmarkFolder: z.object({id: z.uuid(), beforeId: z.uuid().nullable()}),
  removeBookmarkFolder: z.object({id: z.uuid()}),
};
export type BookmarkMove = z.infer<typeof bookmarkInputs.moveBookmarks>;
export const isBookmarkable = (url: string) => /^(https?|chrome|chrome-extension):/i.test(url);
const slot = (index: number) => String((index + 1) * 1024).padStart(16, '0');
export const lastPosition = (rows: {position: string}[]) =>
  String(Math.max(0, ...rows.map(row => Number(row.position) || 0)) + 1024).padStart(16, '0');
export const inFolder = (rows: Bookmark[], folderId: string | null) =>
  rows.filter(row => (row.folderId ?? null) === folderId).sort((a, b) => a.position.localeCompare(b.position));

/** Positions after moving `urls`, in their current order, into a folder before `beforeUrl` (or at its end). */
export function planBookmarkMove(rows: Bookmark[], move: BookmarkMove): Bookmark[] {
  const moving = new Set(move.urls);
  const moved = [...rows].sort((a, b) => (a.folderId ?? '').localeCompare(b.folderId ?? '') || a.position.localeCompare(b.position))
    .filter(row => moving.has(row.url));
  if (!moved.length) return [];
  const rest = inFolder(rows, move.folderId).filter(row => !moving.has(row.url));
  const at = move.beforeUrl && !moving.has(move.beforeUrl) ? rest.findIndex(row => row.url === move.beforeUrl) : -1;
  const order = at < 0 ? [...rest, ...moved] : [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  return order.map((row, index) => ({...row, folderId: move.folderId, position: slot(index)}))
    .filter(row => {const old = rows.find(old => old.url === row.url)!; return old.position !== row.position || (old.folderId ?? null) !== row.folderId;});
}
/** Folder positions after moving one folder before another (or to the end). */
export function planFolderMove(rows: BookmarkFolder[], id: string, beforeId: string | null): BookmarkFolder[] {
  const folder = rows.find(row => row.id === id);
  if (!folder || beforeId === id) return [];
  const rest = [...rows].sort((a, b) => a.position.localeCompare(b.position)).filter(row => row.id !== id);
  const at = beforeId ? rest.findIndex(row => row.id === beforeId) : -1;
  const order = at < 0 ? [...rest, folder] : [...rest.slice(0, at), folder, ...rest.slice(at)];
  return order.map((row, index) => ({...row, position: slot(index)})).filter(row => rows.find(old => old.id === row.id)!.position !== row.position);
}

/** Bookmarks matching the query as launcher suggestions, newest first. An empty query lists the newest. */
export function bookmarkSuggestions(rows: Bookmark[], input: string, limit = 5): Suggestion[] {
  const words = input.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return [...rows].sort((a, b) => b.createdAt - a.createdAt)
    .filter(row => words.every(word => `${row.title} ${row.url}`.toLowerCase().includes(word)))
    .slice(0, limit).map(row => ({kind: 'bookmark' as const, title: row.title || row.url, url: row.url}));
}
/** Manager search across every folder: titles, addresses and folder names. */
export function filterBookmarks(rows: Bookmark[], folders: BookmarkFolder[], input: string) {
  const words = input.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const name = (id: string | null) => folders.find(folder => folder.id === id)?.name ?? '';
  return rows.filter(row => words.every(word => `${row.title} ${row.url} ${name(row.folderId)}`.toLowerCase().includes(word)));
}
