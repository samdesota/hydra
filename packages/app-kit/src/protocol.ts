import {z} from 'zod';

export const identifier = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
// An in-app route a contribution opens. `{uuid}` is replaced with a fresh UUID
// each time, so every launch can address its own resource (e.g. `/t/{uuid}`).
const contributionRoute = z.string().max(512).regex(/^\/(?!\/)[^\s\\]*$/);
const contribution = z.object({id: identifier, title: z.string().trim().min(1).max(80), detail: z.string().max(200).optional(), route: contributionRoute}).strict();
// Places in Hydra's own UI where an installed app (a "module") adds entries.
// They only open the app's own routes as tabs or whiteboard cards; they never
// give the app code access to the shell.
export const contributesSchema = z.object({
  // Rows in the new-tab launcher. Choosing one opens the route in a new tab.
  launcher: z.array(contribution).max(8).optional(),
  // Items in a whiteboard's add-card menu. Choosing one places an app card.
  boardMenu: z.array(contribution.extend({width: z.number().int().min(160).max(4000).optional(), height: z.number().int().min(120).max(4000).optional()}).strict()).max(8).optional(),
}).strict();
export type AppContributions = z.infer<typeof contributesSchema>;
export const manifestSchema = z.object({
  format: z.literal(1), id: identifier, name: z.string().trim().min(1).max(100),
  version: z.string().min(1).max(80),
  frontend: z.string().min(1), server: z.string().min(1),
  // The app kit (a "way of building": framework, UI library and CSS pipeline)
  // its source uses. Apps without one predate kits and use "solid-paper".
  kit: identifier.optional(),
  description: z.string().max(400).optional(),
  // A glyph from Hydra's shared icon set, shown for the app's tabs, cards and
  // launcher rows until the user picks their own emoji or image.
  icon: z.object({type: z.literal('glyph'), name: z.string().regex(/^[a-z][a-z-]{0,39}$/)}).strict().optional(),
  contributes: contributesSchema.optional(),
}).strict();
export type AppManifest = z.infer<typeof manifestSchema>;
// Expands `{uuid}` placeholders in a contribution route.
export function contributionRouteFor(route: string, uuid: () => string = () => crypto.randomUUID()) {
  return route.replace(/\{uuid\}/g, () => uuid());
}
export const appPrincipal = z.object({appId: identifier, installationId: identifier, userId: z.string().min(1)}).strict();
export type AppPrincipal = z.infer<typeof appPrincipal>;
export const assetMetadata = z.object({
  id: z.uuid(), name: z.string().min(1).max(300), mimeType: z.string().max(200),
  byteSize: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type AppAsset = z.infer<typeof assetMetadata>;
