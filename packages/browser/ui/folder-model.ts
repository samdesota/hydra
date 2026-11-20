import {hydb, id, text, integer} from '@438d/hydb';
import {z} from 'zod';
import {favoriteIntents} from './favorite-model';

export const folders = hydb.table('folders', {
  id: id().primaryKey(), workspaceId: id().notNull(), name: text().notNull(),
  position: text().notNull(), collapsed: integer().notNull(),
});
// Membership maps either a tab or a folder to its parent folder. Keeping it separate
// prevents native tab metadata updates from overwriting the sidebar tree.
export const folderTabs = hydb.table('folderTabs', {id: id().primaryKey(), folderId: id().notNull()});
export const folderRow = z.object({id: z.uuid(), workspaceId: z.uuid(), name: z.string().trim().min(1).max(100),
  position: z.string(), collapsed: z.number().int().min(0).max(1)});
export const folderTabRow = z.object({id: z.uuid(), folderId: z.uuid()});
export type Folder = z.infer<typeof folderRow>;
export type FolderTab = z.infer<typeof folderTabRow>;
export const foldersQuery = hydb.query(folders).orderBy(row => row.position.asc()).many();
export const folderTabsQuery = hydb.query(folderTabs).many();
export const folderInputs = {
  removeFolder: z.object({id: z.uuid(), onlyIfEmpty: z.boolean().default(false)}),
  createFolder: z.object({id: z.uuid(), workspaceId: z.uuid(), tabIds: z.array(z.uuid()), parentId: z.uuid().nullable().optional(), name: folderRow.shape.name}),
  updateFolder: z.object({id: z.uuid(), name: folderRow.shape.name.optional(), collapsed: folderRow.shape.collapsed.optional()}),
  moveSidebarItems: z.object({ids: z.array(z.uuid()).min(1), workspaceId: z.uuid(), folderId: z.uuid().nullable(), beforeId: z.uuid().nullable()}),
};
export type SidebarMove = z.infer<typeof folderInputs.moveSidebarItems>;
export const positionAt = (index: number) => String((index + 1) * 1024).padStart(16, '0');

export const tabPlacementInput = z.object({id: z.uuid(), parentTabId: z.uuid().nullable(), folderId: z.uuid().nullable(), beforeId: z.uuid().nullable()});
export type TabPlacement = z.infer<typeof tabPlacementInput>;

export const moveIntentInput = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('split'), id: z.uuid(), direction: z.enum(['left', 'right']).optional()}),
  z.object({kind: z.literal('pane'), ids: z.array(z.uuid()).min(1), parentId: z.uuid(), pane: z.number().int().nonnegative(), beforeId: z.uuid().nullable()}),
  z.object({kind: z.literal('move'), ids: z.array(z.uuid()).min(1), workspaceId: z.uuid(), containerId: z.uuid().nullable(), beforeId: z.uuid().nullable(), temporary: z.boolean().optional(), windowId: z.string().min(1).max(64).optional()}),
  z.object({kind: z.literal('promote'), id: z.uuid(), parentId: z.uuid()}),
  ...favoriteIntents,
]);
