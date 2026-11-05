import {z} from 'zod';
import {defineIntegration} from '../../integrations/src/registry.ts';
export const epubManifest = defineIntegration({id: 'hydra.epub', version: '1.0.0', apiVersion: 1,
  name: 'Books', capabilities: ['EPUB library', 'Reader tabs', 'Whiteboard passages']});
// Element ordinal + fraction within that element remains independent of the
// viewport's pagination. href identifies a spine document, optionally an anchor.
export const locationSchema = z.object({href: z.string().max(2000), element: z.number().int().min(0).max(100000), offset: z.number().min(0).max(1)}).strict();
export type Location = z.infer<typeof locationSchema>;
export const passageSchema = z.object({bookId: z.string().regex(/^[a-f0-9]{64}$/), location: locationSchema}).strict();
export type Passage = z.infer<typeof passageSchema>;
export const libraryUrl = 'hydra-books://library';
export const bookUrl = (id: string) => `hydra-books://${id}`;
export function bookRoute(url: string) {return /^hydra-books:\/\/(library|[a-f0-9]{64})$/.exec(url)?.[1];}
export type Metadata = {title: string; author: string; cover?: string; toc: {label: string; href: string}[]; spine: string[]};
export type Book = {id: string; metadata: Metadata; file: Blob; added: number; progress?: Location};
export const passageContent = (passage: Passage) => JSON.stringify({integrationId: epubManifest.id, version: 1, data: passageSchema.parse(passage)});
