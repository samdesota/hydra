import {hydb, id, text, index} from '@438d/hydb';
import {createClientCommandFactory, createCommandContract, hyapp} from '@438d/hyapp';
import {z} from 'zod';

export const workspaces = hydb.table('workspaces', {
  id: id().primaryKey(), name: text().notNull(), position: text().notNull(),
});
export const tabs = hydb.table('tabs', {
  id: id().primaryKey(), workspaceId: id().notNull().references(() => workspaces.id),
  url: text().notNull(), title: text().notNull(), position: text().notNull(),
}, columns => [index('tabs_workspace').on(columns.workspaceId)]);
export const schema = hydb.schema({workspaces, tabs});
export const workspaceQuery = hydb.query(workspaces).orderBy(row => row.position.asc()).many();
export const tabsQuery = hydb.query(tabs).orderBy(row => row.position.asc()).many();
export const workspaceRow = z.object({id: z.uuid(), name: z.string().trim().min(1).max(100), position: z.string()});
export const tabRow = z.object({id: z.uuid(), workspaceId: z.uuid(), url: z.string(), title: z.string(), position: z.string()});
export const snapshotSchema = z.object({version: z.literal(1), revision: z.number().int().nonnegative(),
  workspaces: z.array(workspaceRow), tabs: z.array(tabRow)});
export type Workspace = z.infer<typeof workspaceRow>;
export type SavedTab = z.infer<typeof tabRow>;
export type Snapshot = z.infer<typeof snapshotSchema>;
// This is the trusted, local profile boundary. A remote transport will need
// authenticated principals and ownership policies before it can be exposed.
export const principal = z.object({scope: z.literal('profile')});
export const readPolicies = [hydb.readPolicy(principal).allowAll(workspaces), hydb.readPolicy(principal).allowAll(tabs)];
const writes = hydb.writePolicy(principal);
const factory = hyapp.commandFactory({principal, defaultPolicy: [writes.allowAll(workspaces), writes.allowAll(tabs)]});
const clientFactory = createClientCommandFactory();
const inputs = {
  putWorkspace: workspaceRow,
  putTabs: z.array(tabRow),
  removeTabs: z.array(z.uuid()),
  renameWorkspace: z.object({id: z.uuid(), name: workspaceRow.shape.name}),
  removeWorkspace: z.object({id: z.uuid(), targetId: z.uuid()}),
};
// HyDB transactions expose keyed reads. Capture the same locked snapshot used
// to materialize this command database so enumeration includes concurrent writes.
export const createServerCommands = (snapshot: Snapshot) => hyapp.commandRegistry({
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
  putWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.putWorkspace})}),
  putTabs: clientFactory.define({contract: createCommandContract({input: inputs.putTabs})}),
  renameWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.renameWorkspace})}),
  removeWorkspace: clientFactory.define({contract: createCommandContract({input: inputs.removeWorkspace})}),
  removeTabs: clientFactory.define({contract: createCommandContract({input: inputs.removeTabs})}),
});
export const nextPosition = (rows: {position: string}[]) =>
  String(Math.max(0, ...rows.map(row => Number(row.position))) + 1024).padStart(16, '0');
