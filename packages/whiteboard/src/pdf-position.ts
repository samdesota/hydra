import {z} from 'zod';

// A PDF card's content is its reading position: the topmost visible page and
// how far (0–1) that page has scrolled past the card's top edge. Fractions keep
// the position stable when the card is resized and pages re-render at a new scale.
// `zoom` is relative to fitting the page width (1, the default, is omitted).
export const MIN_PDF_ZOOM = .25, MAX_PDF_ZOOM = 5;
export const pdfPositionSchema = z.object({page: z.number().int().min(1).max(1_000_000), offset: z.number().min(0).max(1),
  zoom: z.number().min(MIN_PDF_ZOOM).max(MAX_PDF_ZOOM).optional()}).strict();
export type PdfPosition = z.infer<typeof pdfPositionSchema>;
export const PDF_MIME = 'application/pdf';
export function parsePdfPosition(content: string): PdfPosition {
  return content ? pdfPositionSchema.parse(JSON.parse(content)) : {page: 1, offset: 0};
}
export function validPdfPosition(content: string) {
  try {parsePdfPosition(content); return true;} catch {return false;}
}
export const clampPdfZoom = (zoom: number) => Math.min(MAX_PDF_ZOOM, Math.max(MIN_PDF_ZOOM, zoom));
export function pdfPositionContent(position: PdfPosition) {
  const zoom = position.zoom === undefined ? 1 : Math.round(clampPdfZoom(position.zoom) * 100) / 100;
  return JSON.stringify({page: position.page, offset: Math.round(Math.min(1, Math.max(0, position.offset)) * 10_000) / 10_000, ...(zoom === 1 ? {} : {zoom})});
}
// The host verifies the bytes; this only routes a chosen or dropped file.
export const isPdf = (file: File) => file.type === PDF_MIME || /\.pdf$/i.test(file.name);
