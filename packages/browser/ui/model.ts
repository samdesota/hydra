import {folderTree} from './folder-tree';
import {hydb, id, text, index, integer} from '@438d/hydb';
import {createClientCommandFactory, createCommandContract, hyapp} from '@438d/hyapp';
import {z} from 'zod';
import {folders, folderTabs, folderRow, folderTabRow, folderInputs, positionAt} from './folder-model';
import {DEFAULT_HUE, isWorkspaceEmoji, normalizeHue} from './workspace-appearance';

export const workspaces = hydb.table('workspaces', {
  id: id().primaryKey(), name: text().notNull(), position: text().notNull(),
  emoji: text().notNull(), hue: integer().notNull(),
});
export const tabs = hydb.table('tabs', {
  id: id().primaryKey(), workspaceId: id().notNull().references(() => workspaces.id),
  url: text().notNull(), title: text().notNull(), position: text().notNull(),
}, columns => [index('tabs_workspace').on(columns.workspaceId)]);
export const DEFAULT_SIDEBAR_WIDTH = 224;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 480;
export const preferences = hydb.table('preferences', {
  id: text().primaryKey(), sidebarWidth: integer().notNull(),
});
export const preferencesQuery = hydb.query(preferences).many();
export const sidebarWidthInput = z.number().int().min(MIN_SIDEBAR_WIDTH).max(MAX_SIDEBAR_WIDTH);
const preferenceRow = z.object({id: z.string(), sidebarWidth: sidebarWidthInput});
export const schema = hydb.schema({workspaces, tabs, preferences, folders, folderTabs});
export const workspaceQuery = hydb.query(workspaces).orderBy(row => row.position.asc()).many();
export const tabsQuery = hydb.query(tabs).orderBy(row => row.position.asc()).many();
const legacyWorkspaceRow = z.object({id: z.uuid(), name: z.string().trim().min(1).max(100), position: z.string()});
export const tabRow = z.object({id: z.uuid(), workspaceId: z.uuid(), url: z.string(), title: z.string(), position: z.string()});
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
const currentSnapshotSchema = v3SnapshotSchema.extend({version: z.literal(4), folders: z.array(folderRow), folderTabs: z.array(folderTabRow)});
export function migrateSnapshot(value: unknown, legacyHue: unknown = DEFAULT_HUE) {
  if ((value as {version?: number})?.version === 4) return currentSnapshotSchema.parse(value);
  if ((value as {version?: number})?.version === 3) return {...v3SnapshotSchema.parse(value), version: 4 as const, folders: [], folderTabs: []};
  const snapshot = legacySnapshots.parse(value);
  return {...snapshot, version: 4 as const, folders: [], folderTabs: [], workspaces: snapshot.workspaces.map(row => ({
    ...row, emoji: '', hue: normalizeHue(legacyHue),
  }))};
}
export const snapshotSchema = z.union([currentSnapshotSchema, z.union([v3SnapshotSchema, legacySnapshots]).transform(value => migrateSnapshot(value))]);
export type Workspace = z.infer<typeof workspaceRow>;
export type SavedTab = z.infer<typeof tabRow>;
export type Snapshot = z.infer<typeof snapshotSchema>;
// This is the trusted, local profile boundary. A remote transport will need
// authenticated principals and ownership policies before it can be exposed.
export const principal = z.object({scope: z.literal('profile')});
export const readPolicies = [hydb.readPolicy(principal).allowAll(workspaces), hydb.readPolicy(principal).allowAll(tabs), hydb.readPolicy(principal).allowAll(preferences), hydb.readPolicy(principal).allowAll(folders), hydb.readPolicy(principal).allowAll(folderTabs)];
const writes = hydb.writePolicy(principal);
const factory = hyapp.commandFactory({principal, defaultPolicy: [writes.allowAll(workspaces), writes.allowAll(tabs), writes.allowAll(preferences), writes.allowAll(folders), writes.allowAll(folderTabs)]});
const clientFactory = createClientCommandFactory();
const inputs = {
  ...folderInputs,
  setSidebarWidth: sidebarWidthInput,
  putWorkspace: workspaceRow,
  ensureWorkspace: workspaceRow,
  putTabs: z.array(tabRow),
  reorderTab: z.object({workspaceId: z.uuid(), id: z.uuid(), beforeId: z.uuid().nullable()}),
  removeTabs: z.array(z.uuid()),
  updateWorkspace: appearanceInput.extend({id: z.uuid(), name: workspaceRow.shape.name}),
  renameWorkspace: z.object({id: z.uuid(), name: workspaceRow.shape.name}),
  removeWorkspace: z.object({id: z.uuid(), targetId: z.uuid()}),
};
// HyDB transactions expose keyed reads. Capture the same locked snapshot used
// to materialize this command database so enumeration includes concurrent writes.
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
      else await transaction.update(tabs, [id], {position: positionAt(index)});
    }
  }}),
  updateFolder: factory.define({input: inputs.updateFolder, async server({transaction}, {id, ...values}) {
    if (!await transaction.get(folders, [id])) throw new Error('Folder no longer exists');
    await transaction.update(folders, [id], values);
  }}),
  moveSidebarItems: factory.define({input: inputs.moveSidebarItems, async server({transaction}, input) {
    if (!await transaction.get(workspaces, [input.workspaceId])) throw new Error('Workspace no longer exists');
    const target = input.folderId && snapshot.folders.find(row => row.id === input.folderId);
    if (input.folderId && (!target || target.workspaceId !== input.workspaceId)) throw new Error('Destination folder no longer exists');
    const tree = folderTree(snapshot);
    if (input.ids.some(id => !tree.byId.has(id))) throw new Error('Dragged item no longer exists');
    const ids = tree.roots(input.ids);
    if (input.folderId && ids.some(id => tree.subtree(id).has(input.folderId!))) throw new Error('A folder cannot be nested inside itself or its descendants');
    const destination = tree.children(input.workspaceId, input.folderId).filter(row => !ids.includes(row.id));
    if (input.beforeId && ids.includes(input.beforeId)) return;
    const index = input.beforeId === null ? destination.length : destination.findIndex(row => row.id === input.beforeId);
    if (index < 0) throw new Error('Drop destination no longer exists');
    destination.splice(index, 0, ...ids.map(id => tree.byId.get(id)!));
    for (const id of ids) {
      if (input.folderId) {
        if (tree.parent(id)) await transaction.update(folderTabs, [id], {folderId: input.folderId});
        else await transaction.insert(folderTabs, {id, folderId: input.folderId});
      } else if (tree.parent(id)) await transaction.delete(folderTabs, [id]);
      // Move every descendant together; folder-local ordering and nesting stay intact.
      for (const child of tree.subtree(id)) {
        if (snapshot.folders.some(folder => folder.id === child)) await transaction.update(folders, [child], {workspaceId: input.workspaceId});
        else await transaction.update(tabs, [child], {workspaceId: input.workspaceId});
      }
    }
    for (const [index, row] of destination.entries()) {
      if (snapshot.folders.some(folder => folder.id === row.id)) await transaction.update(folders, [row.id], {position: positionAt(index)});
      else await transaction.update(tabs, [row.id], {position: positionAt(index)});
    }
  }}),

  setSidebarWidth: factory.define({input: inputs.setSidebarWidth, async server({transaction}, sidebarWidth) {
    if (await transaction.get(preferences, ['profile'])) await transaction.update(preferences, ['profile'], {sidebarWidth});
    else await transaction.insert(preferences, {id: 'profile', sidebarWidth});
  }}),
  ensureWorkspace: factory.define({input: inputs.ensureWorkspace, async server({transaction}, row) {
    if (!snapshot.workspaces.length) await transaction.insert(workspaces, row);
  }}),
  putWorkspace: factory.define({input: inputs.putWorkspace, async server({transaction}, row) {
    const {id: key, ...values} = row;
    if (await transaction.get(workspaces, [key])) await transaction.update(workspaces, [key], values);
    else await transaction.insert(workspaces, row);
  }}),
  putTabs: factory.define({input: inputs.putTabs, async server({transaction}, rows) {
    for (const row of rows) {
      if (!await transaction.get(workspaces, [row.workspaceId])) throw new Error("Workspace does not exist");
      const existing = await transaction.get(tabs, [row.id]);
      if (existing && existing.workspaceId !== row.workspaceId && await transaction.get(folderTabs, [row.id])) await transaction.delete(folderTabs, [row.id]);
      const {id: key, ...values} = row;
      if (await transaction.get(tabs, [key])) await transaction.update(tabs, [key], values);
      else await transaction.insert(tabs, row);
    }
  }}),
  reorderTab: factory.define({input: inputs.reorderTab, async server({transaction}, {workspaceId, id, beforeId}) {
    // Resolve the destination against the locked, current snapshot, not a drag-time copy.
    const rows = snapshot.tabs.filter(tab => tab.workspaceId === workspaceId);
    const moving = rows.find(tab => tab.id === id);
    if (!moving) throw new Error('Tab no longer exists in this workspace');
    if (beforeId === id) return;
    const ordered = rows.filter(tab => tab.id !== id);
    const index = beforeId === null ? ordered.length : ordered.findIndex(tab => tab.id === beforeId);
    if (index < 0) throw new Error('Destination tab no longer exists in this workspace');
    ordered.splice(index, 0, moving);
    if (ordered.every((tab, i) => tab.id === rows[i]?.id)) return;
    for (const [index, tab] of ordered.entries()) {
      const position = String((index + 1) * 1024).padStart(16, '0');
      if (tab.position !== position) await transaction.update(tabs, [tab.id], {position});
    }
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
    await transaction.delete(workspaces, [id]);
  }}),
  removeTabs: factory.define({input: inputs.removeTabs, async server({transaction}, ids) {
    for (const key of ids) {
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
  ensureWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.ensureWorkspace})}),
  putWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.putWorkspace})}),
  reorderTab: clientFactory.define({contract: createCommandContract({input: inputs.reorderTab})}),
  putTabs: clientFactory.define({contract: createCommandContract({input: inputs.putTabs})}),
  updateWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.updateWorkspace})}),
  renameWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.renameWorkspace})}),
  removeWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.removeWorkspace})}),
  removeTabs: clientFactory.define({contract: createCommandContract({input: inputs.removeTabs})}),
});
export const nextPosition = (rows: {position: string}[]) =>
  String(Math.max(0, ...rows.map(row => Number(row.position))) + 1024).padStart(16, '0');
