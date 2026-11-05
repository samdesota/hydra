import {z} from 'zod';

// Shared by account connectors and local integrations. Authentication belongs
// to the connector capability, not to every integration.
export const manifestSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+$/),
  version: z.string().min(1), apiVersion: z.literal(1), name: z.string().min(1),
  capabilities: z.array(z.string()),
});
export type IntegrationManifest = z.infer<typeof manifestSchema>;
export function defineIntegration<T extends IntegrationManifest>(manifest: T): Readonly<T> {
  manifestSchema.parse(manifest);
  return Object.freeze(manifest);
}
export type IntegrationLauncherIcon = 'book' | 'globe' | 'grid' | 'layers';
export type IntegrationLauncherItem = {id: string; title: string; detail: string; url: string; icon?: IntegrationLauncherIcon; thumbnail?: string};
export type IntegrationLauncherProvider = {search: (query: string) => readonly IntegrationLauncherItem[] | Promise<readonly IntegrationLauncherItem[]>};
export type IntegrationLauncherResult = IntegrationLauncherItem & {integrationId: string};
export function createIntegrationRegistry<T extends {manifest: IntegrationManifest; launcher?: IntegrationLauncherProvider}>(entries: readonly T[]) {
  const values = new Map<string, T>();
  for (const entry of entries) {
    manifestSchema.parse(entry.manifest);
    if (values.has(entry.manifest.id)) throw new Error(`Duplicate integration: ${entry.manifest.id}`);
    values.set(entry.manifest.id, entry);
  }
  return {all: () => [...values.values()], get: (id: string) => values.get(id), async searchLauncher(query: string): Promise<IntegrationLauncherResult[]> {
    const providers = [...values.values()].filter(entry => entry.launcher);
    const batches = await Promise.allSettled(providers.map(async entry => {
      const items = await entry.launcher!.search(query), ids = new Set<string>();
      return items.map(item => {
        if (!item.id || ids.has(item.id)) throw new Error(`Duplicate launcher result: ${entry.manifest.id}:${item.id}`);
        ids.add(item.id);
        return {...item, id: `${entry.manifest.id}:${item.id}`, integrationId: entry.manifest.id};
      });
    }));
    // One broken extension must not prevent the other launcher providers from
    // returning results.
    return batches.flatMap(batch => batch.status === 'fulfilled' ? batch.value : []);
  }};
}
export type ToolContext = {
  tools: {name: string; description: string; inputSchema: object}[];
  call: (name: string, input: unknown) => Promise<unknown>;
};
// Preserve connector discovery handles and turn-scoped authorization. Local
// integrations can supply their own context without credentials or account IDs.
export function integrationToolContext(contexts: ToolContext[]): ToolContext {
  const owners = new Map<string, ToolContext>();
  for (const context of contexts) for (const tool of context.tools) {
    if (owners.has(tool.name)) throw new Error(`Duplicate integration tool: ${tool.name}`);
    owners.set(tool.name, context);
  }
  return {tools: contexts.flatMap(context => context.tools), async call(name, input) {
    const owner = owners.get(name);
    if (!owner) throw new Error('Unknown integration tool.');
    return owner.call(name, input);
  }};
}
export const integrationCardSchema = z.object({
  integrationId: manifestSchema.shape.id, version: z.number().int().positive(), data: z.record(z.string(), z.unknown()),
}).strict();
export type IntegrationCard = z.infer<typeof integrationCardSchema>;
export function parseIntegrationCard(content: string) {return integrationCardSchema.parse(JSON.parse(content));}
