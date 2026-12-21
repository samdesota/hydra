/// <reference path="./pdf-runtime.d.ts" />
import {createEffect, createSignal, on, onCleanup, Show, untrack} from 'solid-js';
import {runtime, worker} from 'hydra:pdf-runtime';
import type {Asset} from './model';
import {MAX_RANGE_BYTES, type FileRangeReader, type FileUrl, type FileUrlResolver} from './files';
import {clampPdfZoom, MAX_PDF_ZOOM, MIN_PDF_ZOOM, parsePdfPosition, pdfPositionContent, pdfPositionSchema} from './pdf-position';
import {pdfFrameSource, type PdfFindResult, type PdfFrameMessage, type PdfHostMessage} from './pdf-protocol';

// The board bridge buffers at most 32 transfers; pdf.js may ask for many ranges
// at once, so reads from every PDF card share a small queue.
let active = 0;
const waiting: (() => void)[] = [];
async function limited<T>(task: () => Promise<T>) {
  if (active >= 4) await new Promise<void>(resolve => waiting.push(resolve));
  active++;
  try {return await task();} finally {active--; waiting.shift()?.();}
}

// The reader runs pdf.js in an isolated frame (its own process) with a worker.
// This host owns the toolbar (page, zoom, find), answers byte-range requests
// when there is no native file URL, and persists the reading position.
export function PdfView(props: {asset?: Asset; readRange?: FileRangeReader; fileUrl?: FileUrlResolver; initial: string; zoom: number; readonly?: boolean;
  onPosition?: (content: string) => Promise<void> | void; report?: (error: unknown) => void}) {
  const [error, setError] = createSignal('');
  const [pages, setPages] = createSignal(0);
  const [page, setPage] = createSignal(1);
  const [scale, setScale] = createSignal(1);
  const [finding, setFinding] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [result, setResult] = createSignal<PdfFindResult>({current: 0, total: 0, done: true});
  let findInput: HTMLInputElement | undefined, pageInput: HTMLInputElement | undefined, findTimer: ReturnType<typeof setTimeout> | undefined;
  let frame!: HTMLIFrameElement, port: MessagePort | undefined, disposed = false, connected = false, stopped = false;
  // This reader's own file URL; it stops working once the reader is gone.
  let file: FileUrl | undefined;
  // The saved position is read once. Saving must not feed back into restoration.
  const initial = untrack(() => {try {return parsePdfPosition(props.initial);} catch {return {page: 1, offset: 0};}});
  let latest = pdfPositionContent(initial), saved = latest, timer: ReturnType<typeof setTimeout> | undefined;
  function save() {
    clearTimeout(timer); timer = undefined;
    if (props.readonly || latest === saved) return;
    const content = saved = latest;
    void Promise.resolve(props.onPosition?.(content)).catch(cause => {saved = ''; props.report?.(cause);});
  }
  const post = (message: PdfHostMessage, transfer: Transferable[] = []) => {if (!disposed) port?.postMessage(message, transfer);};
  const background = () => getComputedStyle(frame).getPropertyValue('--wb-bg').trim() || '#f3f4f8';

  async function answer(asset: Asset & {byteSize: number}, begin: number, end: number) {
    const read = props.readRange;
    if (!read) throw new Error('PDF file is unavailable');
    // Pieces stay aligned to pdf.js chunks (MAX_RANGE_BYTES is a multiple of 64 KiB).
    for (let offset = begin; offset < end && !disposed; offset += MAX_RANGE_BYTES) {
      const bytes = await limited(() => read(asset.id, offset, Math.min(MAX_RANGE_BYTES, end - offset)));
      const data = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer as ArrayBuffer : bytes.slice().buffer;
      post({type: 'range', begin: offset, data}, [data]);
    }
  }
  // Chosen once: the native channel needs the dedicated `hydra-pdf` host.
  const native = !!untrack(() => props.fileUrl);
  async function connect() {
    const asset = untrack(() => props.asset);
    if (connected || !asset) return;
    if (!('byteSize' in asset)) {setError('PDF file is unavailable'); return;}
    connected = true;
    // Without a file URL the frame falls back to asking this host for ranges.
    const issued = await untrack(() => props.fileUrl)?.(asset.id).catch(cause => {props.report?.(cause); return undefined;});
    if (disposed || stopped) {issued?.release(); return;}
    file = issued;
    const channel = new MessageChannel(); port = channel.port1;
    port.onmessage = ({data}: MessageEvent<PdfFrameMessage>) => {
      if (disposed || !data || typeof data !== 'object') return;
      // The frame renders untrusted documents: validate everything it sends.
      if (data.type === 'range') {
        const {begin, end} = data;
        if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end <= begin || end > asset.byteSize) return;
        void answer(asset, begin, end).catch(cause => {if (!disposed) post({type: 'range-error', message: cause instanceof Error ? cause.message : String(cause)});});
      } else if (data.type === 'ready' && Number.isSafeInteger(data.pages) && data.pages > 0) {
        setPages(data.pages); setPage(Math.min(data.pages, Math.max(1, data.page)));
      } else if (data.type === 'page' && Number.isSafeInteger(data.value) && data.value > 0) {
        setPage(Math.min(pages() || data.value, data.value));
      } else if (data.type === 'position' && pdfPositionSchema.safeParse(data.value).success) {
        latest = pdfPositionContent(data.value);
        clearTimeout(timer); timer = setTimeout(save, 400);
      } else if (data.type === 'scale' && Number.isFinite(data.value)) {
        setScale(clampPdfZoom(data.value));
      } else if (data.type === 'find-result' && data.value && [data.value.current, data.value.total].every(Number.isSafeInteger)) {
        setResult({current: data.value.current, total: data.value.total, done: !!data.value.done});
      } else if (data.type === 'shortcut') {
        if (data.action === 'find') openFind();
        else if (data.action === 'next' || data.action === 'previous') {if (!finding()) openFind(); else post({type: 'find-step', direction: data.action === 'next' ? 1 : -1});}
        else if (data.action === 'escape' && finding()) closeFind();
      } else if (data.type === 'error') {
        setError(data.name === 'PasswordException' ? 'Password-protected PDFs are not supported yet.'
          : data.name === 'InvalidPDFException' ? 'This file is not a readable PDF.' : String(data.message || 'The PDF could not be opened.'));
      }
    };
    frame.contentWindow?.postMessage({type: 'hydra-pdf-connect', runtime, worker, length: asset.byteSize, name: asset.name, position: initial,
      zoom: untrack(() => props.zoom), background: background(), url: file?.url}, '*', [channel.port2]);
  }
  createEffect(on(() => props.zoom, value => post({type: 'zoom', value}), {defer: true}));
  const zoomBy = (factor: number) => post({type: 'scale', value: clampPdfZoom(scale() * factor)});
  function goTo(value: string) {
    const target = Math.round(Number(value));
    if (Number.isFinite(target) && pages()) post({type: 'go', page: Math.min(pages(), Math.max(1, target))});
    if (pageInput) pageInput.value = String(page());
    frame.focus();
  }
  function openFind() {
    setFinding(true);
    queueMicrotask(() => {findInput?.focus(); findInput?.select();});
    if (query()) post({type: 'find', query: query()});
  }
  function closeFind() {
    setFinding(false); clearTimeout(findTimer);
    post({type: 'find', query: ''});
    frame.focus();
  }
  // Searching starts shortly after typing pauses; Enter steps through results.
  function search(value: string) {
    setQuery(value); clearTimeout(findTimer);
    findTimer = setTimeout(() => {findTimer = undefined; post({type: 'find', query: value});}, 150);
  }
  function findKey(event: KeyboardEvent) {
    const command = event.metaKey || event.ctrlKey;
    if (event.key === 'Enter' || (command && event.key.toLowerCase() === 'g')) {
      event.preventDefault();
      if (findTimer && query()) {clearTimeout(findTimer); findTimer = undefined; post({type: 'find', query: query()}); return;}
      post({type: 'find-step', direction: event.shiftKey ? -1 : 1});
    } else if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); closeFind();}
  }
  // Cmd+F while the toolbar has focus; the frame forwards its own shortcuts.
  function hostKey(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && pages()) {event.preventDefault(); event.stopPropagation(); openFind();}
  }
  const count = () => {
    const {current, total, done} = result();
    if (!query().trim()) return '';
    if (!total) return done ? 'No results' : 'Searching…';
    return `${current || '–'} of ${total}${done ? '' : '+'}`;
  };
  const theme = new MutationObserver(() => post({type: 'background', value: background()}));
  theme.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme', 'style']});
  onCleanup(() => {
    clearTimeout(findTimer);
    if (timer) save();
    disposed = true; theme.disconnect(); port?.close(); file?.release();
  });
  return <div class="wb-pdf" onKeyDown={hostKey}>
    <div class="wb-pdf-bar"><span title={props.asset?.name}>{props.asset?.name || 'PDF'}</span></div>
    <div class="wb-pdf-tools" role="toolbar" aria-label="PDF tools" classList={{'wb-pdf-tools-disabled': !pages()}}>
      <label class="wb-pdf-pages">
        <input ref={pageInput} class="wb-pdf-page" aria-label="Page" inputmode="numeric" value={page()} disabled={!pages()}
          onFocus={event => event.currentTarget.select()} onChange={event => goTo(event.currentTarget.value)}
          onKeyDown={event => {if (event.key === 'Enter') {event.preventDefault(); goTo(event.currentTarget.value);} else if (event.key === 'Escape') {event.currentTarget.value = String(page()); frame.focus();}}}/>
        <span class="wb-pdf-total">/ {pages() || '–'}</span>
      </label>
      <span class="wb-pdf-separator"/>
      <button aria-label="Zoom out" title="Zoom out (⌘−)" disabled={!pages() || scale() <= MIN_PDF_ZOOM} onClick={() => zoomBy(1 / 1.25)}>−</button>
      <button class="wb-pdf-zoom" aria-label="Fit width" title="Fit width (⌘0)" disabled={!pages()} onClick={() => post({type: 'scale', value: 1})}>{Math.round(scale() * 100)}%</button>
      <button aria-label="Zoom in" title="Zoom in (⌘+)" disabled={!pages() || scale() >= MAX_PDF_ZOOM} onClick={() => zoomBy(1.25)}>+</button>
      <span class="wb-pdf-spacer"/>
      <button aria-label="Find in PDF" title="Find (⌘F)" aria-pressed={finding()} disabled={!pages()} onClick={() => finding() ? closeFind() : openFind()}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>
      </button>
    </div>
    <Show when={finding()}>
      <div class="wb-pdf-find" role="search">
        <input ref={findInput} type="search" aria-label="Find in PDF" placeholder="Find in PDF" value={query()} onInput={event => search(event.currentTarget.value)} onKeyDown={findKey}/>
        <span class="wb-pdf-count" aria-live="polite">{count()}</span>
        <button aria-label="Previous result" title="Previous (⇧⌘G)" disabled={!result().total} onClick={() => post({type: 'find-step', direction: -1})}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>
        </button>
        <button aria-label="Next result" title="Next (⌘G)" disabled={!result().total} onClick={() => post({type: 'find-step', direction: 1})}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <button aria-label="Close find" title="Close (Esc)" onClick={closeFind}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>
    </Show>
    <Show when={error()}><div class="wb-pdf-message" role="alert">{error()}</div></Show>
    <Show when={!error() && !pages()}><div class="wb-pdf-message" role="status">Opening PDF…</div></Show>
    <iframe ref={frame} class="wb-pdf-frame" classList={{'wb-pdf-frame-hidden': !!error()}} title={`PDF: ${props.asset?.name || 'document'}`}
      sandbox="allow-scripts" referrerpolicy="no-referrer" src={pdfFrameSource(native)} onLoad={() => {
        // A reload means the frame navigated; it must not be reconnected.
        if (connected) {stopped = true; port?.close(); file?.release(); setError('The PDF reader stopped. Reopen the board to try again.'); return;}
        void connect();
      }}/>
  </div>;
}
