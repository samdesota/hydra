import {planMove, type MoveIntent} from './move-plan';
import {folderTree} from './folder-tree';
import {hydb, id, text, index, integer, type Transaction} from '@438d/hydb';
import {createClientCommandFactory, createCommandContract, hyapp} from '@438d/hyapp';
import {z} from 'zod';
import {folders, folderTabs, folderRow, folderTabRow, folderInputs, positionAt, tabPlacementInput, moveIntentInput} from './folder-model';
import {DEFAULT_HUE, isWorkspaceEmoji, normalizeHue} from './workspace-appearance';
import {extensionFavoriteId, favorites, favoriteRow} from './favorite-model';
import {floatingWindows, floatingWindowRow, floatingInputs} from './floating-model';
import {readerAppearanceSchema} from '../../epub/src/model';

export const workspaces = hydb.table('workspaces', {
  id: id().primaryKey(), name: text().notNull(), position: text().notNull(),
  emoji: text().notNull(), hue: integer().notNull(),
});
export const tabs = hydb.table('tabs', {
  id: id().primaryKey(), workspaceId: id().notNull().references(() => workspaces.id),
  url: text().notNull(), title: text().notNull(), position: text().notNull(),
  customName: text(),
  parentTabId: text(),
  // Missing pane means the original single pane; panePosition leaves sidebar order independent.
  pane: integer(), panePosition: text(),
  // 1 marks a tab in the temporary section; legacy rows without it are permanent.
  temporary: integer(),
}, columns => [index('tabs_workspace').on(columns.workspaceId)]);
export const DEFAULT_SIDEBAR_WIDTH = 224;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 480;
export const preferences = hydb.table('preferences', {
  id: text().primaryKey(), sidebarWidth: integer().notNull(),
  // Book reader appearance (epub/src/model.ts); null until first changed.
  readerContrast: integer(), readerFont: text(), readerFontSize: integer(),
});
export const preferencesQuery = hydb.query(preferences).many();
export const sidebarWidthInput = z.number().int().min(MIN_SIDEBAR_WIDTH).max(MAX_SIDEBAR_WIDTH);
// Reader columns are optional, so earlier snapshots parse without a version bump.
const preferenceRow = z.object({id: z.string(), sidebarWidth: sidebarWidthInput,
  readerContrast: readerAppearanceSchema.shape.contrast.nullable().optional(), readerFont: readerAppearanceSchema.shape.font.nullable().optional(),
  readerFontSize: readerAppearanceSchema.shape.size.nullable().optional()});
/** Snapshots omit unset reader columns, so untouched profiles keep their saved shape. */
export const preferenceSnapshotRow = (row: Record<string, unknown>) => {
  const {readerContrast, readerFont, readerFontSize, ...value} = preferenceRow.parse(row);
  return {...value, ...(readerContrast == null ? {} : {readerContrast}), ...(readerFont == null ? {} : {readerFont}), ...(readerFontSize == null ? {} : {readerFontSize})};
};
/** HyDB inserts name every column; unset reader columns are null. */
export const preferenceDatabaseRow = (row: z.infer<typeof preferenceRow>) => ({...row, readerContrast: row.readerContrast ?? null, readerFont: row.readerFont ?? null, readerFontSize: row.readerFontSize ?? null});
export const schema = hydb.schema({workspaces, tabs, preferences, folders, folderTabs, favorites, floatingWindows});
export const workspaceQuery = hydb.query(workspaces).orderBy(row => row.position.asc()).many();
export const tabsQuery = hydb.query(tabs).orderBy(row => row.position.asc()).many();
const legacyWorkspaceRow = z.object({id: z.uuid(), name: z.string().trim().min(1).max(100), position: z.string()});
export const tabRow = z.object({id: z.uuid(), workspaceId: z.uuid(), url: z.string(), title: z.string(), customName: z.string().trim().min(1).max(100).nullable().optional(), position: z.string(), parentTabId: z.uuid().nullable().optional(), pane: z.number().int().nonnegative().nullable().optional(), panePosition: z.string().nullable().optional(), temporary: z.number().int().min(0).max(1).nullable().optional()});
export const isTemporary = (tab: Pick<SavedTab, 'temporary'>) => tab.temporary === 1;
export const appearanceInput = z.object({
  emoji: z.string().max(64).refine(isWorkspaceEmoji, 'Choose a single emoji or the default icon'),
  hue: z.number().int().min(0).max(359),
});
export const workspaceRow = legacyWorkspaceRow.extend({
  emoji: appearanceInput.shape.emoji.default(''), hue: appearanceInput.shape.hue.default(DEFAULT_HUE),
});
const legacySnapshotSchema = z.object({version: z.literal(1), revision: z.number().int().nonnegative(),
  workspaces: z.array(legacyWorkspaceRow), tabs: z.array(tabRow)});
const legacySnapshots = z.union([
  legacySnapshotSchema.extend({version: z.literal(2), preferences: z.array(preferenceRow)}),
  legacySnapshotSchema.transform(snapshot => ({...snapshot, preferences: []})),
]);
const v3SnapshotSchema = legacySnapshotSchema.extend({version: z.literal(3),
  workspaces: z.array(workspaceRow), preferences: z.array(preferenceRow)});
const v4SnapshotSchema = v3SnapshotSchema.extend({version: z.literal(4), folders: z.array(folderRow), folderTabs: z.array(folderTabRow)});
const v5SnapshotSchema = v4SnapshotSchema.extend({version: z.literal(5)});
// Version 6 had favorites shared by every workspace; version 7 gives each workspace its own.
const v6SnapshotSchema = v4SnapshotSchema.extend({version: z.literal(6),
  favorites: z.array(z.object({id: z.string(), kind: z.enum(['tab', 'extension']), position: z.string()}))});
const v7SnapshotSchema = v4SnapshotSchema.extend({version: z.literal(7), favorites: z.array(favoriteRow)});
// Version 8 adds floating windows (ui/floating-model.ts).
const currentSnapshotSchema = v7SnapshotSchema.extend({version: z.literal(8), floatingWindows: z.array(floatingWindowRow)});
export const SNAPSHOT_VERSION = 8;
export function migrateSnapshot(value: unknown, legacyHue: unknown = DEFAULT_HUE) {
  const version = (value as {version?: number})?.version;
  if (version === 8) return currentSnapshotSchema.parse(value);
  return {...migrateToV7(value, legacyHue), version: 8 as const, floatingWindows: []};
}
function migrateToV7(value: unknown, legacyHue: unknown) {
  const version = (value as {version?: number})?.version;
  if (version === 7) return v7SnapshotSchema.parse(value);
  if (version === 6) {
    // Shared tab favorites join their tab's workspace; shared extension favorites join the first workspace.
    const snapshot = v6SnapshotSchema.parse(value), first = snapshot.workspaces[0]?.id;
    const favorites = snapshot.favorites.flatMap(row => {
      const workspaceId = row.kind === 'tab' ? snapshot.tabs.find(tab => tab.id === row.id)?.workspaceId : first;
      return workspaceId ? [{...row, workspaceId, id: row.kind === 'tab' ? row.id : extensionFavoriteId(workspaceId, row.id)}] : [];
    });
    return {...snapshot, version: 7 as const, favorites};
  }
  if (version === 5) return {...v5SnapshotSchema.parse(value), version: 7 as const, favorites: []};
  if (version === 4) return {...v4SnapshotSchema.parse(value), version: 7 as const, favorites: []};
  if (version === 3) return {...v3SnapshotSchema.parse(value), version: 7 as const, folders: [], folderTabs: [], favorites: []};
  const snapshot = legacySnapshots.parse(value);
  return {...snapshot, version: 7 as const, folders: [], folderTabs: [], favorites: [], workspaces: snapshot.workspaces.map(row => ({
    ...row, emoji: '', hue: normalizeHue(legacyHue),
  }))};
}
export const snapshotSchema = z.union([currentSnapshotSchema, z.union([v7SnapshotSchema, v6SnapshotSchema, v5SnapshotSchema, v4SnapshotSchema, v3SnapshotSchema, legacySnapshots]).transform(value => migrateSnapshot(value))]);
export type Workspace = z.infer<typeof workspaceRow>;
export type SavedTab = z.infer<typeof tabRow>;
export type Snapshot = z.infer<typeof snapshotSchema>;
// This is the trusted, local profile boundary. A remote transport will need
// authenticated principals and ownership policies before it can be exposed.
export const principal = z.object({scope: z.literal('profile')});
export const readPolicies = [hydb.readPolicy(principal).allowAll(workspaces), hydb.readPolicy(principal).allowAll(tabs), hydb.readPolicy(principal).allowAll(preferences), hydb.readPolicy(principal).allowAll(folders), hydb.readPolicy(principal).allowAll(folderTabs), hydb.readPolicy(principal).allowAll(favorites), hydb.readPolicy(principal).allowAll(floatingWindows)];
const writes = hydb.writePolicy(principal);
const factory = hyapp.commandFactory({principal, defaultPolicy: [writes.allowAll(workspaces), writes.allowAll(tabs), writes.allowAll(preferences), writes.allowAll(folders), writes.allowAll(folderTabs), writes.allowAll(favorites), writes.allowAll(floatingWindows)]});
const clientFactory = createClientCommandFactory();
const inputs = {
  ...folderInputs,
  ...floatingInputs,
  moveItems: moveIntentInput,
  placeTab: tabPlacementInput,
  setSidebarWidth: sidebarWidthInput,
  setReaderAppearance: readerAppearanceSchema,
  putWorkspace: workspaceRow,
  ensureWorkspace: workspaceRow,
  setTabName: z.object({id: z.uuid(), name: z.string().trim().max(100)}),
  putTabs: z.array(tabRow),
  promoteSubtab: z.object({id: z.uuid(), parentId: z.uuid()}),
  reorderTab: z.object({workspaceId: z.uuid(), id: z.uuid(), beforeId: z.uuid().nullable()}),
  removeTabs: z.array(z.uuid()),
  updateWorkspace: appearanceInput.extend({id: z.uuid(), name: workspaceRow.shape.name}),
  renameWorkspace: z.object({id: z.uuid(), name: workspaceRow.shape.name}),
  removeWorkspace: z.object({id: z.uuid(), targetId: z.uuid()}),
  reorderWorkspace: z.object({id: z.uuid(), beforeId: z.uuid().nullable()}),
};
// HyDB transactions expose keyed reads. Capture the same locked snapshot used
// to materialize this command database so enumeration includes concurrent writes.
async function persistMove(transaction: Transaction, snapshot: Snapshot, intent: MoveIntent) {
  const next = planMove(snapshot,intent);
  for (const row of next.tabs) {
    if (JSON.stringify(row)!==JSON.stringify(snapshot.tabs.find(old=>old.id===row.id))) {
      const {id,...values}=row; await transaction.update(tabs,[id],values);
      // Pinned floating windows follow a tab moved to another workspace.
      const old=snapshot.tabs.find(old=>old.id===row.id);
      if (old && old.workspaceId!==row.workspaceId) {
        for (const window of snapshot.floatingWindows.filter(window=>window.pinnedTabId===row.id)) await transaction.update(floatingWindows,[window.id],{workspaceId:row.workspaceId});
      }
    }
  }
  for (const row of next.folders) {
    if (JSON.stringify(row)!==JSON.stringify(snapshot.folders.find(old=>old.id===row.id))) {
      const {id,...values}=row; await transaction.update(folders,[id],values);
    }
  }
  for (const row of snapshot.folderTabs) if (!next.folderTabs.some(next=>next.id===row.id)) await transaction.delete(folderTabs,[row.id]);
  for (const row of next.folderTabs) {
    const old=snapshot.folderTabs.find(old=>old.id===row.id);
    if (!old) await transaction.insert(folderTabs,row);
    else if (old.folderId!==row.folderId) await transaction.update(folderTabs,[row.id],{folderId:row.folderId});
  }
  for (const row of snapshot.favorites) if (!next.favorites!.some(next=>next.id===row.id)) await transaction.delete(favorites,[row.id]);
  for (const row of next.favorites!) {
    const old=snapshot.favorites.find(old=>old.id===row.id);
    if (!old) await transaction.insert(favorites,row);
    else if (old.position!==row.position||old.kind!==row.kind||old.workspaceId!==row.workspaceId) await transaction.update(favorites,[row.id],{position:row.position,kind:row.kind,workspaceId:row.workspaceId});
  }
}
export const createServerCommands = (snapshot: Snapshot) => hyapp.commandRegistry({
  removeFolder: factory.define({input: inputs.removeFolder, async server({transaction}, {id, onlyIfEmpty}) {
    const folder = snapshot.folders.find(row => row.id === id);
    if (!folder) throw new Error('Folder no longer exists');
    const tree = folderTree(snapshot), descendants = tree.subtree(id);
    if (onlyIfEmpty && snapshot.tabs.some(tab => descendants.has(tab.id))) throw new Error('Some tabs are still open. The folder has been kept.');
    const parentId = tree.parent(id);
    const children = onlyIfEmpty ? [] : tree.children(folder.workspaceId, id);
    const ordered = tree.children(folder.workspaceId, parentId).flatMap(row => row.id === id ? children : [row]);
    for (const child of children) {
      if (parentId) await transaction.update(folderTabs, [child.id], {folderId: parentId});
      else await transaction.delete(folderTabs, [child.id]);
    }
    for (const [index, row] of ordered.entries()) {
      if (snapshot.folders.some(folder => folder.id === row.id)) await transaction.update(folders, [row.id], {position: positionAt(index)});
      else await transaction.update(tabs, [row.id], {position: positionAt(index)});
    }
    const removed = onlyIfEmpty ? snapshot.folders.filter(row => descendants.has(row.id)) : [folder];
    for (const row of removed) {
      if (tree.parent(row.id)) await transaction.delete(folderTabs, [row.id]);
      await transaction.delete(folders, [row.id]);
    }
  }}),
  createFolder: factory.define({input: inputs.createFolder, async server({transaction}, input) {
    if (!await transaction.get(workspaces, [input.workspaceId])) throw new Error('Workspace no longer exists');
    const tree = folderTree(snapshot);
    if (input.tabIds.some(id => tree.byId.get(id)?.workspaceId !== input.workspaceId)) throw new Error('Selected items no longer exist in this workspace');
    const selected = tree.roots(input.tabIds);
    if (selected.some(id => snapshot.tabs.find(tab => tab.id === id)?.parentTabId)) throw new Error('Group the parent tab together with its subtabs');
    const parentId = selected.length ? tree.commonParent(selected) : input.parentId ?? null;
    if (parentId && !snapshot.folders.some(row => row.id === parentId && row.workspaceId === input.workspaceId)) throw new Error('Parent folder no longer exists');
    const siblings = tree.children(input.workspaceId, parentId);
    const first = siblings.findIndex(row => selected.some(id => id === row.id || tree.ancestors(id).includes(row.id)));
    const remaining = siblings.filter(row => !selected.includes(row.id));
    const folder = {id: input.id, position: '', workspaceId: input.workspaceId, name: input.name, collapsed: 0};
    remaining.splice(first < 0 ? remaining.length : first, 0, folder);
    await transaction.insert(folders, {...folder, position: positionAt(remaining.findIndex(row => row.id === input.id))});
    if (parentId) {
      await transaction.insert(folderTabs, {id: input.id, folderId: parentId});
      await transaction.update(folders, [parentId], {collapsed: 0});
    }
    for (const [index, row] of remaining.entries()) {
      if (row.id === input.id) continue;
      if (snapshot.folders.some(folder => folder.id === row.id)) await transaction.update(folders, [row.id], {position: positionAt(index)});
      else await transaction.update(tabs, [row.id], {position: positionAt(index)});
    }
    for (const [index, id] of selected.entries()) {
      if (tree.parent(id)) await transaction.update(folderTabs, [id], {folderId: input.id});
      else await transaction.insert(folderTabs, {id, folderId: input.id});
      if (snapshot.folders.some(folder => folder.id === id)) await transaction.update(folders, [id], {position: positionAt(index)});
      else await transaction.update(tabs, [id], {position: positionAt(index), temporary: 0}); // folders live in the permanent section
    }
  }}),
  updateFolder: factory.define({input: inputs.updateFolder, async server({transaction}, {id, ...values}) {
    if (!await transaction.get(folders, [id])) throw new Error('Folder no longer exists');
    await transaction.update(folders, [id], values);
  }}),
  moveItems: factory.define({input: inputs.moveItems, async server({transaction}, input) {await persistMove(transaction, snapshot, input);}}),
  moveSidebarItems: factory.define({input: inputs.moveSidebarItems, async server({transaction}, input) {
    await persistMove(transaction, snapshot, {kind:'move', ids:input.ids,workspaceId:input.workspaceId,containerId:input.folderId,beforeId:input.beforeId});
  }}),

  setSidebarWidth: factory.define({input: inputs.setSidebarWidth, async server({transaction}, sidebarWidth) {
    if (await transaction.get(preferences, ['profile'])) await transaction.update(preferences, ['profile'], {sidebarWidth});
    else await transaction.insert(preferences, {id: 'profile', sidebarWidth, readerContrast: null, readerFont: null, readerFontSize: null});
  }}),
  setReaderAppearance: factory.define({input: inputs.setReaderAppearance, async server({transaction}, {contrast, font, size}) {
    const values = {readerContrast: contrast, readerFont: font, readerFontSize: size};
    if (await transaction.get(preferences, ['profile'])) await transaction.update(preferences, ['profile'], values);
    else await transaction.insert(preferences, {id: 'profile', sidebarWidth: DEFAULT_SIDEBAR_WIDTH, ...values});
  }}),
  ensureWorkspace: factory.define({input: inputs.ensureWorkspace, async server({transaction}, row) {
    if (!snapshot.workspaces.length) await transaction.insert(workspaces, row);
  }}),
  putWorkspace: factory.define({input: inputs.putWorkspace, async server({transaction}, row) {
    const {id: key, ...values} = row;
    if (await transaction.get(workspaces, [key])) await transaction.update(workspaces, [key], values);
    else await transaction.insert(workspaces, row);
  }}),
  setTabName: factory.define({input: inputs.setTabName, async server({transaction}, {id, name}) {
    if (!await transaction.get(tabs, [id])) throw new Error("Tab no longer exists");
    await transaction.update(tabs, [id], {customName: name || null});
  }}),
  putTabs: factory.define({input: inputs.putTabs, async server({transaction}, rows) {
    for (const row of rows) {
      if (!await transaction.get(workspaces, [row.workspaceId])) throw new Error("Workspace does not exist");
      const existing = await transaction.get(tabs, [row.id]);
      if (row.parentTabId) {
        const parent = await transaction.get(tabs, [row.parentTabId]);
        if (!parent || parent.id === row.id || parent.parentTabId || parent.workspaceId !== row.workspaceId) throw new Error('Choose a top-level parent in this workspace');
        if ([...snapshot.tabs, ...rows].some(tab => tab.parentTabId === row.id)) throw new Error('A parent tab cannot become a subtab');
      }
      if (existing && existing.workspaceId !== row.workspaceId) {
        for (const child of snapshot.tabs.filter(tab => tab.parentTabId === row.id)) await transaction.update(tabs, [child.id], {workspaceId: row.workspaceId});
        // Pinned windows follow their tab (and its subtabs) to the other workspace.
        const moved = new Set([row.id, ...snapshot.tabs.filter(tab => tab.parentTabId === row.id).map(tab => tab.id)]);
        for (const window of snapshot.floatingWindows.filter(window => window.pinnedTabId && moved.has(window.pinnedTabId))) {
          await transaction.update(floatingWindows, [window.id], {workspaceId: row.workspaceId});
        }
      }
      if ((row.parentTabId || (existing && existing.workspaceId !== row.workspaceId)) && await transaction.get(folderTabs, [row.id])) await transaction.delete(folderTabs, [row.id]);
      // Favorites belong to one workspace; a favorite tab moved elsewhere joins that list instead.
      if (existing && existing.workspaceId !== row.workspaceId && await transaction.get(favorites, [row.id])) await transaction.delete(favorites, [row.id]);
      // Page-title updates may arrive from a stale window; only setTabName changes the alias.
      const {id: key, ...values} = {...row, customName: (existing ? existing.customName : row.customName) ?? null, parentTabId: row.parentTabId ?? null, temporary: row.temporary ?? null, pane: row.pane ?? null, panePosition: row.panePosition ?? null};
      if (await transaction.get(tabs, [key])) await transaction.update(tabs, [key], values);
      else await transaction.insert(tabs, {...row, customName: (existing ? existing.customName : row.customName) ?? null, parentTabId: row.parentTabId ?? null, temporary: row.temporary ?? null, pane: row.pane ?? null, panePosition: row.panePosition ?? null});
    }
  }}),
  placeTab: factory.define({input: inputs.placeTab, async server({transaction}, input) {
    const row = snapshot.tabs.find(row => row.id===input.id);
    if (!row) throw new Error('Dragged tab no longer exists');
    if (input.parentTabId && input.folderId) throw new Error('Choose a parent or a folder');
    await persistMove(transaction,snapshot,{kind:'move',ids:[input.id],workspaceId:row.workspaceId,containerId:input.parentTabId || input.folderId,beforeId:input.beforeId});
  }}),
  promoteSubtab: factory.define({input: inputs.promoteSubtab, async server({transaction}, input) {
    await persistMove(transaction,snapshot,{kind:'promote',...input});
  }}),
  reorderTab: factory.define({input: inputs.reorderTab, async server({transaction}, input) {
    const row=snapshot.tabs.find(row=>row.id===input.id && row.workspaceId===input.workspaceId);
    if (!row) throw new Error('Tab no longer exists in this workspace');
    await persistMove(transaction,snapshot,{kind:'move',ids:[input.id],workspaceId:input.workspaceId,containerId:folderTree(snapshot).parent(input.id),beforeId:input.beforeId});
  }}),
  updateWorkspace: factory.define({input: inputs.updateWorkspace, async server({transaction}, {id, ...values}) {
    if (!await transaction.get(workspaces, [id])) throw new Error('Workspace no longer exists');
    await transaction.update(workspaces, [id], values);
  }}),
  renameWorkspace: factory.define({input: inputs.renameWorkspace, async server({transaction}, {id, name}) {
    if (!await transaction.get(workspaces, [id])) throw new Error('Workspace no longer exists');
    await transaction.update(workspaces, [id], {name});
  }}),
  removeWorkspace: factory.define({input: inputs.removeWorkspace, async server({transaction}, {id, targetId}) {
    if (id === targetId) throw new Error('Keep at least one workspace');
    if (!await transaction.get(workspaces, [id])) throw new Error('Workspace no longer exists');
    if (!await transaction.get(workspaces, [targetId])) throw new Error('Destination workspace no longer exists');
    let position = nextPosition([...snapshot.tabs, ...snapshot.folders]);
    for (const row of snapshot.tabs.filter(tab => tab.workspaceId === id)) {
      await transaction.update(tabs, [row.id], {workspaceId: targetId, position});
      position = nextPosition([{position}]);
    }
    for (const folder of snapshot.folders.filter(row => row.workspaceId === id)) {
      await transaction.update(folders, [folder.id], {workspaceId: targetId, position});
      position = nextPosition([{position}]);
    }
    // Favorite tabs follow their tabs to the destination's favorites; extension favorites go.
    let favoritePosition = nextPosition(snapshot.favorites.filter(row => row.workspaceId === targetId));
    for (const row of snapshot.favorites.filter(row => row.workspaceId === id)) {
      if (row.kind === 'tab') {await transaction.update(favorites, [row.id], {workspaceId: targetId, position: favoritePosition}); favoritePosition = nextPosition([{position: favoritePosition}]);}
      else await transaction.delete(favorites, [row.id]);
    }
    // Floating windows join the destination workspace, pinned ones alongside their tabs.
    for (const row of snapshot.floatingWindows.filter(row => row.workspaceId === id)) await transaction.update(floatingWindows, [row.id], {workspaceId: targetId});
    await transaction.delete(workspaces, [id]);
  }}),
  // Moves a workspace before `beforeId` (or to the end) and renumbers the bar's order.
  reorderWorkspace: factory.define({input: inputs.reorderWorkspace, async server({transaction}, {id, beforeId}) {
    const ordered = [...snapshot.workspaces].sort((a, b) => a.position.localeCompare(b.position));
    if (!ordered.some(row => row.id === id)) throw new Error('Workspace no longer exists');
    const others = ordered.filter(row => row.id !== id);
    const index = beforeId ? others.findIndex(row => row.id === beforeId) : others.length;
    others.splice(index < 0 ? others.length : index, 0, ordered.find(row => row.id === id)!);
    for (const [i, row] of others.entries()) if (row.position !== positionAt(i)) await transaction.update(workspaces, [row.id], {position: positionAt(i)});
  }}),
  // A window pinned to a tab must stay in that tab's workspace; an unpinned one must name an existing workspace.
  putFloatingWindow: factory.define({input: inputs.putFloatingWindow, async server({transaction}, row) {
    if (!await transaction.get(workspaces, [row.workspaceId])) throw new Error('Workspace does not exist');
    if (row.pinnedTabId) {
      const tab = await transaction.get(tabs, [row.pinnedTabId]);
      if (!tab || tab.workspaceId !== row.workspaceId) throw new Error('The pinned tab is no longer open in this workspace');
    }
    const {id: key, ...values} = row;
    if (await transaction.get(floatingWindows, [key])) await transaction.update(floatingWindows, [key], values);
    else await transaction.insert(floatingWindows, row);
  }}),
  patchFloatingWindow: factory.define({input: inputs.patchFloatingWindow, async server({transaction}, {id, patch}) {
    const existing = await transaction.get(floatingWindows, [id]);
    if (!existing) throw new Error('This floating window was closed');
    const row = floatingWindowRow.parse({...existing, pinnedTabId: existing.pinnedTabId ?? null, ...patch});
    if (patch.pinnedTabId) {
      const tab = await transaction.get(tabs, [patch.pinnedTabId]);
      if (!tab || tab.workspaceId !== row.workspaceId) throw new Error('The pinned tab is no longer open in this workspace');
    }
    const {id: key, ...values} = row;
    await transaction.update(floatingWindows, [key], values);
  }}),
  removeFloatingWindows: factory.define({input: inputs.removeFloatingWindows, async server({transaction}, ids) {
    for (const key of ids) if (await transaction.get(floatingWindows, [key])) await transaction.delete(floatingWindows, [key]);
  }}),
  removeTabs: factory.define({input: inputs.removeTabs, async server({transaction}, ids) {
    // Windows pinned to a closed tab close with it.
    for (const row of snapshot.floatingWindows.filter(row => row.pinnedTabId && ids.includes(row.pinnedTabId))) {
      if (await transaction.get(floatingWindows, [row.id])) await transaction.delete(floatingWindows, [row.id]);
    }
    for (const child of snapshot.tabs.filter(tab => tab.parentTabId && ids.includes(tab.parentTabId) && !ids.includes(tab.id))) {
      await transaction.update(tabs, [child.id], {parentTabId: null});
    }
    for (const key of ids) {
      if (await transaction.get(favorites, [key])) await transaction.delete(favorites, [key]);
      if (await transaction.get(folderTabs, [key])) await transaction.delete(folderTabs, [key]);
      if (await transaction.get(tabs, [key])) await transaction.delete(tabs, [key]);
    }
  }}),
});
export const clientCommands = hyapp.commandRegistry({
  removeFolder: clientFactory.define({contract: createCommandContract({input: inputs.removeFolder})}),
  createFolder: clientFactory.define({contract: createCommandContract({input: inputs.createFolder})}),
  updateFolder: clientFactory.define({contract: createCommandContract({input: inputs.updateFolder})}),
  moveSidebarItems: clientFactory.define({contract: createCommandContract({input: inputs.moveSidebarItems})}),

  setSidebarWidth: clientFactory.define({contract: createCommandContract({input: inputs.setSidebarWidth})}),
  setReaderAppearance: clientFactory.define({contract: createCommandContract({input: inputs.setReaderAppearance})}),
  ensureWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.ensureWorkspace})}),
  putWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.putWorkspace})}),
  moveItems: clientFactory.define({contract: createCommandContract({input: inputs.moveItems})}),
  placeTab: clientFactory.define({contract: createCommandContract({input: inputs.placeTab})}),
  promoteSubtab: clientFactory.define({contract: createCommandContract({input: inputs.promoteSubtab})}),
  reorderTab: clientFactory.define({contract: createCommandContract({input: inputs.reorderTab})}),
  setTabName: clientFactory.define({contract: createCommandContract({input: inputs.setTabName})}),
  putTabs: clientFactory.define({contract: createCommandContract({input: inputs.putTabs})}),
  updateWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.updateWorkspace})}),
  renameWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.renameWorkspace})}),
  removeWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.removeWorkspace})}),
  reorderWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.reorderWorkspace})}),
  removeTabs: clientFactory.define({contract: createCommandContract({input: inputs.removeTabs})}),
  putFloatingWindow: clientFactory.define({contract: createCommandContract({input: inputs.putFloatingWindow})}),
  patchFloatingWindow: clientFactory.define({contract: createCommandContract({input: inputs.patchFloatingWindow})}),
  removeFloatingWindows: clientFactory.define({contract: createCommandContract({input: inputs.removeFloatingWindows})}),
});
export const nextPosition = (rows: {position: string}[]) =>
  String(Math.max(0, ...rows.map(row => Number(row.position))) + 1024).padStart(16, '0');
