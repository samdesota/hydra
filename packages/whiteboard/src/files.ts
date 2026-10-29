import {z} from 'zod';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_BOARD_BYTES = 100 * 1024 * 1024;
export const fileMime = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/css', 'text/javascript', 'application/json']);
export const filePath = z.string().min(1).max(300).regex(/^[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*$/)
  .refine(value => !value.split('/').some(part => part === '.' || part === '..') && value !== 'index.html', 'Use a relative attachment path');
export const fileManifest = z.array(z.object({path: filePath, assetId: z.uuid()}).strict()).max(100)
  .refine(files => new Set(files.map(file => file.path)).size === files.length, 'Duplicate attachment path');
export const storedFileSchema = z.object({id: z.uuid(), name: z.string().min(1).max(300),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), mimeType: fileMime, byteSize: z.number().int().positive().max(MAX_FILE_BYTES),
  width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
  // Only portable exports carry bytes. Normal synchronized documents do not.
  data: z.string().max(Math.ceil(MAX_FILE_BYTES / 3) * 4 + 100).optional(),
});
export type StoredFile = z.infer<typeof storedFileSchema>;
export const fileImportSchema = z.object({url: z.url().max(8192).optional(), path: z.string().min(1).max(4096).optional(), name: z.string().min(1).max(300).optional()}).strict()
  .refine(value => Number(!!value.url) + Number(!!value.path) === 1, 'Supply exactly one URL or local path');
export type FileResolver = (assetId: string) => Promise<string>;
