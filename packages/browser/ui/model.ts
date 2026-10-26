import {hydb, id, text, index, integer} from '@438d/hydb';
import {createClientCommandFactory, createCommandContract, hyapp} from '@438d/hyapp';
import {z} from 'zod';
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
export const schema = hydb.schema({workspaces, tabs, preferences});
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
const currentSnapshotSchema = legacySnapshotSchema.extend({version: z.literal(3),
  workspaces: z.array(workspaceRow), preferences: z.array(preferenceRow)});
export function migrateSnapshot(value: unknown, legacyHue: unknown = DEFAULT_HUE) {
  if ((value as {version?: number})?.version === 3) return currentSnapshotSchema.parse(value);
  const snapshot = legacySnapshots.parse(value);
  return {...snapshot, version: 3 as const, workspaces: snapshot.workspaces.map(row => ({
    ...row, emoji: '', hue: normalizeHue(legacyHue),
  }))};
}
export const snapshotSchema = z.union([currentSnapshotSchema, legacySnapshots.transform(value => migrateSnapshot(value))]);
export type Workspace = z.infer<typeof workspaceRow>;
export type SavedTab = z.infer<typeof tabRow>;
export type Snapshot = z.infer<typeof snapshotSchema>;
// This is the trusted, local profile boundary. A remote transport will need
// authenticated principals and ownership policies before it can be exposed.
export const principal = z.object({scope: z.literal('profile')});
export const readPolicies = [hydb.readPolicy(principal).allowAll(workspaces), hydb.readPolicy(principal).allowAll(tabs), hydb.readPolicy(principal).allowAll(preferences)];
const writes = hydb.writePolicy(principal);
const factory = hyapp.commandFactory({principal, defaultPolicy: [writes.allowAll(workspaces), writes.allowAll(tabs), writes.allowAll(preferences)]});
const clientFactory = createClientCommandFactory();
const inputs = {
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
    let position = nextPosition(snapshot.tabs);
    for (const row of snapshot.tabs.filter(tab => tab.workspaceId === id)) {
      await transaction.update(tabs, [row.id], {workspaceId: targetId, position});
      position = nextPosition([{position}]);
    }
    await transaction.delete(workspaces, [id]);
  }}),
  removeTabs: factory.define({input: inputs.removeTabs, async server({transaction}, ids) {
    for (const key of ids) if (await transaction.get(tabs, [key])) await transaction.delete(tabs, [key]);
  }}),
});
export const clientCommands = hyapp.commandRegistry({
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
