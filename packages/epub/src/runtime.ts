// Serialized into Hydra's existing opaque-origin, network-disabled preview.
// All book XML/HTML is parsed here, never in the privileged shell.
function readerRuntime() {
  history.scrollRestoration = 'manual';
  type Location = {href: string; element: number; offset: number};
  let files: Record<string, Uint8Array>, spine: string[] = [], current = '', restoring = true;
  let previewJumps = false, generation = 0, page = 0, pages = 1, stride = 1;
  let viewport: HTMLElement, content: HTMLElement, footer: HTMLElement;
  let layoutWidth = 0, layoutHeight = 0, reflowPending = false;
  let blocks: HTMLElement[] = [], saved: Location;
  const send = (type: string, value: unknown) => parent.postMessage({type, value}, '*');
  // Highlights are painted with the CSS Custom Highlight API so the chapter DOM,
  // and therefore every character-based position, is never modified.
  // Highlight edges are character offsets into the whole chapter's text, so they
  // work for any markup (many books use <div> paragraphs, which are not blocks).
  type Mark = {id: string; href: string; start: number; end: number; text: string; color: string; note: string; location: Location};
  const colors = ['yellow', 'green', 'blue', 'pink', 'purple'];
  let marks: Mark[] = [], highlighting = false, activeId = '', lastColor = 'yellow', pendingHighlight = '';
  // Dragging a highlight hands it to the host as a whiteboard card. Native
  // drag-and-drop cannot leave this sandboxed frame, so pointer phases are relayed.
  let dragging = false, cardDrag: {id: string; pointer: number; x: number; y: number; started: boolean} | undefined, dragEnded = false;
  let popover: HTMLElement | undefined, noteTimer: ReturnType<typeof setTimeout> | undefined;
  const ranges = new Map<string, Range>();
  const text = (path: string) => {if (!files[path]) throw new Error('Missing EPUB resource: ' + path); return new TextDecoder().decode(files[path]);};
  const xml = (path: string) => {
    const source = text(path);
    if (/<!DOCTYPE[^>]*\[|<!ENTITY/i.test(source)) throw new Error('EPUB XML entities are unsupported.');
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('Invalid EPUB document: ' + path);
    return doc;
  };
  const elements = (root: Document | Element, name: string) => Array.from(root.getElementsByTagNameNS('*', name));
  const path = (value: string, from: string) => {
    const url = new URL(value, 'https://epub.invalid/' + from);
    if (url.origin !== 'https://epub.invalid' || url.search) throw new Error('External EPUB resource unavailable.');
    return decodeURIComponent(url.pathname.slice(1)) + url.hash;
  };
  const image = (href: string) => {
    const extension = href.split('.').pop()?.toLowerCase(), mime: Record<string, string> = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml'};
    if (!extension || !mime[extension] || !files[href]) return '';
    let binary = ''; for (const byte of files[href]) binary += String.fromCharCode(byte);
    return `data:${mime[extension]};base64,` + btoa(binary);
  };
  // Text-based positions survive reflow when a card or reader is resized.
  function characters(block: HTMLElement) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT), nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    const length = nodes.reduce((total, node) => total + node.length, 0);
    const rect = (index: number) => {
      for (const node of nodes) {
        if (index < node.length) {const range = document.createRange(); range.setStart(node, index); range.setEnd(node, index + 1); return range.getBoundingClientRect();}
        index -= node.length;
      }
      return block.getBoundingClientRect();
    };
    return {length, rect};
  }
  function resetScroll() {
    scrollTo(0, 0); document.body.scrollLeft = 0; document.body.scrollTop = 0;
    viewport.scrollLeft = 0; viewport.scrollTop = 0;
  }
  function blockOf(node: Node) {
    // Later blocks are nested deeper, so the last containing block is the innermost.
    for (let index = blocks.length - 1; index >= 0; index--) if (blocks[index].contains(node)) return index;
    return -1;
  }
  function textOffset(container: Node, node: Node, offset: number) {
    const prefix = document.createRange(); prefix.setStart(container, 0); prefix.setEnd(node, offset);
    return prefix.toString().length;
  }
  function textNodes() {
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT), nodes: {node: Text; start: number}[] = [];
    let total = 0;
    while (walker.nextNode()) {const node = walker.currentNode as Text; nodes.push({node, start: total}); total += node.length;}
    return nodes;
  }
  function domPoint(nodes: {node: Text; start: number}[], offset: number): [Node, number] | undefined {
    if (!nodes.length) return;
    let low = 0, high = nodes.length - 1;
    while (low < high) {const mid = Math.ceil((low + high) / 2); if (nodes[mid].start <= offset) low = mid; else high = mid - 1;}
    const {node, start} = nodes[low];
    return [node, Math.min(node.length, Math.max(0, offset - start))];
  }
  // A reading Location for the highlight's start: the containing block, else the
  // nearest preceding block. Jumps to a highlight also pass its id for precision.
  function locationAt(node: Node, offset: number): Location {
    const index = blockOf(node);
    if (index >= 0) {const length = characters(blocks[index]).length; return {href: current, element: index, offset: length ? Math.min(1, textOffset(blocks[index], node, offset) / length) : 0};}
    let before = -1;
    blocks.forEach((block, i) => {if (block.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) before = i;});
    return {href: current, element: Math.max(0, before), offset: before >= 0 ? 1 : 0};
  }
  function paint() {
    ranges.clear();
    if (typeof CSS === 'undefined' || !CSS.highlights) return;
    CSS.highlights.clear();
    if (!content) return;
    const groups: Record<string, Range[]> = {}, nodes = textNodes();
    for (const mark of marks) {
      if (mark.href !== current) continue;
      const from = domPoint(nodes, mark.start), to = domPoint(nodes, mark.end);
      if (!from || !to) continue;
      const range = document.createRange();
      try {range.setStart(...from); range.setEnd(...to);} catch {continue;}
      if (range.collapsed) continue;
      ranges.set(mark.id, range); (groups[mark.color] ||= []).push(range);
    }
    for (const [color, values] of Object.entries(groups)) CSS.highlights.set('hl-' + color, new Highlight(...values));
    const active = ranges.get(activeId);
    if (active) CSS.highlights.set('hl-active', new Highlight(active));
  }
  function markAt(x: number, y: number) {
    let hit = '';
    for (const [id, range] of ranges) if (Array.from(range.getClientRects()).some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) hit = id;
    return hit;
  }
  const commit = (mark: Mark) => send('epub-highlight-save', mark);
  function flushNote() {
    if (noteTimer === undefined) return;
    clearTimeout(noteTimer); noteTimer = undefined;
    const mark = marks.find(item => item.id === activeId); if (mark) commit(mark);
  }
  function closePopover() {
    flushNote();
    popover?.remove(); popover = undefined;
    if (activeId) {activeId = ''; paint();}
  }
  function openPopover(id: string) {
    closePopover();
    const mark = marks.find(item => item.id === id);
    if (!mark || !ranges.has(id)) return;
    activeId = id; paint();
    const range = ranges.get(id)!;
    const box = document.createElement('div'); box.className = 'hl-popover'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Highlight');
    const row = document.createElement('div'); row.className = 'hl-row';
    const swatches: HTMLButtonElement[] = [];
    for (const color of colors) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'hl-swatch'; button.dataset.color = color;
      button.setAttribute('aria-label', color[0].toUpperCase() + color.slice(1) + ' highlight');
      button.addEventListener('click', () => {
        mark.color = color; lastColor = color; commit(mark); paint();
        for (const swatch of swatches) swatch.setAttribute('aria-pressed', String(swatch.dataset.color === color));
      });
      button.setAttribute('aria-pressed', String(mark.color === color)); swatches.push(button);
    }
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'hl-remove'; remove.setAttribute('aria-label', 'Remove highlight'); remove.textContent = '×';
    remove.addEventListener('click', () => {
      clearTimeout(noteTimer); noteTimer = undefined;
      marks = marks.filter(item => item.id !== id); send('epub-highlight-delete', id); closePopover(); paint();
    });
    if (dragging) {
      const handle = document.createElement('button'); handle.type = 'button'; handle.className = 'hl-drag';
      handle.setAttribute('aria-label', 'Drag onto a whiteboard'); handle.title = 'Drag onto a whiteboard'; handle.textContent = '⠿';
      row.append(...swatches, handle, remove);
    } else row.append(...swatches, remove);
    const note = document.createElement('textarea'); note.className = 'hl-note'; note.placeholder = 'Add a note…'; note.maxLength = 4000; note.rows = 1; note.value = mark.note;
    note.setAttribute('aria-label', 'Highlight note');
    const grow = () => {note.style.height = 'auto'; note.style.height = Math.min(160, note.scrollHeight + 2) + 'px'; place();};
    note.addEventListener('input', () => {mark.note = note.value; clearTimeout(noteTimer); noteTimer = setTimeout(() => {noteTimer = undefined; commit(mark);}, 400); grow();});
    note.addEventListener('blur', flushNote);
    box.append(row, note); document.body.append(box); popover = box;
    // Prefer just below the highlight's last line; flip above near the page bottom.
    function place() {
      const rects = Array.from(range.getClientRects()), first = rects[0] || range.getBoundingClientRect(), last = rects[rects.length - 1] || first;
      const width = box.offsetWidth, height = box.offsetHeight;
      let top = last.bottom + 8;
      if (top + height > innerHeight - 8) top = Math.max(8, first.top - height - 8);
      box.style.left = Math.max(8, Math.min(innerWidth - width - 8, last.left + last.width / 2 - width / 2)) + 'px';
      box.style.top = top + 'px';
    }
    grow();
  }
  // Partial-word drags snap outward to whole words within their text nodes.
  function snapToWords(source: Range) {
    const range = source.cloneRange(), word = /[\p{L}\p{N}'’-]/u;
    // Only edges that fall inside a word move; a selection ending at a space stays put.
    const {startContainer: first, endContainer: last} = range;
    if (first instanceof Text && word.test(first.data[range.startOffset] || '')) {let at = range.startOffset; while (at > 0 && word.test(first.data[at - 1])) at--; range.setStart(first, at);}
    if (last instanceof Text && word.test(last.data[range.endOffset - 1] || '')) {let at = range.endOffset; while (at < last.length && word.test(last.data[at])) at++; range.setEnd(last, at);}
    // Edge whitespace is never part of a highlight.
    if (first instanceof Text) {let at = range.startOffset; while (at < first.length && /\s/.test(first.data[at]) && !(first === last && at >= range.endOffset)) at++; range.setStart(first, at);}
    if (last instanceof Text) {let at = range.endOffset; while (at > 0 && /\s/.test(last.data[at - 1]) && !(first === last && at <= range.startOffset)) at--; range.setEnd(last, at);}
    return range;
  }
  function create(selected: Range) {
    const range = snapToWords(selected);
    const text = range.toString().replace(/\s+/g, ' ').trim();
    if (!text) return;
    const start = textOffset(content, range.startContainer, range.startOffset), end = textOffset(content, range.endContainer, range.endOffset);
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const mark: Mark = {id, href: current, start, end, text: text.slice(0, 8000), color: lastColor, note: '', location: locationAt(range.startContainer, range.startOffset)};
    marks.push(mark); getSelection()?.removeAllRanges(); commit(mark); paint(); openPopover(id);
  }
  const position = (): Location => {
    resetScroll();
    const left = viewport.getBoundingClientRect().left;
    const index = Math.max(0, blocks.findIndex(block => Array.from(block.getClientRects()).some(rect => rect.right > left + 1 && rect.left < left + viewport.clientWidth - 1)));
    const text = characters(blocks[index]);
    let low = 0, high = text.length;
    while (low < high) {const mid = Math.floor((low + high) / 2); if (text.rect(mid).right <= left) low = mid + 1; else high = mid;}
    return {href: current, element: index, offset: text.length ? low / text.length : 0};
  };
  function showPage(value: number) {
    page = Math.max(0, Math.min(pages - 1, value));
    content.style.transform = `translateX(${-page * stride}px)`;
    resetScroll();
    document.body.dataset.page = String(page + 1);
    document.body.dataset.pages = String(pages);
    footer.textContent = `Page ${page + 1} of ${pages} · Chapter ${spine.indexOf(current) + 1} of ${spine.length}`;
  }
  function layout() {
    content.style.transform = '';
    layoutWidth = viewport.clientWidth; layoutHeight = viewport.clientHeight;
    stride = viewport.clientWidth + 64;
    pages = Math.max(1, Math.round((content.scrollWidth + 64) / stride));
  }
  const report = () => {if (!restoring) {saved = position(); send('epub-location', saved);}};
  function jump(location: Location) {
    if (restoring) return;
    if (previewJumps && current && !restoring) send('epub-explore', saved || position());
    render(location, true);
  }
  function restore(location: Location) {
    if (location.element >= blocks.length) {showPage(pages - 1); return;}
    const anchor = location.href.includes('#') ? document.getElementById(decodeURIComponent(location.href.split('#')[1])) : undefined;
    const target = anchor || blocks[location.element] || blocks[0];
    const text = characters(target);
    const rect = !anchor && text.length ? text.rect(Math.min(text.length - 1, Math.round(location.offset * text.length))) : target.getClientRects()[0];
    const left = viewport.getBoundingClientRect().left;
    showPage(rect ? Math.floor((rect.left - left + page * stride + 1) / stride) : 0);
  }

  function render(location: Location, announce: boolean) {
    const href = location.href.split('#')[0];
    if (!spine.includes(href)) throw new Error('That location is not in this book.');
    const renderId = ++generation;
    restoring = true; current = href;
    const doc = xml(href), body = elements(doc, 'body')[0];
    if (!body) throw new Error('EPUB chapter has no body.');
    const root = document.createElement('main'); root.tabIndex = -1;
    const allowed = new Set('p div section article h1 h2 h3 h4 h5 h6 span em strong b i u s small sup sub blockquote pre code ul ol li dl dt dd table thead tbody tr th td hr br a img figure figcaption aside'.split(' '));
    const dropped = new Set('script style link iframe object embed form input button textarea select audio video source base meta'.split(' '));
    function copy(node: Node, target: Node) {
      if (node.nodeType === 3) {target.appendChild(document.createTextNode(node.textContent || '')); return;}
      if (node.nodeType !== 1) return;
      const original = node as Element, tag = original.localName.toLowerCase();
      if (dropped.has(tag)) return;
      // SVG cover pages commonly wrap an image. Convert only the referenced image.
      if (tag === 'image') {
        const value = original.getAttribute('href') || original.getAttribute('xlink:href');
        if (value) {const img = document.createElement('img'); try {img.src = image(path(value, href));} catch {} target.appendChild(img);} return;
      }
      const child = allowed.has(tag) ? document.createElement(tag) : document.createElement('div');
      if (original.id) child.id = original.id;
      if (tag === 'img') {
        child.setAttribute('alt', original.getAttribute('alt') || '');
        try {const source = image(path(original.getAttribute('src') || '', href)); if (source) child.setAttribute('src', source);} catch {}
      }
      if (tag === 'a') {
        try {const destination = path(original.getAttribute('href') || '', href); if (spine.includes(destination.split('#')[0])) {
          child.setAttribute('href', '#'); child.addEventListener('click', event => {event.preventDefault(); jump({href: destination, element: 0, offset: 0});});
        }} catch {}
      }
      for (const nested of original.childNodes) copy(nested, child);
      target.appendChild(child);
    }
    for (const node of body.childNodes) copy(node, root);
    viewport = document.createElement('div'); viewport.className = 'pages';
    content = root; viewport.append(root);
    footer = document.createElement('footer'); footer.setAttribute('aria-live', 'polite');
    popover = undefined; activeId = ''; clearTimeout(noteTimer); noteTimer = undefined;
    document.body.replaceChildren(viewport, footer);
    resizeObserver.disconnect(); resizeObserver.observe(viewport);
    blocks = Array.from(root.querySelectorAll<HTMLElement>('p,h1,h2,h3,h4,h5,h6,li,pre,blockquote,figure,img'));
    if (!blocks.length) blocks = [root];
    paint();
    const images = Array.from(root.querySelectorAll('img'));
    Promise.all(images.map(img => img.decode().catch(() => {}))).then(() => requestAnimationFrame(() => {
      if (current !== href || root !== content) return;
      root.focus({preventScroll: true});
      layout(); page = 0; restore(location); saved = location;
      if (pendingHighlight) {
        const range = ranges.get(pendingHighlight), rect = range?.getClientRects()[0];
        pendingHighlight = '';
        if (rect) showPage(Math.floor((rect.left - viewport.getBoundingClientRect().left + page * stride + 1) / stride));
      }
      requestAnimationFrame(() => {if (renderId !== generation) return; restoring = false; if (announce) report(); send('epub-displayed', position());});
    }));
  }
  function step(direction: number) {
    if (!current || restoring) return;
    closePopover();
    if (page + direction < 0 || page + direction >= pages) {
      const next = spine[spine.indexOf(current) + direction];
      if (next) render({href: next, element: direction < 0 ? 100000 : 0, offset: direction < 0 ? 1 : 0}, true);
    } else {showPage(page + direction); report();}
  }
  addEventListener('keydown', event => {
    if (popover && event.key === 'Escape') {event.preventDefault(); closePopover(); return;}
    if (event.target instanceof Element && event.target.closest('.hl-popover')) return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || restoring) return;
    const direction = ['ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key) ? -1 : ['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(event.key) ? 1 : 0;
    if (direction) {event.preventDefault(); step(direction);}
    else if (event.key === 'Home' || event.key === 'End') {event.preventDefault(); showPage(event.key === 'Home' ? 0 : pages - 1); report();}
  });
  let wheelTimer: ReturnType<typeof setTimeout>, wheelActive = false, wheelDelta = 0;
  addEventListener('wheel', event => {
    if (event.target instanceof Element && event.target.closest('.hl-popover')) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) return;
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {wheelActive = false; wheelDelta = 0;}, 180);
    wheelDelta += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!wheelActive && Math.abs(wheelDelta) >= 40) {wheelActive = true; step(wheelDelta > 0 ? 1 : -1);}
  }, {passive: false});
  addEventListener('pointerdown', event => {
    if (!dragging || event.button !== 0 || !event.isPrimary || restoring) return;
    const target = event.target instanceof Element ? event.target : undefined;
    const id = target?.closest('.hl-drag') ? activeId : target?.closest('.hl-popover') ? '' : markAt(event.clientX, event.clientY);
    if (!id) return;
    // Pressing a highlight drags it instead of starting a text selection.
    event.preventDefault();
    cardDrag = {id, pointer: event.pointerId, x: event.clientX, y: event.clientY, started: false};
    document.documentElement.setPointerCapture(event.pointerId);
  }, true);
  addEventListener('pointermove', event => {
    if (!cardDrag || event.pointerId !== cardDrag.pointer) return;
    // Released outside this frame: the host already finished the drag.
    if (event.buttons === 0) {cardDrag = undefined; return;}
    if (!cardDrag.started) {
      if (Math.hypot(event.clientX - cardDrag.x, event.clientY - cardDrag.y) < 6) return;
      cardDrag.started = true; closePopover();
      send('epub-card-drag', {phase: 'start', id: cardDrag.id, x: event.clientX, y: event.clientY});
    } else send('epub-card-drag', {phase: 'move', id: cardDrag.id, x: event.clientX, y: event.clientY});
  }, true);
  const endCardDrag = (event: PointerEvent, phase: 'end' | 'cancel') => {
    if (!cardDrag || event.pointerId !== cardDrag.pointer) return;
    if (cardDrag.started) {send('epub-card-drag', {phase, id: cardDrag.id, x: event.clientX, y: event.clientY}); dragEnded = true;}
    cardDrag = undefined;
  };
  addEventListener('pointerup', event => endCardDrag(event, 'end'), true);
  addEventListener('pointercancel', event => endCardDrag(event, 'cancel'), true);
  addEventListener('pointerup', event => {
    // A finished drag is not a click on the highlight.
    if (dragEnded) {dragEnded = false; return;}
    if (!highlighting || event.button !== 0 || restoring || (event.target instanceof Element && event.target.closest('.hl-popover'))) return;
    // The selection settles after pointerup; a plain click reopens a highlight.
    setTimeout(() => {
      const selection = getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount && content?.contains(selection.getRangeAt(0).commonAncestorContainer)) {create(selection.getRangeAt(0)); return;}
      const hit = markAt(event.clientX, event.clientY);
      if (hit) openPopover(hit); else closePopover();
    });
  });
  let touchX = 0, touchY = 0;
  addEventListener('touchstart', event => {touchX = event.touches[0].clientX; touchY = event.touches[0].clientY;}, {passive: true});
  addEventListener('touchend', event => {
    const dx = event.changedTouches[0].clientX - touchX, dy = event.changedTouches[0].clientY - touchY;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
  });
  // Focus restoration must not reveal the offscreen columns by scrolling the document.
  addEventListener('scroll', () => {if (viewport) resetScroll();}, {passive: true});
  let reflowForced = false, readerFont = '', readerSize = '';
  function reflow(force = false) {
    if (force) reflowForced = true;
    if (reflowPending) return;
    reflowPending = true;
    const settle = () => {
      if (restoring || !saved) {requestAnimationFrame(settle); return;}
      reflowPending = false;
      if (!reflowForced && viewport.clientWidth === layoutWidth && viewport.clientHeight === layoutHeight) return;
      reflowForced = false;
      restoring = true; layout(); page = 0; restore(saved);
      requestAnimationFrame(() => {restoring = false; reflow();});
    };
    requestAnimationFrame(settle);
  }
  const resizeObserver = new ResizeObserver(() => reflow());
  addEventListener('resize', () => reflow());
  addEventListener('message', event => {
    if (event.source !== parent) return;
    try {
      if (event.data?.type === 'epub-theme') {
        document.documentElement.dataset.theme = event.data.value === 'dark' ? 'dark' : 'light';
        const hue = Number(event.data.hue);
        const style = document.documentElement.style;
        style.setProperty('--hue', String(Number.isFinite(hue) && hue >= 0 && hue <= 359 ? hue : 250));
        // Text tone, font and size come from the reader's appearance preference.
        const l = Number(event.data.inkL), c = Number(event.data.inkC);
        if (Number.isFinite(l) && l >= 0 && l <= 1 && Number.isFinite(c) && c >= 0 && c <= .1) {style.setProperty('--ink-l', String(l)); style.setProperty('--ink-c', String(c));}
        else {style.removeProperty('--ink-l'); style.removeProperty('--ink-c');}
        const font = typeof event.data.font === 'string' && event.data.font.length <= 200 ? event.data.font : '';
        const size = Number(event.data.size), px = Number.isInteger(size) && size >= 10 && size <= 40 ? size + 'px' : '';
        if (font !== readerFont || px !== readerSize) {
          readerFont = font; readerSize = px;
          if (font) style.setProperty('--reader-font', font); else style.removeProperty('--reader-font');
          if (px) style.setProperty('--reader-size', px); else style.removeProperty('--reader-size');
          // Type changes pagination; keep the reader at the same passage.
          if (files) reflow(true);
        }
      }
      if (event.data?.type === 'epub-load' && !files) {
        files = event.data.files; previewJumps = event.data.previewJumps === true; highlighting = event.data.highlights === true; dragging = highlighting && event.data.drag === true;
        document.documentElement.dataset.embedded = event.data.embedded === true ? 'true' : 'false';
        const container = xml('META-INF/container.xml'), opf = elements(container, 'rootfile')[0]?.getAttribute('full-path');
        if (!opf) throw new Error('EPUB package is missing.');
        const pkg = xml(opf), items = elements(pkg, 'item');
        const byId = new Map(items.map(item => [item.id, item]));
        spine = elements(pkg, 'itemref').filter(item => item.getAttribute('linear') !== 'no').map(item => {
          const entry = byId.get(item.getAttribute('idref') || '');
          if (!entry || !['application/xhtml+xml', 'text/html'].includes(entry.getAttribute('media-type') || '')) throw new Error('Unsupported EPUB chapter format.');
          return path(entry.getAttribute('href') || '', opf);
        });
        if (!spine.length) throw new Error('This EPUB contains no readable chapters.');
        if (elements(pkg, 'meta').some(meta => meta.getAttribute('property') === 'rendition:layout' && meta.textContent === 'pre-paginated')) throw new Error('Fixed-layout EPUBs are not supported yet.');
        const toc: {label: string; href: string}[] = [];
        const nav = items.find(item => item.getAttribute('properties')?.split(/\s+/).includes('nav'));
        if (nav) {
          const navPath = path(nav.getAttribute('href') || '', opf), doc = xml(navPath);
          const tocNav = elements(doc, 'nav').find(element => (element.getAttribute('epub:type') || element.getAttribute('type') || '').split(/\s+/).includes('toc')) || elements(doc, 'nav')[0];
          if (tocNav) for (const link of elements(tocNav, 'a')) {try {toc.push({label: link.textContent?.trim() || 'Chapter', href: path(link.getAttribute('href') || '', navPath)});} catch {}}
        } else {
          const ncx = items.find(item => item.getAttribute('media-type') === 'application/x-dtbncx+xml');
          if (ncx) {const navPath = path(ncx.getAttribute('href') || '', opf); for (const point of elements(xml(navPath), 'navPoint')) {
            const source = elements(point, 'content')[0]?.getAttribute('src');
            if (source) toc.push({label: elements(point, 'text')[0]?.textContent || 'Chapter', href: path(source, navPath)});
          }}
        }
        const coverId = elements(pkg, 'meta').find(meta => meta.getAttribute('name') === 'cover')?.getAttribute('content');
        const cover = items.find(item => item.getAttribute('properties')?.split(/\s+/).includes('cover-image') || item.id === coverId);
        const metadata = {title: elements(pkg, 'title')[0]?.textContent?.trim() || 'Untitled book', author: elements(pkg, 'creator').map(item => item.textContent).join(', '),
          cover: cover ? image(path(cover.getAttribute('href') || '', opf)) : '', spine,
          toc: (toc.length ? toc : spine.map((href, index) => ({label: `Chapter ${index + 1}`, href}))).filter(item => spine.includes(item.href.split('#')[0]))};
        send('epub-metadata', metadata);
        if (!event.data.inspect) render(event.data.location || {href: spine[0], element: 0, offset: 0}, false);
      }
      if (event.data?.type === 'epub-go') {
        pendingHighlight = typeof event.data.highlight === 'string' ? event.data.highlight : '';
        if (event.data.preview) jump(event.data.location); else render(event.data.location, true);
      }
      if (event.data?.type === 'epub-highlights' && Array.isArray(event.data.value)) {
        const open = marks.find(item => item.id === activeId);
        marks = (event.data.value as Mark[]).filter(item => item && typeof item.id === 'string' && colors.includes(item.color));
        // The open popover keeps editing its own record (the note may be mid-typing);
        // it closes if the highlight was removed elsewhere.
        if (open) {const index = marks.findIndex(item => item.id === open.id); if (index < 0) closePopover(); else marks[index] = Object.assign(open, marks[index], {note: open.note, color: open.color});}
        paint();
      }
      if (event.data?.type === 'epub-step') step(event.data.direction === -1 ? -1 : 1);
    } catch (error) {send('epub-error', error instanceof Error ? error.message : String(error));}
  });
  for (const type of ['keydown', 'keyup']) addEventListener(type, event => {
    parent.postMessage({type: 'hydra-whiteboard-command', held: (event as KeyboardEvent).metaKey}, '*');
  });
  addEventListener('blur', () => parent.postMessage({type: 'hydra-whiteboard-command', held: false}, '*'));
  // Native iframe boundaries do not reliably deliver pointerleave to the shell.
  // The whole top margin belongs to the shell; any movement here is below it.
  let pointerPending = false, cardHovered = false;
  const cardHover = (value: boolean) => {if (cardHovered !== value) {cardHovered = value; send('hydra-card-hover', value);}};
  addEventListener('pointerenter', () => cardHover(true));
  addEventListener('pointermove', () => {
    cardHover(true);
    if (pointerPending) return;
    pointerPending = true;
    const at = Date.now();
    requestAnimationFrame(() => {pointerPending = false; send('epub-reading-pointer', at);});
  });
  addEventListener('pointerleave', () => cardHover(false));
  addEventListener('pointerout', event => {if (!event.relatedTarget) cardHover(false);});
  send('epub-ready', true);
}
export const readerBootstrap = `<meta name="referrer" content="no-referrer"><style>
html{--hue:250;--page:oklch(.962 .007 var(--hue));--ink:oklch(var(--ink-l,.27) var(--ink-c,.018) var(--hue));--link:oklch(.43 .075 var(--hue));--rule:oklch(.82 .025 var(--hue));--muted:oklch(.55 .02 var(--hue));color-scheme:light;background:var(--page);color:var(--ink);overflow:clip;height:100%}html[data-theme=dark]{--page:oklch(.205 .018 var(--hue));--ink:oklch(var(--ink-l,.95) var(--ink-c,.012) var(--hue));--link:oklch(.82 .07 var(--hue));--rule:oklch(.4 .026 var(--hue));--muted:oklch(.69 .025 var(--hue));color-scheme:dark}body{box-sizing:border-box;margin:0;padding:0 40px 64px;height:100%;overflow:clip;font:var(--reader-size,19px)/1.8 var(--reader-font,Georgia,serif);touch-action:pan-y}html[data-embedded=true] body{padding:14px 32px 38px;font-size:15px;line-height:1.7}.pages{width:100%;max-width:680px;height:100%;margin:auto;overflow:clip}main{width:100%;height:100%;column-width:680px;column-count:1;column-gap:64px;column-fill:auto;outline:none}h1,h2,h3{line-height:1.25;break-after:avoid}p{margin:0 0 1em;orphans:2;widows:2}img{max-width:100%;max-height:100%;object-fit:contain;display:block;margin:auto;break-inside:avoid}pre{white-space:pre-wrap;overflow-wrap:anywhere}table{max-width:100%;overflow-wrap:anywhere}a{color:var(--link)}blockquote{border-left:2px solid var(--rule);padding-left:1em}footer{position:fixed;bottom:22px;left:0;right:0;text-align:center;color:var(--muted);font:11px/1.4 system-ui;letter-spacing:.03em;pointer-events:none}html[data-embedded=true] footer{bottom:8px}@media(max-width:500px){body{padding:0 24px 52px;font-size:calc(var(--reader-size,19px) - 2px)}html[data-embedded=true] body{padding:14px 24px 38px;font-size:15px}footer{bottom:16px;font-size:10px}html[data-embedded=true] footer{bottom:8px}}
::highlight(hl-yellow){background-color:oklch(.91 .15 95/.6)}::highlight(hl-green){background-color:oklch(.88 .13 145/.55)}::highlight(hl-blue){background-color:oklch(.86 .09 235/.6)}::highlight(hl-pink){background-color:oklch(.86 .1 0/.55)}::highlight(hl-purple){background-color:oklch(.84 .09 300/.55)}
html[data-theme=dark] ::highlight(hl-yellow){background-color:oklch(.7 .13 95/.42)}html[data-theme=dark] ::highlight(hl-green){background-color:oklch(.66 .12 145/.42)}html[data-theme=dark] ::highlight(hl-blue){background-color:oklch(.62 .1 235/.48)}html[data-theme=dark] ::highlight(hl-pink){background-color:oklch(.64 .12 0/.45)}html[data-theme=dark] ::highlight(hl-purple){background-color:oklch(.6 .11 300/.48)}
::highlight(hl-active){text-decoration:underline 2px;text-decoration-color:var(--muted);text-underline-offset:4px}
.hl-popover{position:fixed;z-index:10;box-sizing:border-box;width:248px;display:flex;flex-direction:column;gap:8px;padding:9px;border:1px solid var(--rule);border-radius:10px;background:var(--page);color:var(--ink);box-shadow:0 8px 28px #0003;font:13px/1.4 system-ui}.hl-row{display:flex;align-items:center;gap:6px}
.hl-swatch{width:24px;height:24px;border-radius:50%;border:1px solid #0002;padding:0;cursor:pointer}.hl-swatch[aria-pressed=true]{outline:2px solid var(--ink);outline-offset:2px}.hl-swatch[data-color=yellow]{background:oklch(.89 .15 95)}.hl-swatch[data-color=green]{background:oklch(.84 .14 145)}.hl-swatch[data-color=blue]{background:oklch(.8 .1 235)}.hl-swatch[data-color=pink]{background:oklch(.82 .11 0)}.hl-swatch[data-color=purple]{background:oklch(.78 .1 300)}
.hl-drag{margin-left:auto;width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:var(--muted);font:16px/1 system-ui;cursor:grab;touch-action:none}.hl-drag:hover{background:color-mix(in oklch,var(--ink) 8%,transparent);color:var(--ink)}.hl-drag+.hl-remove{margin-left:0}
.hl-remove{margin-left:auto;width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:var(--muted);font:20px/1 system-ui;cursor:pointer}.hl-remove:hover{background:color-mix(in oklch,var(--ink) 8%,transparent);color:var(--ink)}
.hl-note{box-sizing:border-box;width:100%;resize:none;min-height:32px;padding:6px 8px;border:1px solid var(--rule);border-radius:6px;background:transparent;color:var(--ink);font:inherit;outline:none}.hl-note:focus{border-color:var(--muted)}
</style><script>(${readerRuntime.toString()})()</script>`;
export const readerSource = () => 'chrome-untrusted://hydra-whiteboard-preview/?' + encodeURIComponent(readerBootstrap);
