// Runs inside the PDF card's opaque-origin frame (chrome-untrusted://hydra-pdf,
// or hydra-app without Hydra's native file channel), in its own renderer
// process. pdf.js parses in a dedicated worker; page bytes arrive on demand, so
// neither parsing nor rendering blocks the shell, and only the byte ranges
// pdf.js asks for are transferred. The toolbar lives in the host card; this
// frame zooms, navigates and searches on its behalf.
import {getDocument, GlobalWorkerOptions, PDFDataRangeTransport, TextLayer, type PDFDocumentProxy, type RenderTask} from 'pdfjs-dist';
import {clampPdfZoom, type PdfPosition} from './pdf-position';
import type {PdfConnect, PdfFrameMessage, PdfHostMessage} from './pdf-protocol';

const RANGE_CHUNK = 65536, FETCH_PIECE = 1024 * 1024, FETCH_CONCURRENCY = 6;
const MAX_CANVAS_PIXELS = 16_777_216, MAX_PAGE_WIDTH = 960, GUTTER = 20;
const css = `
html, body { margin: 0; height: 100%; overflow: hidden; }
body { font: 13px/1.5 system-ui; }
#pages { position: absolute; inset: 0; overflow: auto; overscroll-behavior: contain; padding: 0 10px 10px; display: flex; flex-direction: column; align-items: safe center; gap: 10px; box-sizing: border-box; outline: none; }
.page { flex: none; width: var(--page-width, calc(100% - ${GUTTER}px)); position: relative; background: white; box-shadow: 0 1px 3px #17203a24; overflow: hidden;
  --user-unit: 1; --total-scale-factor: calc(var(--scale-factor) * var(--user-unit)); }
.page > canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
/* pdf.js text layer: transparent, selectable text aligned over each canvas. */
.textLayer { position: absolute; text-align: initial; inset: 0; overflow: clip; opacity: 1; line-height: 1; letter-spacing: normal; word-spacing: normal; text-size-adjust: none; forced-color-adjust: none; transform-origin: 0 0; caret-color: CanvasText; z-index: 0;
  --min-font-size: 1; --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size)); --min-font-size-inv: calc(1 / var(--min-font-size)); }
.textLayer :is(span, br) { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; user-select: text; }
.textLayer > :not(.markedContent), .textLayer .markedContent span:not(.markedContent) { z-index: 1; --font-height: 0; font-size: calc(var(--text-scale-factor) * var(--font-height)); --scale-x: 1; --rotate: 0deg; transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv)); }
.textLayer .markedContent { display: contents; }
.textLayer ::selection { background: color-mix(in srgb, AccentColor, transparent 50%); color: transparent; }
.textLayer .endOfContent { display: block; position: absolute; inset: 100% 0 0; z-index: 0; cursor: default; user-select: none; }
/* Find matches sit inside text spans, so they inherit their position and size. */
.textLayer span.highlight { position: static; transform: none; font-size: inherit; margin: -1px; padding: 1px; border-radius: 3px; background: rgb(255 196 0 / .4); }
.textLayer span.highlight.selected { background: rgb(255 115 0 / .6); }
`;

type Slot = {element: HTMLDivElement; ratio: number; visible: boolean; rendered?: string; task?: RenderTask; text?: TextLayer; lit?: boolean};
type PageText = {text: string; starts: number[]; lengths: number[]};
type Match = {page: number; start: number; end: number};

function start(port: MessagePort, connect: PdfConnect) {
  const send = (message: PdfFrameMessage) => port.postMessage(message);
  const style = document.createElement('style'); style.textContent = css; document.head.append(style);
  document.body.style.background = connect.background;
  const scroller = document.createElement('div');
  scroller.id = 'pages'; scroller.tabIndex = 0; scroller.setAttribute('aria-label', `PDF: ${connect.name}`);
  document.body.append(scroller);

  let zoom = connect.zoom, scale = clampPdfZoom(connect.position.zoom ?? 1);
  let position: PdfPosition = {page: connect.position.page, offset: connect.position.offset};
  let width = 0, restoring = true, slots: Slot[] = [], scaling = false;
  let pdf: PDFDocumentProxy | undefined, reported = '', received = 0;

  // Byte ranges come straight from the browser's file URL when there is one;
  // otherwise the host answers them from the board's file store.
  let active = 0;
  const waiting: (() => void)[] = [];
  async function fetchPiece(url: string, offset: number, length: number) {
    if (active >= FETCH_CONCURRENCY) await new Promise<void>(resolve => waiting.push(resolve));
    active++;
    try {
      const response = await fetch(`${url}?offset=${offset}&length=${length}`);
      if (!response.ok) throw new Error('The PDF file could not be read.');
      return new Uint8Array(await response.arrayBuffer());
    } finally {active--; waiting.shift()?.();}
  }
  class HostRange extends PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      const url = connect.url;
      if (!url) {send({type: 'range', begin, end}); return;}
      for (let offset = begin; offset < end; offset += FETCH_PIECE)
        void fetchPiece(url, offset, Math.min(FETCH_PIECE, end - offset))
          .then(bytes => {received += bytes.byteLength; transport.onDataRange(offset, bytes);}, fail);
    }
  }
  const transport = new HostRange(connect.length, null);
  let zoomTimer: ReturnType<typeof setTimeout> | undefined, scaleTimer: ReturnType<typeof setTimeout> | undefined;
  port.onmessage = ({data}: MessageEvent<PdfHostMessage>) => {
    if (data.type === 'range') {received += data.data.byteLength; transport.onDataRange(data.begin, new Uint8Array(data.data));}
    else if (data.type === 'range-error') fail(new Error(data.message));
    else if (data.type === 'zoom') {zoom = data.value; clearTimeout(zoomTimer); zoomTimer = setTimeout(renderVisible, 250);}
    else if (data.type === 'scale') zoomTo(data.value);
    else if (data.type === 'go') {if (slots.length) scrollTo({page: Math.min(slots.length, Math.max(1, Math.round(data.page))), offset: 0});}
    else if (data.type === 'find') void find(data.query);
    else if (data.type === 'find-step') step(data.direction);
    else if (data.type === 'background') document.body.style.background = data.value;
  };

  function fail(cause: unknown) {
    const name = cause instanceof Error ? cause.name : '';
    send({type: 'error', name, message: cause instanceof Error ? cause.message : String(cause)});
  }
  function pageAt(top: number) {
    let low = 0, high = slots.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1, element = slots[middle].element;
      if (element.offsetTop + element.offsetHeight <= top) low = middle + 1; else high = middle;
    }
    return low;
  }
  function measure(): PdfPosition {
    const top = scroller.scrollTop, index = pageAt(top), element = slots[index]?.element;
    if (!element) return {page: 1, offset: 0};
    return {page: index + 1, offset: Math.min(1, Math.max(0, (top - element.offsetTop) / Math.max(1, element.offsetHeight)))};
  }
  function scrollTo(target: PdfPosition) {
    const element = slots[Math.min(target.page, slots.length) - 1]?.element;
    if (element) scroller.scrollTop = element.offsetTop + target.offset * element.offsetHeight;
  }
  // Page width follows the reader width (capped for readability) times `scale`.
  function applyWidth() {
    const base = Math.max(120, Math.min(scroller.clientWidth - GUTTER, MAX_PAGE_WIDTH));
    scroller.style.setProperty('--page-width', `${Math.round(base * scale)}px`);
  }
  // Page heights change after rendering, resizing and fullscreen. `position`
  // is only measured from user scrolls at a stable width, so it stays the anchor.
  function relayout() {width = scroller.clientWidth; applyWidth(); scrollTo(position); renderVisible();}
  function renderVisible() {slots.forEach((slot, index) => {if (slot.visible) void render(slot, index);});}
  function report() {
    const value = JSON.stringify(position) + scale;
    if (value !== reported) {reported = value; send({type: 'position', value: {...position, ...(scale === 1 ? {} : {zoom: scale})}});}
  }
  // Zooms around a point in the reader (default: its centre) so that point stays put.
  function zoomTo(next: number, x = scroller.clientWidth / 2, y = scroller.clientHeight / 2) {
    next = clampPdfZoom(next);
    if (!slots.length || Math.abs(next - scale) < .001) return;
    const top = scroller.scrollTop + y, index = pageAt(top), element = slots[index].element;
    const fractionY = (top - element.offsetTop) / Math.max(1, element.offsetHeight);
    const fractionX = (scroller.scrollLeft + x - element.offsetLeft) / Math.max(1, element.offsetWidth);
    scale = next; applyWidth();
    scroller.scrollTop = element.offsetTop + fractionY * element.offsetHeight - y;
    scroller.scrollLeft = element.offsetLeft + fractionX * element.offsetWidth - x;
    position = measure();
    // Stretch existing bitmaps while zooming; re-render once it settles.
    scaling = true; clearTimeout(scaleTimer);
    scaleTimer = setTimeout(() => {scaling = false; renderVisible();}, 200);
    send({type: 'scale', value: scale}); report();
  }
  function release(slot: Slot) {
    slot.task?.cancel(); slot.text?.cancel();
    slot.task = slot.text = slot.rendered = undefined; slot.lit = false;
    slot.element.replaceChildren();
  }
  async function render(slot: Slot, index: number) {
    const element = slot.element;
    if (!pdf || !slot.visible || (scaling && slot.rendered)) return;
    const width = element.clientWidth, resolution = Math.min(4, devicePixelRatio * Math.max(1, zoom)), key = `${width}:${resolution}`;
    if (!width || slot.rendered === key) return;
    slot.rendered = key;
    slot.task?.cancel(); slot.text?.cancel();
    try {
      const current = await pdf.getPage(index + 1);
      if (slot.rendered !== key || !slot.visible) return;
      const base = current.getViewport({scale: 1}), ratio = base.height / base.width;
      if (Math.abs(ratio - slot.ratio) > .001) {slot.ratio = ratio; element.style.aspectRatio = `1 / ${ratio}`; scrollTo(position);}
      const viewport = current.getViewport({scale: width / base.width});
      const output = Math.min(resolution, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width * output); canvas.height = Math.floor(viewport.height * output);
      const task = current.render({canvas, viewport, transform: output === 1 ? undefined : [output, 0, 0, output, 0, 0]});
      slot.task = task;
      await task.promise;
      if (slot.task !== task) return;
      slot.task = undefined;
      const container = document.createElement('div');
      container.className = 'textLayer';
      element.style.setProperty('--scale-factor', String(viewport.scale));
      element.replaceChildren(canvas, container);
      const text = slot.text = new TextLayer({textContentSource: current.streamTextContent(), container, viewport});
      slot.lit = false;
      await text.render();
      if (slot.text === text) highlight(index);
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'RenderingCancelledException') return;
      if (slot.rendered === key) slot.rendered = undefined;
      if (!(cause instanceof Error && cause.name === 'AbortException')) console.warn('[pdf] page failed to render', cause);
    }
  }

  // Find: page text is extracted once per page in item order (matching the text
  // layer's spans), searched with a case-insensitive, whitespace-tolerant
  // pattern, and highlighted inside the rendered spans.
  const texts = new Map<number, Promise<PageText>>();
  let matches: Match[] = [], selected: Match | undefined, search = 0, query = '', reveal = false, done = true;
  function pageText(index: number) {
    if (!texts.has(index)) texts.set(index, pdf!.getPage(index + 1).then(page => page.getTextContent()).then(content => {
      let text = '';
      const starts: number[] = [], lengths: number[] = [];
      for (const item of content.items) {
        if (!('str' in item)) continue;
        starts.push(text.length); lengths.push(item.str.length);
        text += item.str + (item.hasEOL ? ' ' : '');
      }
      return {text, starts, lengths};
    }));
    return texts.get(index)!;
  }
  let resultFrame = 0;
  function sendResult() {
    if (resultFrame) return;
    resultFrame = requestAnimationFrame(() => {
      resultFrame = 0;
      send({type: 'find-result', value: {current: selected ? matches.indexOf(selected) + 1 : 0, total: matches.length, done}});
    });
  }
  function insert(match: Match) {
    let low = 0, high = matches.length;
    while (low < high) {
      const middle = (low + high) >> 1, other = matches[middle];
      if (other.page < match.page || (other.page === match.page && other.start < match.start)) low = middle + 1; else high = middle;
    }
    matches.splice(low, 0, match);
  }
  async function find(next: string) {
    const token = ++search, previous = new Set(matches.map(match => match.page));
    query = next.trim(); matches = []; selected = undefined; done = !query;
    previous.forEach(highlight);
    if (!query || !pdf) {sendResult(); return;}
    const words = query.split(/\s+/).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const pattern = new RegExp(words.join('\\s+'), 'giu');
    // Search from the current page onward (then wrap) so the first result is nearby.
    const first = position.page - 1;
    for (let offset = 0; offset < slots.length; offset++) {
      const index = (first + offset) % slots.length, {text} = await pageText(index);
      if (token !== search) return;
      let found = false;
      for (const result of text.matchAll(pattern)) {
        const match = {page: index, start: result.index!, end: result.index! + result[0].length};
        insert(match); found = true;
        if (!selected) {selected = match; reveal = true;}
      }
      if (found) {highlight(index); if (selected?.page === index && reveal) show();}
      sendResult();
    }
    done = true; sendResult();
  }
  function step(direction: 1 | -1) {
    if (!matches.length) {sendResult(); return;}
    const previous = selected, index = previous ? matches.indexOf(previous) : -1;
    selected = matches[index < 0 ? 0 : (index + direction + matches.length) % matches.length];
    if (previous && previous.page !== selected.page) highlight(previous.page);
    reveal = true; show(); sendResult();
  }
  // Brings the selected match into view: scroll to its page so it renders, then
  // highlighting the rendered page centres the match.
  function show() {
    if (!selected) return;
    const slot = slots[selected.page];
    if (slot.text && slot.lit) highlight(selected.page);
    else scrollTo({page: selected.page + 1, offset: 0});
  }
  function highlight(index: number) {
    const slot = slots[index], layer = slot?.text;
    if (!slot || !layer) return;
    const divs = layer.textDivs, strings = layer.textContentItemsStr;
    // Restore previous highlights on this page.
    divs.forEach((div, item) => {if (div.firstElementChild) div.textContent = strings[item];});
    slot.lit = true;
    const own = matches.filter(match => match.page === index);
    if (!own.length) return;
    void pageText(index).then(({starts, lengths}) => {
      if (slot.text !== layer) return;
      const ranges = new Map<number, [number, number, boolean][]>();
      for (const match of own)
        for (let item = 0; item < starts.length; item++) {
          const from = Math.max(match.start, starts[item]), to = Math.min(match.end, starts[item] + lengths[item]);
          if (from < to) {
            if (!ranges.has(item)) ranges.set(item, []);
            ranges.get(item)!.push([from - starts[item], to - starts[item], match === selected]);
          }
        }
      let target: HTMLElement | undefined;
      for (const [item, parts] of ranges) {
        const div = divs[item], value = strings[item];
        if (!div || value === undefined) continue;
        const nodes: Node[] = [];
        let cursor = 0;
        for (const [from, to, current] of parts.sort((a, b) => a[0] - b[0])) {
          if (from > cursor) nodes.push(document.createTextNode(value.slice(cursor, from)));
          const mark = document.createElement('span');
          mark.className = current ? 'highlight selected' : 'highlight';
          mark.textContent = value.slice(Math.max(from, cursor), to);
          nodes.push(mark); cursor = Math.max(cursor, to);
          if (current) target ??= mark;
        }
        if (cursor < value.length) nodes.push(document.createTextNode(value.slice(cursor)));
        div.replaceChildren(...nodes);
      }
      if (target && reveal) {
        reveal = false;
        const box = target.getBoundingClientRect(), view = scroller.getBoundingClientRect();
        if (box.top < view.top + 20 || box.bottom > view.bottom - 20) scroller.scrollTop += box.top - view.top - scroller.clientHeight / 3;
        if (box.left < view.left || box.right > view.right) scroller.scrollLeft += box.left - view.left - scroller.clientWidth / 3;
      }
    });
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const index = Number((entry.target as HTMLElement).dataset.page) - 1, slot = slots[index];
      if (!slot) continue;
      slot.visible = entry.isIntersecting;
      if (slot.visible) void render(slot, index); else release(slot);
    }
  }, {root: scroller, rootMargin: '150% 0px'});
  // Hidden tabs report zero width; keep the anchor until the reader is visible again.
  new ResizeObserver(() => {if (scroller.clientWidth && scroller.clientWidth !== width) relayout();}).observe(scroller);
  let frame = 0;
  scroller.addEventListener('scroll', () => {
    if (restoring || !slots.length || !scroller.clientWidth) return;
    // Scroll events from a layout change can precede the resize callback.
    if (scroller.clientWidth !== width) {relayout(); return;}
    position = measure();
    // The toolbar shows the page in the middle of the view; the saved position stays top-anchored.
    if (!frame) frame = requestAnimationFrame(() => {frame = 0; send({type: 'page', value: pageAt(scroller.scrollTop + scroller.clientHeight / 2) + 1}); report();});
  }, {passive: true});
  // Trackpad pinches arrive as ctrl+wheel; zoom the document, not the browser.
  scroller.addEventListener('wheel', event => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    const box = scroller.getBoundingClientRect();
    zoomTo(scale * Math.exp(-event.deltaY * .01), event.clientX - box.left, event.clientY - box.top);
  }, {passive: false});
  addEventListener('keydown', event => {
    const command = event.metaKey || event.ctrlKey, key = event.key.toLowerCase();
    let action: 'find' | 'next' | 'previous' | 'escape' | undefined;
    if (command && key === 'f') action = 'find';
    else if (command && key === 'g') action = event.shiftKey ? 'previous' : 'next';
    else if (event.key === 'Escape') action = 'escape';
    else if (command && (key === '=' || key === '+')) zoomTo(scale * 1.25);
    else if (command && key === '-') zoomTo(scale / 1.25);
    else if (command && key === '0') zoomTo(1);
    else return;
    event.preventDefault();
    if (action) send({type: 'shortcut', action});
  });

  // Test and automation hook; the frame has no access to anything privileged.
  Object.defineProperty(window, 'hydraPdf', {value: {
    scrollTo(page: number, offset: number) {scroller.scrollTop = slots[page - 1].element.offsetTop + offset * slots[page - 1].element.offsetHeight; scroller.dispatchEvent(new Event('scroll'));},
    state: () => ({position, pages: slots.length, scrollTop: scroller.scrollTop, scrollLeft: scroller.scrollLeft, received, native: !!connect.url, scale,
      find: {query, total: matches.length, current: selected ? matches.indexOf(selected) + 1 : 0, page: selected ? selected.page + 1 : 0, done}}),
  }});

  void (async () => {
    // A worker from a blob keeps parsing off this frame's main thread too.
    const worker = new Worker(URL.createObjectURL(new Blob([connect.worker], {type: 'text/javascript'})));
    GlobalWorkerOptions.workerPort = worker;
    pdf = await getDocument({range: transport, rangeChunkSize: RANGE_CHUNK, disableAutoFetch: true, disableStream: true,
      enableXfa: false, stopAtErrors: false}).promise;
    const first = (await pdf.getPage(1)).getViewport({scale: 1});
    position = {page: Math.min(position.page, pdf.numPages), offset: position.page > pdf.numPages ? 0 : position.offset};
    slots = Array.from({length: pdf.numPages}, (_, index) => {
      const element = document.createElement('div');
      element.className = 'page'; element.dataset.page = String(index + 1); element.style.aspectRatio = `1 / ${first.height / first.width}`;
      return {element, ratio: first.height / first.width, visible: false};
    });
    applyWidth();
    scroller.append(...slots.map(slot => slot.element));
    for (const slot of slots) observer.observe(slot.element);
    send({type: 'ready', pages: pdf.numPages, page: position.page});
    send({type: 'scale', value: scale});
    width = scroller.clientWidth;
    scrollTo(position);
    requestAnimationFrame(() => {scrollTo(position); restoring = false;});
  })().catch(fail);
}

const pending = (window as {hydraPdfConnect?: {port: MessagePort; data: PdfConnect}}).hydraPdfConnect;
if (pending) start(pending.port, pending.data);
