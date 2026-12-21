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
export type IntegrationLauncherItem = {id: string; title: string; detail: string; url: string};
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
  /** `requiresApproval` tools are not pre-approved: each call follows the conversation's approval mode. */
  tools: {name: string; description: string; inputSchema: object; requiresApproval?: boolean}[];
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
// One integration can own several kinds of card (for example a book passage
// and a book highlight). Cards saved before kinds existed use `defaultCardKind`.
export const cardKindSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const defaultCardKind = 'default';
export const integrationCardSchema = z.object({
  integrationId: manifestSchema.shape.id, kind: cardKindSchema.optional(), version: z.number().int().positive(), data: z.record(z.string(), z.unknown()),
}).strict();
export type IntegrationCard = z.infer<typeof integrationCardSchema>;
export function parseIntegrationCard(content: string) {return integrationCardSchema.parse(JSON.parse(content));}
export const integrationCardKind = (card: {kind?: string}) => card.kind ?? defaultCardKind;
/** Serializes card content; the default kind is omitted so older builds can still read it. */
export function integrationCardContent(card: IntegrationCard) {
  const {kind, ...rest} = integrationCardSchema.parse(card);
  return JSON.stringify(kind && kind !== defaultCardKind ? {integrationId: rest.integrationId, kind, version: rest.version, data: rest.data} : rest);
}
// A card kind's contract: its payload version, validation and default size.
export type IntegrationCardDefinition = {version: number; validate: (data: unknown) => unknown; width: number; height: number};
