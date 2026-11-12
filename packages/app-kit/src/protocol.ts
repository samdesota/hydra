import {z} from 'zod';

export const identifier = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const manifestSchema = z.object({
  format: z.literal(1), id: identifier, name: z.string().trim().min(1).max(100),
  version: z.string().min(1).max(80),
  frontend: z.string().min(1), server: z.string().min(1),
}).strict();
export type AppManifest = z.infer<typeof manifestSchema>;
export const appPrincipal = z.object({appId: identifier, installationId: identifier, userId: z.string().min(1)}).strict();
export type AppPrincipal = z.infer<typeof appPrincipal>;
export const assetMetadata = z.object({
  id: z.uuid(), name: z.string().min(1).max(300), mimeType: z.string().max(200),
  byteSize: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type AppAsset = z.infer<typeof assetMetadata>;
