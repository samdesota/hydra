import {z} from 'zod';
import {defineIntegration} from '../../integrations/src/registry.ts';
export const epubManifest = defineIntegration({id: 'hydra.epub', version: '1.0.0', apiVersion: 1,
  name: 'Books', capabilities: ['EPUB library', 'Reader tabs', 'Whiteboard passages', 'Highlights']});
// Element ordinal + fraction within that element remains independent of the
// viewport's pagination. href identifies a spine document, optionally an anchor.
export const locationSchema = z.object({href: z.string().max(2000), element: z.number().int().min(0).max(100000), offset: z.number().min(0).max(1)}).strict();
export type Location = z.infer<typeof locationSchema>;
export const passageSchema = z.object({bookId: z.string().regex(/^[a-f0-9]{64}$/), location: locationSchema}).strict();
export type Passage = z.infer<typeof passageSchema>;
export const libraryUrl = 'hydra-books://library';
// Library sections live in the tab URL so the selected section survives restarts.
export const highlightsUrl = 'hydra-books://library/highlights';
export const isLibraryUrl = (url: string) => url === libraryUrl || url === highlightsUrl;
export const bookUrl = (id: string) => `hydra-books://${id}`;
export function bookRoute(url: string) {return /^hydra-books:\/\/(library(?:\/highlights)?|[a-f0-9]{64})$/.exec(url)?.[1];}
// Highlights address characters in a chapter's text, so they survive reflow and
// resizing; `location` is the nearest reading Location for navigation.
export const highlightColors = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;
export type HighlightColor = typeof highlightColors[number];
export const MAX_HIGHLIGHT_TEXT = 8000, MAX_HIGHLIGHT_NOTE = 4000;
// Character offset into the chapter's full text (independent of block markup).
const pointSchema = z.number().int().min(0).max(10_000_000);
// Fields the sandboxed page may author. The shell adds the book and timestamps.
export const highlightDraftSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{8,64}$/), href: z.string().max(2000), start: pointSchema, end: pointSchema,
  text: z.string().min(1).max(MAX_HIGHLIGHT_TEXT), color: z.enum(highlightColors), note: z.string().max(MAX_HIGHLIGHT_NOTE), location: locationSchema,
}).strict();
export const highlightSchema = highlightDraftSchema.extend({bookId: z.string().regex(/^[a-f0-9]{64}$/), created: z.number(), updated: z.number()}).strict();
export type HighlightDraft = z.infer<typeof highlightDraftSchema>;
export type Highlight = z.infer<typeof highlightSchema>;
export type Metadata = {title: string; author: string; cover?: string; toc: {label: string; href: string}[]; spine: string[]};
export type Book = {id: string; metadata: Metadata; file: Blob; added: number; progress?: Location};
export const passageContent = (passage: Passage) => JSON.stringify({integrationId: epubManifest.id, version: 1, data: passageSchema.parse(passage)});
export const passageCardSize = {width: 640, height: 640};
// A highlight card keeps a copy of the quoted text so it stays readable if the
// book or highlight is removed; the note is always read from the highlight.
export const highlightCardSchema = z.object({
  bookId: z.string().regex(/^[a-f0-9]{64}$/), highlightId: highlightDraftSchema.shape.id,
  text: highlightDraftSchema.shape.text, color: z.enum(highlightColors), location: locationSchema,
}).strict();
export type HighlightCard = z.infer<typeof highlightCardSchema>;
// Height is a fallback: the card sizes itself to its quote and note.
export const highlightCardSize = {width: 340, height: 160};
export const highlightCardContent = (highlight: Highlight) => JSON.stringify({integrationId: epubManifest.id, kind: 'highlight', version: 1,
  data: highlightCardSchema.parse({bookId: highlight.bookId, highlightId: highlight.id, text: highlight.text, color: highlight.color, location: highlight.location})});
export function chapterLabel(metadata: Metadata | undefined, href: string) {
  const base = href.split('#')[0];
  const entry = metadata?.toc.find(item => item.href.split('#')[0] === base);
  if (entry) return entry.label;
  const index = metadata?.spine.indexOf(base) ?? -1;
  return index >= 0 ? `Chapter ${index + 1}` : '';
}
// Reader appearance is one profile-wide preference (stored in the browser's
// HyDB preferences). Contrast moves only the text color: 50 is the default ink;
// higher is darker text in light mode and brighter text in dark mode.
export const readerFonts = {
  serif: {label: 'Georgia', stack: 'Georgia, serif'},
  book: {label: 'Iowan Old Style', stack: '"Iowan Old Style", "Palatino Linotype", Palatino, serif'},
  sans: {label: 'System sans', stack: 'system-ui, -apple-system, "Segoe UI", sans-serif'},
  mono: {label: 'Monospace', stack: 'ui-monospace, Menlo, Consolas, monospace'},
} as const;
export type ReaderFont = keyof typeof readerFonts;
export const MIN_READER_FONT_SIZE = 14, MAX_READER_FONT_SIZE = 30;
export const readerAppearanceSchema = z.object({
  contrast: z.number().int().min(0).max(100), font: z.enum(Object.keys(readerFonts) as [ReaderFont, ...ReaderFont[]]),
  size: z.number().int().min(MIN_READER_FONT_SIZE).max(MAX_READER_FONT_SIZE),
}).strict();
export type ReaderAppearance = z.infer<typeof readerAppearanceSchema>;
export const defaultReaderAppearance: ReaderAppearance = {contrast: 50, font: 'serif', size: 19};
const round = (value: number) => Math.round(value * 1000) / 1000;
/** OKLCH lightness and chroma of the book text; the hue comes from the workspace. */
export function readerInkTone(theme: 'light' | 'dark', contrast: number) {
  const value = Math.max(0, Math.min(100, contrast)), low = Math.min(value, 50) / 50, high = Math.max(value - 50, 0) / 50;
  // 0 → faint text, 50 → default ink (.27 / .95), 100 → black / white.
  const [faint, ink, extreme, chroma] = theme === 'light' ? [.6, .27, 0, .018] : [.62, .95, 1, .012];
  const l = value <= 50 ? faint + (ink - faint) * low : ink + (extreme - ink) * high;
  return {l: round(l), c: round(chroma * (1 - high))};
}
