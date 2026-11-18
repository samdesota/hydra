import {createEffect, createResource, Show, onCleanup, onMount} from 'solid-js';
import {readArchive} from './archive';
import {readerSource} from './runtime';
import {frameCardDrag, isFrameDragMessage, type CardDrag, type CardDragItem} from '../../integrations/src/card-drag';
import {highlightDraftSchema, locationSchema, readerFonts, readerInkTone, type ReaderAppearance, type Book, type Highlight, type HighlightDraft, type Location, type Metadata} from './model';

export async function inspectBook(file: File): Promise<Book> {
  const files = await readArchive(file);
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const id = [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const metadata = await new Promise<Metadata>((resolve, reject) => {
    const frame = document.createElement('iframe'); frame.hidden = true; frame.setAttribute('sandbox', 'allow-scripts');
    const finish = (error?: unknown, value?: Metadata) => {clearTimeout(timeout); window.removeEventListener('message', receive); frame.remove(); error ? reject(error) : resolve(value!);};
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      if (event.data?.type === 'epub-ready') frame.contentWindow!.postMessage({type: 'epub-load', files, inspect: true}, '*');
      if (event.data?.type === 'epub-metadata') finish(undefined, event.data.value);
      if (event.data?.type === 'epub-error') finish(new Error(String(event.data.value)));
    };
    const timeout = setTimeout(() => finish(new Error('EPUB import timed out.')), 20000);
    window.addEventListener('message', receive); frame.src = readerSource(); document.body.append(frame);
  });
  return {id, metadata, file, added: Date.now()};
}
export function BookFrame(props: {book: Book; initial?: Location; previewJumps?: boolean; embedded?: boolean; explore?: (value: Location) => void; readingPointer?: (at: number) => void; location: (value: Location) => void; displayed: (value: Location) => void; controls: (send: (message: object) => void) => void; error: (value: string) => void;
  // Text contrast, font and size; omitted (whiteboard passages) keeps the defaults.
  appearance?: () => ReaderAppearance;
  highlights?: () => Highlight[]; saveHighlight?: (value: HighlightDraft) => void; deleteHighlight?: (id: string) => void;
  // Highlights dragged out of the page become whiteboard cards.
  cardDrag?: CardDrag; dragHighlight?: (id: string) => CardDragItem | undefined}) {
  const [files] = createResource(() => props.book.id, () => readArchive(props.book.file));
  return <Show when={!files.error} fallback={<p role="alert">{String(files.error)}</p>}><Show when={files()} keyed fallback={<p>Opening book…</p>}>{archive => {
    let frame!: HTMLIFrameElement;
    let themeObserver: MutationObserver | undefined, loaded = false;
    const relayDrag = props.cardDrag && frameCardDrag(props.cardDrag, () => frame);
    // Only drawing fields cross into the sandbox; it never sees other books.
    const sendHighlights = (values = props.highlights?.() || []) => {
      if (loaded) frame.contentWindow?.postMessage({type: 'epub-highlights', value: values.map(({bookId: _book, created: _created, updated: _updated, ...value}) => value)}, '*');
    };
    createEffect(() => {if (props.highlights) sendHighlights(props.highlights());});
    const sendTheme = () => {
      const root = frame.getRootNode(), host = root instanceof ShadowRoot ? root.host as HTMLElement : undefined;
      const theme = host?.dataset.theme || document.documentElement.dataset.theme || 'light';
      const hue = Number.parseFloat(getComputedStyle(frame).getPropertyValue('--ds-hue'));
      const mode = theme === 'dark' ? 'dark' : 'light', appearance = props.appearance?.();
      const tone = appearance && readerInkTone(mode, appearance.contrast);
      frame.contentWindow?.postMessage({type: 'epub-theme', value: mode, hue: Number.isFinite(hue) ? hue : 250,
        inkL: tone?.l, inkC: tone?.c, font: appearance ? readerFonts[appearance.font].stack : '', size: appearance?.size}, '*');
    };
    createEffect(() => {props.appearance?.(); if (frame) sendTheme();});
    const receive = (event: MessageEvent) => {
      if (event.source !== frame?.contentWindow) return;
      if (event.data?.type === 'epub-ready') {sendTheme(); frame.contentWindow!.postMessage({type: 'epub-load', files: archive, location: props.initial, previewJumps: props.previewJumps, embedded: props.embedded, highlights: !!props.highlights, drag: !!props.cardDrag}, '*'); loaded = true; sendHighlights();}
      if (event.data?.type === 'epub-highlight-save' && props.saveHighlight) {
        const value = highlightDraftSchema.safeParse(event.data.value);
        if (value.success && props.book.metadata.spine.includes(value.data.href)) props.saveHighlight(value.data);
      }
      if (event.data?.type === 'epub-highlight-delete' && typeof event.data.value === 'string') props.deleteHighlight?.(event.data.value);
      // The page only names a highlight; the card is built here from stored data.
      if (event.data?.type === 'epub-card-drag' && relayDrag && isFrameDragMessage(event.data.value)) {
        const id = String((event.data.value as {id?: unknown}).id ?? '');
        relayDrag(event.data.value, () => props.dragHighlight?.(id));
      }
      if (event.data?.type === 'epub-reading-pointer' && typeof event.data.value === 'number') props.readingPointer?.(event.data.value);
      if (event.data?.type === 'epub-explore') {const value = locationSchema.safeParse(event.data.value); if (value.success && props.book.metadata.spine.includes(value.data.href.split('#')[0])) props.explore?.(value.data);}
      if (event.data?.type === 'epub-location' || event.data?.type === 'epub-displayed') {
        const value = locationSchema.safeParse(event.data.value);
        if (value.success && props.book.metadata.spine.includes(value.data.href.split('#')[0])) {
          if (event.data.type === 'epub-location') props.location(value.data); else props.displayed(value.data);
        }
      }
      if (event.data?.type === 'epub-error') props.error(String(event.data.value));
    };
    onMount(() => {
      window.addEventListener('message', receive); props.controls(message => frame.contentWindow?.postMessage(message, '*'));
      const root = frame.getRootNode(), host = root instanceof ShadowRoot ? root.host : undefined;
      themeObserver = new MutationObserver(sendTheme); themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme', 'style']});
      if (host) themeObserver.observe(host, {attributes: true, attributeFilter: ['data-theme', 'style']});
    });
    onCleanup(() => {window.removeEventListener('message', receive); themeObserver?.disconnect();});
    return <iframe ref={frame} title={props.book.metadata.title} sandbox="allow-scripts" src={readerSource()}/>;
  }}</Show></Show>;
}
