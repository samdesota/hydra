import {hydb, text} from '@438d/hydb';
import {z} from 'zod';

// Each workspace has its own favorites. A tab favorite keeps its row in `tabs`
// (id = tab id, same workspace) but leaves the workspace list. An extension
// favorite is keyed `<workspaceId>/<extensionId>` so one extension can be a
// favorite in several workspaces; its tile hosts the extension's toolbar button.
export const favorites = hydb.table('favorites', {
  id: text().primaryKey(), workspaceId: text().notNull(), kind: text().notNull(), position: text().notNull(),
});
export const favoriteKind = z.enum(['tab', 'extension']);
const favoriteId = z.string().min(1).max(100);
export const favoriteRow = z.object({id: favoriteId, workspaceId: z.uuid(), kind: favoriteKind, position: z.string()});
// Query rows type `kind` as text; writes are validated by `favoriteRow`.
export type Favorite = {id: string; workspaceId: string; kind: string; position: string};
export const favoritesQuery = hydb.query(favorites).orderBy(row => row.position.asc()).many();
export const favoriteIntents = [
  z.object({kind: z.literal('favorite'), id: favoriteId, workspaceId: z.uuid(), extension: z.boolean().optional(), beforeId: favoriteId.nullable()}),
  z.object({kind: z.literal('unfavorite'), id: favoriteId}),
] as const;
export const extensionFavoriteId = (workspaceId: string, extensionId: string) => `${workspaceId}/${extensionId}`;
/** The Chromium extension id of an extension favorite row. */
export const favoriteExtensionId = (row: Pick<Favorite, 'id'>) => row.id.slice(row.id.indexOf('/') + 1);
export const isFavoriteTab = (rows: Favorite[] | undefined, id: string) => !!rows?.some(row => row.id === id && row.kind === 'tab');
