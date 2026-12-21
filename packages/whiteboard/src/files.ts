import {z} from 'zod';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
// PDFs are read in ranges and uploaded through the native staging channel, so
// they may be much larger than images. Keep in sync with workspace_handler.cc.
export const MAX_PDF_BYTES = 512 * 1024 * 1024;
export const MAX_BOARD_BYTES = 1024 * 1024 * 1024;
export const maxBytes = (mimeType: string) => mimeType === 'application/pdf' ? MAX_PDF_BYTES : MAX_FILE_BYTES;
export const formatBytes = (bytes: number) => bytes >= 1024 * 1024 * 1024 ? `${bytes / 1024 / 1024 / 1024} GiB` : `${Math.round(bytes / 1024 / 1024)} MiB`;
export const fileMime = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/css', 'text/javascript', 'application/json']);
export const filePath = z.string().min(1).max(300).regex(/^[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*$/)
  .refine(value => !value.split('/').some(part => part === '.' || part === '..') && value !== 'index.html', 'Use a relative attachment path');
export const fileManifest = z.array(z.object({path: filePath, assetId: z.uuid()}).strict()).max(100)
  .refine(files => new Set(files.map(file => file.path)).size === files.length, 'Duplicate attachment path');
export const storedFileSchema = z.object({id: z.uuid(), name: z.string().min(1).max(300),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), mimeType: fileMime, byteSize: z.number().int().positive().max(MAX_PDF_BYTES),
  width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
  // Only portable exports carry bytes. Normal synchronized documents do not.
  data: z.string().max(Math.ceil(MAX_PDF_BYTES / 3) * 4 + 100).optional(),
}).refine(file => file.byteSize <= maxBytes(file.mimeType), `Images and text files must be at most ${MAX_FILE_BYTES / 1024 / 1024} MiB; PDFs at most ${MAX_PDF_BYTES / 1024 / 1024} MiB`);
export type StoredFile = z.infer<typeof storedFileSchema>;
export const fileImportSchema = z.object({url: z.url().max(8192).optional(), path: z.string().min(1).max(4096).optional(), name: z.string().min(1).max(300).optional()}).strict()
  .refine(value => Number(!!value.url) + Number(!!value.path) === 1, 'Supply exactly one URL or local path');
export type FileResolver = (assetId: string) => Promise<string>;
// Large documents are read in bounded byte ranges instead of whole data URLs.
export const MAX_RANGE_BYTES = 1024 * 1024;
export const fileRangeSchema = z.object({boardId: z.uuid(), assetId: z.uuid(), offset: z.number().int().nonnegative(), length: z.number().int().positive().max(MAX_RANGE_BYTES)}).strict();
export type FileRangeReader = (assetId: string, offset: number, length: number) => Promise<Uint8Array>;
// A capability URL that serves `?offset=&length=` byte ranges directly from the browser.
// A URL for one reader. Release it when that reader closes; it then stops working.
export interface FileUrl {url: string; release(): void}
export type FileUrlResolver = (assetId: string) => Promise<FileUrl | undefined>;
// Native byte channel (Hydra's browser process). Without it, files travel as base64 board RPC.
export interface NativeFiles {
  url(boardId: string, sha256: string, byteSize: number): Promise<string>;
  // Missing on older native builds, whose URLs last until the browser quits.
  releaseUrl?(url: string): void;
  stage(uploadId: string, offset: number, data: ArrayBuffer): Promise<void>;
}
export const STAGE_PIECE_BYTES = 4 * 1024 * 1024;
