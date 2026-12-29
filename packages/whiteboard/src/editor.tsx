import {boardClipboardType, copyCards, readBoardClipboard, type BoardClipboard} from './clipboard';
import type {IntegrationCardRenderer} from '../../integrations/src/ui';
import type {CardDrag, CardDragItem, PlacedCard} from '../../integrations/src/card-drag';
import type {SpellingCheck, SpellingTarget} from './spelling';
import {newMindmap} from './mindmap';
import type {TableContext} from './markdown-table';
import type {ImageDrag} from './markdown-image-view';
import type {MarkdownControls} from './markdown-insert';
import {dropMemberships, groupBounds, intersects, selectionRect, type Rect} from './selection';
import {panePlacement} from './pane-placement';
import type {Change} from './schema';
import {GroupDeleteDialog, CardMenu} from './group-controls';
import {GroupOverview, OVERVIEW_ZOOM} from './group-overview';
import {WhiteboardLinks} from './link-menu';
import {FileImage} from './file-image';
import {LinkPrompt} from './link-view';
import {toBrowserCard, toLinkCard, LINK_SIZE, linkContent, parseLink, pastedUrl, thumbnailFile, type LinkPage, type LinkPreviewHost} from './link-card';
import {formatBytes, MAX_FILE_BYTES, MAX_PDF_BYTES, type FileRangeReader, type FileResolver, type FileUrlResolver} from './files';
import {isPdf} from './pdf-position';
import {pointerDrag} from './pointer-drag';
import {nativeTrackpad} from './trackpad';
import {trackpadFingers} from './trackpad-mode';
import {commandShield} from './command-shield';
import {For, Show, batch, createEffect, createMemo, createSignal, onCleanup, onMount, type Accessor, type JSX} from 'solid-js';
import {BoardCard, type CardPatch} from './card';
import {NOTE_LINE_HEIGHT, sampleCode, serializeBoard, type Asset, type Board, type Card, type Group} from './model';
import type {Repository} from './repository';
import {CENTER_SHORTCUT, defaultViewport, fitContent, isCenterShortcut, fitViewport, transformViewport, viewportStore, type Viewport} from './viewport';

export type IconRenderer = (props: {value: Accessor<string>; onChange: (emoji: string) => void}) => JSX.Element;
export type ConversationRenderer = (card: Card, boardId: string) => JSX.Element;
// `onNavigate` saves the app's full URL, including its in-app route, as the card content.
export type AppRenderer = (props: {cardId: string; url: string; onName: (name: string) => void; onNavigate: (url: string) => void}) => JSX.Element;
export type BrowserRenderer = (props: {card: Accessor<Card>; active: Accessor<boolean>; onNavigate: (url: string) => void}) => JSX.Element;
type Placement = {x: number; y: number; width?: number; height?: number};
// Add-card menu items supplied by the host (for example installed modules).
// `card` is called on each use, so a contribution can create a fresh resource.
export type CardContribution = {id: string; title: string; card: () => {kind: 'app'; content: string; width: number; height: number}};
export function Whiteboard(props: {board: Board; checkSpelling?: SpellingCheck; resolveFile?: FileResolver; readFileRange?: FileRangeReader; fileUrl?: FileUrlResolver; readonly?: boolean; icon?: IconRenderer; conversation?: ConversationRenderer; browser?: BrowserRenderer; integration?: IntegrationCardRenderer; app?: AppRenderer; appIcon?: (url: string) => JSX.Element; manageApp?: (url: string) => void; chooseApp?: () => void; previewSource?: (code: string) => string;
  contributions?: () => CardContribution[]; onContribution?: (item: CardContribution, position: {x: number; y: number}) => void;
  // Integration cards dragged from anywhere in the host, dropped at a board position.
  // Tabs dragged from the shell arrive the same way, as browser, app or conversation cards.
  cardDrag?: CardDrag; onPlaceCard?: (card: CardDragItem | PlacedCard, position: {x: number; y: number}) => Promise<void> | void;
  // Browser, app and conversation cards can leave the board as regular tabs.
  // `move` takes the card off the board; otherwise the tab is a new copy and the card stays.
  onOpenAsTab?: (card: Card, move: boolean) => void;
  initialViewport?: Viewport; onViewportChange?: (viewport: Viewport) => void;
  onPasteSelection?: (value: BoardClipboard, position: {x: number; y: number}) => Promise<string[]>;
  onChange?: (change: Change) => Promise<void>;
  onPatch?: (id: string, patch: CardPatch) => Promise<void>; onDelete?: (id: string) => void;
  report?: (error: unknown) => void; onAdd?: (kind: Card['kind'], position: Placement, url?: string) => void;
  // Web link cards: add from a URL, convert to or from a browser pane, and which are still loading a preview.
  onAddLink?: (url: string, position: {x: number; y: number}) => void; onConvert?: (id: string) => void; linkLoading?: (id: string) => boolean;
  openLink?: (url: string) => void; onImage?: (file: File, position: Placement) => void; uploadImage?: (file: File) => Promise<Asset>; onRename?: (title: string) => void; status?: string}) {
  const [fullscreen, setFullscreen] = createSignal<string>();
  createEffect(() => {if (!props.board.cards.some(card => card.id === fullscreen())) setFullscreen(undefined);});
  function centerCard(rect: Rect) {
    if (fullscreen()) return;
    cancelPan?.();
    const view = fitViewport(rect, viewport.clientWidth, viewport.clientHeight);
    batch(() => {setZoom(view.zoom); setPan(view.pan);});
  }
  // Brings every card back into view, for example after panning into empty canvas.
  function centerContent() {
    if (fullscreen()) return;
    const cards = props.board.cards.map(card => bounds()[card.id] || displayedCard(card));
    const view = fitContent([...cards, ...(props.board.groups || []).map(groupRect)], viewport.clientWidth, viewport.clientHeight);
    if (!view) return;
    cancelPan?.();
    batch(() => {setZoom(view.zoom); setPan(view.pan);});
  }
  const commandHeld = commandShield();
  const [gestureActive, setGestureActive] = createSignal(false);
  const [deleteGroup, setDeleteGroup] = createSignal<string>();
  const markdownEditors = new Map<string, MarkdownControls>();
  const [cardMenu, setCardMenu] = createSignal<{id: string; x: number; y: number; column?: TableContext; spelling?: SpellingTarget}>();
  const [selected, setSelected] = createSignal<string[]>([]);
  const [selectedGroup, setSelectedGroup] = createSignal<string>();
  const [marquee, setMarquee] = createSignal<Rect>();
  // While dragging, cards show the board position plus the pointer delta. After a
  // drop they show their absolute `dropped` positions until the change settles,
  // so neither a delayed optimistic update nor an early confirmed one moves them.
  const [moving, setMoving] = createSignal<{ids: string[]; dx: number; dy: number; dropped?: Record<string, {x: number; y: number}>}>();
  const [extractedImage, setExtractedImage] = createSignal<Card>();
  const [dropGroups, setDropGroups] = createSignal<string[]>([]);
  const [bounds, setBounds] = createSignal<Record<string, Rect>>({});
  const selectedIds = () => selected().filter(id => props.board.cards.some(card => card.id === id));
  const groupedIds = createMemo(() => new Set((props.board.groups || []).flatMap(group => group.cardIds)));
  const canGroup = () => !!props.onChange && selectedIds().length > 1 && !props.board.groups?.some(group => group.cardIds.some(id => selectedIds().includes(id)));
  const selectedGroups = () => (props.board.groups || []).filter(group => group.cardIds.every(id => selectedIds().includes(id)));
  const change = (input: Change) => props.onChange?.(input).catch(error => props.report?.(error));
  function makeGroup() {
    if (props.readonly || !canGroup()) return;
    const id = crypto.randomUUID();
    setSelectedGroup(id);
    void change({type: 'putGroup', id: props.board.id, group: {id, title: 'Untitled group', cardIds: selectedIds()}});
  }
  function removeSelection(fallback?: string) {
    if (props.readonly) return;
    const ids = fallback && !selectedIds().includes(fallback) ? [fallback] : selectedIds();
    if (!ids.length) return;
    if (props.onChange) void change({type: 'removeCards', id: props.board.id, cardIds: ids});
    else for (const id of ids) props.onDelete?.(id);
  }
  const displayedCard = (card: Card) => {
    const move = moving();
    if (!move?.ids.includes(card.id)) return card;
    return move.dropped ? {...card, ...move.dropped[card.id]} : {...card, x: card.x + move.dx, y: card.y + move.dy};
  };
  function moveCards(event: PointerEvent, ids: string[], origin = {x: event.clientX, y: event.clientY}, wholeGroup = false) {
    if (props.readonly || !ids.length) return;
    event.preventDefault(); event.stopPropagation(); cancelPan?.();
    setSelected(ids);
    const startCards = props.board.cards.filter(card => ids.includes(card.id)).map(card => ({...card, ...bounds()[card.id]}));
    const image = !wholeGroup && startCards.length === 1 && startCards[0].kind === 'image' ? startCards[0] : undefined;
    let imageTarget: MarkdownControls | undefined, imagePosition: number | undefined;
    const targets = (props.board.groups || []).filter(group => !group.cardIds.every(id => ids.includes(id))).map(group => ({id: group.id, ...groupBounds(group.cardIds.flatMap(id => {const card = props.board.cards.find(card => card.id === id); return card ? [bounds()[id] || card] : [];}))}));
    const hoverTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const memberships = (dx: number, dy: number) => wholeGroup ? [] : dropMemberships(startCards.map(card => ({...card, x: card.x + dx, y: card.y + dy})), targets);
    const move = (next: PointerEvent) => {
      const dx = (next.clientX - origin.x) / zoom(), dy = (next.clientY - origin.y) / zoom();
      setMoving({ids, dx, dy});
      if (image?.assetId) {
        // Look beneath the pointer shield and dragged card, within the board's shadow root.
        const root = viewport.getRootNode() as Document | ShadowRoot;
        const target = root.elementsFromPoint(next.clientX, next.clientY)
          .map(element => element.closest<HTMLElement>('.wb-card'))
          .find(card => card && viewport.contains(card) && !ids.includes(card.dataset.cardId!));
        const editor = target ? markdownEditors.get(target.dataset.cardId!) : undefined;
        if (imageTarget !== editor) imageTarget?.previewDrop();
        imageTarget = editor;
        imagePosition = editor?.previewDrop({x: next.clientX, y: next.clientY});
      }
      const candidates = new Set(memberships(dx, dy).filter(member => !props.board.groups?.find(group => group.id === member.groupId)?.cardIds.includes(member.cardId)).map(member => member.groupId));
      for (const [id, timer] of hoverTimers) if (!candidates.has(id)) {clearTimeout(timer); hoverTimers.delete(id);}
      setDropGroups(previous => previous.filter(id => candidates.has(id)));
      for (const id of candidates) if (!hoverTimers.has(id)) hoverTimers.set(id, setTimeout(() => setDropGroups(previous => [...previous, id]), 300));
    };
    move(event);
    cancelPan = pointerDrag(event, {target: viewport, cursor: 'grabbing', move, finish: async commit => {
      const delta = moving();
      for (const timer of hoverTimers.values()) clearTimeout(timer);
      setDropGroups([]);
      imageTarget?.previewDrop();
      const moved = commit && !(imageTarget && image?.assetId) && delta && (delta.dx || delta.dy);
      const dropped = moved ? {...delta, dropped: Object.fromEntries(props.board.cards.filter(card => ids.includes(card.id))
        .map(card => [card.id, {x: card.x + delta.dx, y: card.y + delta.dy}]))} : undefined;
      setMoving(dropped);
      // A later drag replaces the preview; only clear our own.
      const settle = () => {if (dropped && moving() === dropped) setMoving(undefined);};
      if (commit && imageTarget && image?.assetId) {
        try {
          await imageTarget.insertImages([{assetId: image.assetId, alt: image.content}], imagePosition);
          if (props.onChange) await change({type: 'removeCard', id: props.board.id, cardId: image.id});
          else props.onDelete?.(image.id);
        } catch (error) {props.report?.(error);}
        return;
      }
      if (!dropped || !delta) return;
      try {
        if (props.onChange) await change({type: 'moveCards', id: props.board.id, cardIds: ids, dx: delta.dx, dy: delta.dy, memberships: wholeGroup ? undefined : memberships(delta.dx, delta.dy)});
        else await Promise.all(Object.entries(dropped.dropped).map(([id, position]) => props.onPatch?.(id, position)));
      } catch (error) {props.report?.(error);}
      finally {settle();}
    }});
  }
  const extractImage: ImageDrag = (event, image, remove) => {
    if (props.readonly || fullscreen() || !props.onChange) return;
    event.preventDefault(); event.stopPropagation(); cancelPan?.();
    const boardId = props.board.id;
    let destination: Card | undefined;
    const move = (next: PointerEvent) => {
      const root = viewport.getRootNode() as Document | ShadowRoot;
      const elements = root.elementsFromPoint(next.clientX, next.clientY);
      const inside = elements.includes(viewport);
      const overCard = elements.some(element => element.closest('.wb-card,.wb-toolbar'));
      destination = inside && !overCard ? {id: crypto.randomUUID(), kind: 'image', assetId: image.assetId, content: image.alt || '',
        ...worldPoint(next), width: 340, height: 300} : undefined;
      setExtractedImage(destination);
    };
    move(event);
    cancelPan = pointerDrag(event, {target: viewport, cursor: 'grabbing', move, finish: async commit => {
      setExtractedImage(undefined);
      if (!commit || !destination || props.board.id !== boardId) return;
      try {
        // Save the destination before removing the source so a failed write cannot lose the image.
        await props.onChange!({type: 'putCard', id: boardId, card: destination});
        remove();
      } catch (error) {props.report?.(error);}
    }});
  };
  function groupDragStart(event: PointerEvent, ids: string[], groupId: string) {
    if (props.readonly || fullscreen() || event.button !== 0 || (event.target as HTMLElement).closest('input,button')) return;
    event.preventDefault(); event.stopPropagation(); cancelPan?.(); viewport.focus({preventScroll: true}); setSelected(ids); setSelectedGroup(groupId);
    const target = event.currentTarget as HTMLElement, origin = {x: event.clientX, y: event.clientY};
    const clear = () => {
      target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', clear); target.removeEventListener('pointercancel', clear);
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
    };
    const move = (next: PointerEvent) => {
      if (Math.hypot(next.clientX - origin.x, next.clientY - origin.y) < 4) return;
      clear(); moveCards(next, ids, origin, true);
    };
    target.setPointerCapture(event.pointerId);
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', clear); target.addEventListener('pointercancel', clear);
    cancelPan = clear;
  }
  const ownsClipboard = (event: ClipboardEvent) => !event.defaultPrevented && !props.readonly && !fullscreen() && !deleteGroup() && !cardMenu() && !expanded() && !placing() &&
    !(event.target as HTMLElement).closest('input,textarea,select,[contenteditable],iframe,.wb-conversation-content,.wb-browser-content');
  let pastedText = '', pasteCount = 0;
  function copySelection(event: ClipboardEvent) {
    if (!ownsClipboard(event) || !event.clipboardData || !selectedIds().length) return;
    try {
      const text = JSON.stringify(copyCards(props.board, selectedIds()));
      event.clipboardData.setData(boardClipboardType, text);
      event.clipboardData.setData('text/plain', text);
      event.preventDefault(); pastedText = ''; pasteCount = 0;
    } catch (error) {props.report?.(error);}
  }
  function pasteSelection(event: ClipboardEvent) {
    if (!ownsClipboard(event) || !event.clipboardData) return;
    const value = props.onPasteSelection && readBoardClipboard(event.clipboardData);
    const url = !value && props.onAddLink ? pastedUrl(event.clipboardData.getData('text/plain')) : undefined;
    if (url) {
      event.preventDefault();
      props.onAddLink!(url, {x: (viewport.clientWidth / 2 - pan().x) / zoom() - LINK_SIZE.width / 2, y: (viewport.clientHeight / 2 - pan().y) / zoom() - LINK_SIZE.height / 2});
      return;
    }
    if (!value || !props.onPasteSelection) return;
    event.preventDefault();
    const text = JSON.stringify(value);
    if (text !== pastedText) {pastedText = text; pasteCount = 0;}
    const offset = 24 * ++pasteCount, sameBoard = value.board.id === props.board.id;
    const left = Math.min(...value.board.cards.map(card => card.x)), top = Math.min(...value.board.cards.map(card => card.y));
    const width = Math.max(...value.board.cards.map(card => card.x + card.width)) - left;
    const height = Math.max(...value.board.cards.map(card => card.y + card.height)) - top;
    const origin = sameBoard ? {x: left, y: top} : {x: (viewport.clientWidth / 2 - pan().x) / zoom() - width / 2, y: (viewport.clientHeight / 2 - pan().y) / zoom() - height / 2};
    const boardId = props.board.id;
    void props.onPasteSelection(value, {x: origin.x + offset, y: origin.y + offset}).then(ids => {
      if (props.board.id !== boardId) return;
      setSelectedGroup(undefined); setSelected(ids); viewport.focus({preventScroll: true});
    }).catch(error => props.report?.(error));
  }
  function shortcuts(event: KeyboardEvent) {
    if (isCenterShortcut(event) && !fullscreen() && !expanded() && !(event.target as HTMLElement).closest('input,textarea,select,[contenteditable],iframe,.wb-conversation-content,.wb-browser-content')) {
      event.preventDefault(); centerContent(); return;
    }
    if (fullscreen() || props.readonly || deleteGroup() || cardMenu() || expanded() || placing() || (event.target as HTMLElement).closest('input,textarea,select,[contenteditable],iframe,.wb-conversation-content,.wb-browser-content')) return;
    // Chromium may suppress the native Copy command when there is no text
    // selection (for example, a conversation selected on the canvas).
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && selectedIds().length) {
      event.preventDefault();
      try {
        const text = JSON.stringify(copyCards(props.board, selectedIds()));
        void navigator.clipboard.writeText(text).then(() => {pastedText = ''; pasteCount = 0;}).catch(error => props.report?.(error));
      } catch (error) {props.report?.(error);}
      return;
    }
    if (event.metaKey && event.key.toLowerCase() === 'g') {event.preventDefault(); if (event.shiftKey) {for (const group of selectedGroups()) void change({type: 'removeGroup', id: props.board.id, groupId: group.id});} else makeGroup();}
    if (event.key === 'Escape' && !placing()) {setSelected([]); setSelectedGroup(undefined);}
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedIds().length) {event.preventDefault(); removeSelection();}
  }
  const [placing, setPlacing] = createSignal<'conversation' | 'browser'>();
  const [linkPrompt, setLinkPrompt] = createSignal<{x: number; y: number; position: {x: number; y: number}}>();
  let placementUrl: string | undefined;
  // The pointer stays in client coordinates so the preview holds under it while the canvas pans or zooms.
  const [placementPointer, setPlacementPointer] = createSignal({clientX: 0, clientY: 0});
  const [placementCenter, setPlacementCenter] = createSignal<{x: number; y: number}>();
  const resetPlacement = () => batch(() => {setPlacing(undefined); setPlacementCenter(undefined); placementUrl = undefined;});
  const placement = () => {
    if (!placing()) return;
    const pointer = worldPoint(placementPointer()), center = placementCenter();
    return center ? panePlacement(center, pointer) : panePlacement(pointer);
  };
  const place = () => {const kind = placing(), rect = placement(), url = placementUrl; resetPlacement(); if (kind && rect) props.onAdd?.(kind, rect, url);};
  const [expanded, setExpanded] = createSignal<string>();
  const expandedCard = () => props.board.cards.find(card => card.id === expanded());
  const expandedAsset = () => props.board.assets.find(asset => asset.id === expandedCard()?.assetId);
  const initialViewport = props.initialViewport || defaultViewport();
  const [zoom, setZoom] = createSignal(initialViewport.zoom);
  const [pan, setPan] = createSignal(initialViewport.pan);
  const saveViewport = () => props.onViewportChange?.({pan: pan(), zoom: zoom()});
  const overview = () => zoom() < OVERVIEW_ZOOM && !fullscreen();
  const groupRect = (group: Group) => groupBounds(group.cardIds.flatMap(id => {const card = props.board.cards.find(card => card.id === id); return card ? [bounds()[id] || displayedCard(card)] : [];}));
  createEffect(saveViewport);
  let cancelPan: (() => void) | undefined;
  onCleanup(() => {cancelPan?.(); saveViewport();});
  let viewport!: HTMLDivElement;
  // Debounced text edits not yet handed to the repository still count as saving.
  const [queuedSaves, setQueuedSaves] = createSignal(0);
  const saveState = () => props.status === 'Saved locally' && queuedSaves() ? 'Saving…' : props.status;
  let imageTrigger: HTMLButtonElement | null = null;
  let upload!: HTMLInputElement;
  let menu!: HTMLDivElement;
  let imagePosition: {x: number; y: number} | undefined;
  let imageCard: string | undefined;
  let dropEditor: MarkdownControls | undefined;
  const [menuPosition, setMenuPosition] = createSignal({x: 0, y: 0});
  const worldPoint = (event: Pick<MouseEvent, 'clientX' | 'clientY'>) => {const r = viewport.getBoundingClientRect(); return {x: (event.clientX - r.left - pan().x) / zoom(), y: (event.clientY - r.top - pan().y) / zoom()};};
  // The dropped card is centred under the pointer.
  onMount(() => {
    if (!props.cardDrag || props.readonly) return;
    onCleanup(props.cardDrag.register({element: viewport, drop: (card, point) => {
      if (fullscreen()) throw new Error('Leave full screen to place cards on this whiteboard.');
      const at = worldPoint(point as MouseEvent);
      return props.onPlaceCard?.(card, {x: Math.round(at.x - card.width / 2), y: Math.round(at.y - 24)});
    }}));
  });
  const center = () => ({x: (viewport.clientWidth / 2 - pan().x) / zoom() - 170, y: (viewport.clientHeight / 2 - pan().y) / zoom() - 140});
  const applyViewport = (view: Viewport) => batch(() => {setPan(view.pan); setZoom(view.zoom);});
  const backgroundGesture = (point: {x: number; y: number}) => {
    const root = viewport.getRootNode() as Document | ShadowRoot;
    const target = root.elementsFromPoint(point.x, point.y).find(element => !element.closest('.wb-command-shield'));
    return !!target && viewport.contains(target) && !target.closest('.wb-card,.wb-toolbar,button,input,textarea,select,[contenteditable],[role="menu"]');
  };
  const ownsTrackpad = nativeTrackpad(() => viewport, () => !expandedAsset() && !fullscreen(), () => ({pan: pan(), zoom: zoom()}), applyViewport, setGestureActive, backgroundGesture, trackpadFingers);
  function zoomTo(next: number, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
    applyViewport(transformViewport({pan: pan(), zoom: zoom()}, next / zoom(), {x, y}));
  }
  function panStart(event: PointerEvent) {
    if (fullscreen() || event.button !== 0) return;
    if (placing()) {
      event.preventDefault();
      const start = worldPoint(event);
      setPlacementPointer(event);
      cancelPan = pointerDrag(event, {target: viewport, cursor: 'nwse-resize', move: next => {
        // A click may wobble slightly without becoming a resize.
        if (!placementCenter() && Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) < 4) return;
        batch(() => {setPlacementCenter(start); setPlacementPointer(next);});
      }, finish: commit => {if (commit) place(); else resetPlacement();}});
      return;
    }
    if (props.readonly || (event.target as HTMLElement).closest('.wb-card,.wb-group')) return;
    event.preventDefault(); cancelPan?.(); viewport.focus({preventScroll: true});
    const previous = selected(), previousGroup = selectedGroup(), base = event.shiftKey ? previous : [];
    setSelectedGroup(undefined);
    const start = worldPoint(event);
    setSelected(base);
    const update = (next: PointerEvent) => {
      const rect = selectionRect(start, worldPoint(next));
      setMarquee(rect);
      setSelected([...new Set([...base, ...props.board.cards.filter(card => intersects(rect, bounds()[card.id] || card)).map(card => card.id)])]);
    };
    const clear = () => {
      viewport.removeEventListener('pointermove', begin); window.removeEventListener('pointerup', clear); window.removeEventListener('pointercancel', clear);
      if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
    };
    const begin = (next: PointerEvent) => {
      if (Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) < 4) return;
      clear(); update(next);
      cancelPan = pointerDrag(next, {target: viewport, cursor: 'crosshair', move: update,
        finish: commit => {setMarquee(undefined); if (!commit) {setSelected(previous); setSelectedGroup(previousGroup);}}});
    };
    viewport.setPointerCapture(event.pointerId);
    viewport.addEventListener('pointermove', begin); window.addEventListener('pointerup', clear); window.addEventListener('pointercancel', clear);
    cancelPan = clear;
  }

  function beginPlacement(kind: 'browser' | 'conversation', pointer: {clientX: number; clientY: number}, url?: string) {
    cancelPan?.(); resetPlacement(); placementUrl = url;
    batch(() => {setPlacementPointer(pointer); setPlacing(kind);}); viewport.focus({preventScroll: true});
  }
  // Keyboard activation has no pointer position, so it places where the menu was opened.
  function placeFromMenu(kind: 'browser' | 'conversation', event: MouseEvent) {
    const r = viewport.getBoundingClientRect(), at = menuPosition();
    menu.hidePopover();
    beginPlacement(kind, event.detail ? event : {clientX: r.left + pan().x + at.x * zoom(), clientY: r.top + pan().y + at.y * zoom()});
  }

  function convertAction(id: string) {
    const card = props.board.cards.find(card => card.id === id);
    if (!props.onConvert || !card) return;
    if (card.kind === 'link' && props.browser) return {label: 'Open as web pane', run: () => props.onConvert!(id)};
    if (card.kind === 'browser' && pastedUrl(card.content)) return {label: 'Convert to web link', run: () => props.onConvert!(id)};
  }
  function tabActions(id: string) {
    const card = props.board.cards.find(card => card.id === id), open = props.onOpenAsTab;
    if (!open || !card || !['browser', 'app', 'conversation'].includes(card.kind)) return;
    return [{label: 'Move to tab', run: () => open(card, true)}, {label: 'Open as new tab', run: () => open(card, false)}];
  }
  // A fixed-size note can go back to fitting its text, keeping its current width as the maximum.
  function cardActions(id: string) {
    const card = props.board.cards.find(card => card.id === id), actions = tabActions(id) || [];
    if (card?.kind === 'markdown' && !card.autoSize && props.onPatch)
      actions.push({label: 'Auto size', run: () => void props.onPatch!(id, {autoSize: true}).catch(() => {})});
    return actions.length ? actions : undefined;
  }
  const markdownCard = (event: Event) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>('.wb-card')?.dataset.cardId;
    return id && markdownEditors.has(id) ? id : undefined;
  };
  const clearDrop = () => {dropEditor?.previewDrop(); dropEditor = undefined;};
  // Upload first, then insert once so a batch is one undo step.
  async function insertImages(id: string, files: File[], at?: number) {
    const images = [];
    for (const file of files) {
      try {images.push({assetId: (await props.uploadImage!(file)).id, alt: file.name.replace(/\.[^.]+$/, '')});}
      catch (error) {props.report?.(error);}
    }
    if (images.length) await markdownEditors.get(id)?.insertImages(images, at).catch(error => props.report?.(error));
  }
  async function exportBoard() {
    try {
      const portable = {...props.board, assets: await Promise.all(props.board.assets.map(async asset => {const data = asset.data || await props.resolveFile?.(asset.id); if (!data) throw new Error('Cannot export missing file: ' + asset.name); return {...asset, data};}))};
      const url = URL.createObjectURL(new Blob([serializeBoard(portable)], {type: 'application/json'}));
      const link = document.createElement('a'); link.href = url; link.download = 'whiteboard.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {props.report?.(error);}
  }
  return <WhiteboardLinks openTab={props.openLink} place={!props.readonly && props.browser ? (url, point) => {
    beginPlacement('browser', {clientX: point.x, clientY: point.y}, url);
  } : undefined}><section class="wb" classList={{'wb-overview': overview()}} on:copy={copySelection} on:paste={pasteSelection} onKeyDown={shortcuts} aria-label="Whiteboard" data-save-state={saveState()} on:wb-save-pending={(event: CustomEvent<boolean>) => setQueuedSaves(count => Math.max(0, count + (event.detail ? 1 : -1)))}>
    <header class="wb-toolbar" inert={!!expandedAsset() || !!fullscreen()}>
      <div class="wb-identity">
        <Show when={!props.readonly && props.icon} fallback={<Show when={props.board.emoji}><span class="wb-emoji">{props.board.emoji}</span></Show>}>{render => render()({value: () => props.board.emoji || '', onChange: emoji => {void change({type: 'setEmoji', id: props.board.id, emoji});}})}</Show>
        <Show when={!props.readonly} fallback={<strong>{props.board.title}</strong>}><input aria-label="Whiteboard title" value={props.board.title} maxLength={100}
          onChange={event => { const title = event.currentTarget.value.trim(); if (title) props.onRename?.(title); else event.currentTarget.value = props.board.title; }}/></Show></div>
      <Show when={!props.readonly}><input class="wb-file" ref={upload} type="file" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,.pdf" aria-label="Upload image or PDF" onChange={event => {
        const file = event.currentTarget.files?.[0];
        if (file && imageCard && !isPdf(file)) void insertImages(imageCard, [file]); else if (file) props.onImage?.(file, imagePosition || center());
        event.currentTarget.value = '';
      }}/></Show>
      <div class="wb-toolbar-end"><Show when={!props.readonly && selectedIds().length}><span class="wb-status">{selectedIds().length} selected</span><Show when={selectedGroups().length}><button onClick={() => {for (const group of selectedGroups()) void change({type: 'removeGroup', id: props.board.id, groupId: group.id});}}>Ungroup</button></Show></Show><div class="wb-zoom" role="group" aria-label="Canvas zoom"><button aria-label="Zoom out" onClick={() => zoomTo(zoom() / 1.2)}>−</button><button aria-label="Reset view" onClick={() => batch(() => {setZoom(1); setPan({x: 0, y: 0});})}>{Math.round(zoom() * 100)}%</button><button aria-label="Zoom in" onClick={() => zoomTo(zoom() * 1.2)}>＋</button></div><Show when={props.readonly || props.status === 'Not saved'}><span class="wb-status" role="status">{props.readonly ? 'Read only' : props.status}</span></Show><button onClick={exportBoard}>Export</button></div>
    </header>
    <div ref={viewport} class="wb-viewport" tabindex="-1" classList={{'wb-placing': !!placing()}} onKeyDown={event => {
        if (!placing()) return;
        if (event.key === 'Escape') {resetPlacement();}
        if (event.key === 'Enter') place();
      }} onPointerMove={event => {if (placing()) setPlacementPointer(event);}} inert={!!expandedAsset()} style={{"--wb-dot-radius": `${zoom()}px`, "background-position": `${pan().x}px ${pan().y}px`, "background-size": `${22 * zoom()}px ${22 * zoom()}px`}} on:pointerdown={panStart}
      onDblClick={event => {if (!props.readonly && !placing() && !(event.target as HTMLElement).closest('.wb-card,.wb-group')) props.onAdd?.('markdown', worldPoint(event));}}
      onContextMenu={event => {
        if (fullscreen() || props.readonly) return;
        const card = (event.target as HTMLElement).closest<HTMLElement>('.wb-card');
        if (card) {
          event.preventDefault(); event.stopPropagation();
          const editor = markdownEditors.get(card.dataset.cardId!);
          editor?.activate(event.clientX, event.clientY);
          const column = (event.target as HTMLElement).closest('th,td') ? editor?.column() : undefined;
          setCardMenu({id: card.dataset.cardId!, x: event.clientX, y: event.clientY, column, spelling: editor?.spelling(event.clientX, event.clientY)}); return;
        }
        if ((event.target as HTMLElement).closest('.wb-group')) return;
        event.preventDefault(); setMenuPosition(worldPoint(event));
        menu.showPopover();
        const bounds = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - bounds.width))}px`;
        menu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - bounds.height))}px`;
        menu.querySelector('button')?.focus();
      }}
      on:wheel={event => {
        if (fullscreen()) return;
        if (ownsTrackpad(event)) {event.preventDefault(); return;}
        // Native browser panes own their pinch; the shell blocks page zoom globally.
        if (!event.metaKey && !commandHeld() && !gestureActive()) return;
        event.preventDefault(); const rect = viewport.getBoundingClientRect();
        if (event.ctrlKey) zoomTo(zoom() * Math.exp(-event.deltaY * .01), event.clientX - rect.left, event.clientY - rect.top);
        else setPan({x: pan().x - event.deltaX, y: pan().y - event.deltaY});
      }} onDragOver={event => {
        if (props.readonly || !event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault();
        const id = markdownCard(event), editor = id ? markdownEditors.get(id) : undefined;
        if (dropEditor !== editor) dropEditor?.previewDrop();
        dropEditor = editor; editor?.previewDrop({x: event.clientX, y: event.clientY});
      }} onDragLeave={event => {if (!viewport.contains(event.relatedTarget as Node | null)) clearDrop();}}
      onDrop={event => {
        clearDrop();
        if (props.readonly) return; event.preventDefault(); const rect = viewport.getBoundingClientRect();
        const id = markdownCard(event), files = [...event.dataTransfer?.files || []];
        if (id && files.length && !files.some(isPdf)) {void insertImages(id, files, markdownEditors.get(id)!.previewDrop({x: event.clientX, y: event.clientY})); markdownEditors.get(id)!.previewDrop(); return;}
        const file = files[0]; if (file) props.onImage?.(file, {x: (event.clientX - rect.left - pan().x) / zoom(), y: (event.clientY - rect.top - pan().y) / zoom()});
      }}>
      <Show when={!props.board.cards.length}><div class="wb-welcome"><span>ROOM FOR YOUR NEXT IDEA</span><h1>Start anywhere.</h1><p>Double-click to write a thought. Right-click to add a card, or drop an image or PDF anywhere.</p></div></Show>
      <Show when={placing()}><div popover="manual" class="wb-placement-input" ref={element => {
        const rect = viewport.getBoundingClientRect();
        Object.assign(element.style, {left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`});
        queueMicrotask(() => {if (element.isConnected) {element.showPopover(); viewport.focus({preventScroll: true});}});
      }}/></Show>
      <Show when={placing()}><div class="wb-placement-hint" role="status">Click to place your {placing() === 'browser' ? 'web pane' : 'conversation'} · Drag to resize · Escape to cancel</div></Show>
      <div class="wb-world" style={{transform: `translate(${pan().x}px, ${pan().y}px) scale(${zoom()})`}}>
        <For each={props.board.groups || []}>{group => {
          const rect = () => groupRect(group);
          return <div class="wb-group" classList={{'wb-group-selected': selectedGroup() === group.id && selectedGroups().includes(group), 'wb-group-drop-target': dropGroups().includes(group.id)}} data-group-id={group.id} style={{left: `${rect().x}px`, top: `${rect().y}px`, width: `${rect().width}px`, height: `${rect().height}px`}}
            onDblClick={event => {if (!(event.target as HTMLElement).closest('input,button')) {event.stopPropagation(); centerCard(rect());}}}
            on:pointerdown={event => groupDragStart(event, group.cardIds, group.id)}>
            <div class="wb-group-heading"><span class="wb-group-handle" title="Drag group" aria-label="Drag group">⠿</span><Show when={!props.readonly} fallback={<strong>{group.title}</strong>}><input aria-label="Group title" value={group.title} maxLength={100} onChange={event => {
              const title = event.currentTarget.value.trim();
              if (title) void change({type: 'renameGroup', id: props.board.id, groupId: group.id, title}); else event.currentTarget.value = group.title;
            }}/></Show><Show when={!props.readonly}><button class="wb-group-delete" aria-label="Delete group" title="Delete group" onClick={() => setDeleteGroup(group.id)}><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m5 5 6 6m0-6-6 6"/></svg></button></Show></div>
          </div>;
        }}</For>
        <For each={props.board.cards.map(card => card.id)}>{id => <BoardCard readFileRange={props.readFileRange} fileUrl={props.fileUrl} card={displayedCard(props.board.cards.find(card => card.id === id)!)} grouped={groupedIds().has(id)} linkLoading={props.linkLoading?.(id)} selected={selectedIds().includes(id) && !selectedGroups().some(group => group.id === selectedGroup() && group.cardIds.includes(id))}
          onMarkdownImageDrag={props.onChange && !fullscreen() ? extractImage : undefined}
          onMarkdownImages={files => void insertImages(id, files)} onMarkdownReady={controls => {if (controls) markdownEditors.set(id, controls); else markdownEditors.delete(id);}}
          fullscreen={fullscreen() === id} obscured={!!fullscreen() && fullscreen() !== id}
          onFullscreen={() => setFullscreen(id)} onExitFullscreen={() => setFullscreen(undefined)} onCenter={() => centerCard(bounds()[id] || displayedCard(props.board.cards.find(card => card.id === id)!))}
          onSelect={extend => {
            const fromGroup = !!selectedGroup();
            setSelectedGroup(undefined);
            setSelected(previous => extend ? previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id] : !fromGroup && previous.includes(id) ? previous : [id]);
          }}
          onMove={(event, origin) => moveCards(event, selectedIds().includes(id) ? selectedIds() : [id], origin)}
          onBounds={rect => setBounds(previous => {const old = previous[id]; return old && old.x === rect.x && old.y === rect.y && old.width === rect.width && old.height === rect.height ? previous : {...previous, [id]: rect};})} board={props.board} resolveFile={props.resolveFile} zoom={zoom()} readonly={props.readonly} conversation={props.conversation} browser={props.browser} integration={props.integration} app={props.app} appIcon={props.appIcon} manageApp={props.manageApp} previewSource={props.previewSource}
          onExpand={() => {imageTrigger = viewport.querySelector(`[data-card-id="${id}"] [aria-label="Expand image"]`); setExpanded(id);}} onPatch={patch => props.onPatch!(id, patch)} onDelete={() => props.onChange ? removeSelection(id) : props.onDelete?.(id)} report={props.report}
          onPlace={props.onPlaceCard && !props.readonly ? card => {
            const source = props.board.cards.find(item => item.id === id); if (!source) return;
            void Promise.resolve(props.onPlaceCard!(card, {x: source.x + source.width + 40, y: source.y})).catch(() => {});
          } : undefined}/>}</For>
        <Show when={extractedImage()}>{card => <div class="wb-placement" style={{left: `${card().x}px`, top: `${card().y}px`, width: `${card().width}px`, height: `${card().height}px`}}><FileImage asset={props.board.assets.find(asset => asset.id === card().assetId)} resolveFile={props.resolveFile} alt={card().content}/></div>}</Show>
        <Show when={marquee()}>{rect => <div class="wb-marquee" style={{left: `${rect().x}px`, top: `${rect().y}px`, width: `${rect().width}px`, height: `${rect().height}px`}}/>}</Show>
        <Show when={placement()}>{rect => <div class="wb-placement" style={{left: `${rect().x}px`, top: `${rect().y}px`, width: `${rect().width}px`, height: `${rect().height}px`}}/>}</Show>
      </div>
      <Show when={props.board.groups?.length}><GroupOverview active={overview()} groups={() => props.board.groups || []} rect={groupRect} pan={pan} zoom={zoom} selected={selectedGroup()}
        onPointerDown={(event, group) => groupDragStart(event, group.cardIds, group.id)} onDblClick={group => centerCard(groupRect(group))}/></Show>
      <Show when={gestureActive()}><div class="wb-command-shield" aria-hidden="true"
        on:pointerdown={event => {event.preventDefault(); event.stopPropagation();}}/></Show>
    </div>
    <Show when={!props.readonly}><div ref={menu} popover="auto" class="wb-context-menu" role="menu" aria-label="Add a card" onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault(); const items = [...menu.querySelectorAll('button')];
      const current = items.indexOf(menu.getRootNode() instanceof ShadowRoot ? (menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement : document.activeElement as HTMLButtonElement);
      items[(current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }}>
      <button role="menuitem" onClick={() => {menu.hidePopover(); props.onAdd?.('markdown', menuPosition());}}>Markdown card</button>
      <button role="menuitem" onClick={() => {menu.hidePopover(); imageCard = undefined; imagePosition = menuPosition(); upload.click();}}>Image or PDF card</button>
      <button role="menuitem" onClick={() => {menu.hidePopover(); props.onAdd?.('mindmap', menuPosition());}}>New mindmap</button>
      <button role="menuitem" onClick={() => {menu.hidePopover(); props.onAdd?.('code', menuPosition());}}>Code card</button>
      <Show when={props.onAddLink}><button role="menuitem" aria-haspopup="dialog" onClick={() => {const rect = menu.getBoundingClientRect(); menu.hidePopover(); setLinkPrompt({x: rect.left, y: rect.top, position: menuPosition()});}}>Web link…</button></Show>
      <Show when={props.browser}><button role="menuitem" onClick={event => placeFromMenu('browser', event)}>New Web Pane</button></Show>
      <Show when={props.chooseApp}><button role="menuitem" onClick={() => {menu.hidePopover(); props.chooseApp?.();}}>New app</button></Show>
      <Show when={props.conversation}><button role="menuitem" onClick={event => placeFromMenu('conversation', event)}>New conversation</button></Show>
      <For each={props.onContribution ? props.contributions?.() ?? [] : []}>{item => <button role="menuitem" data-contribution={item.id} onClick={() => {menu.hidePopover(); props.onContribution!(item, menuPosition());}}>{item.title}</button>}</For>
      <Show when={props.board.cards.length}><hr/><button role="menuitem" aria-keyshortcuts="Shift+1" onClick={() => {menu.hidePopover(); centerContent(); viewport.focus({preventScroll: true});}}>Center content<kbd>{CENTER_SHORTCUT}</kbd></button></Show>
    </div></Show>
    <Show when={deleteGroup()}>{id => <GroupDeleteDialog title={props.board.groups?.find(group => group.id === id())?.title || 'Group'} onClose={() => {setDeleteGroup(undefined); viewport.focus({preventScroll: true});}} onRemove={async all => {
      const group = props.board.groups?.find(group => group.id === id());
      if (group) await change(all ? {type: 'removeCards', id: props.board.id, cardIds: group.cardIds} : {type: 'removeGroup', id: props.board.id, groupId: group.id});
    }}/>}</Show>
    <Show when={cardMenu()} keyed>{target => <CardMenu target={target} spelling={target.spelling} checkSpelling={props.checkSpelling} onCorrect={value => {markdownEditors.get(target.id)?.correct(target.spelling!, value); setCardMenu(undefined);}} column={target.column} onRow={action => {const editor = markdownEditors.get(target.id); setCardMenu(undefined); editor?.changeRow(action);}} onColumn={action => {const editor = markdownEditors.get(target.id); setCardMenu(undefined); editor?.changeColumn(action);}} onInsert={markdownEditors.has(target.id) ? value => {const editor = markdownEditors.get(target.id); setCardMenu(undefined); editor?.insert(value);} : undefined} onImage={markdownEditors.has(target.id) ? () => {setCardMenu(undefined); imageCard = target.id; upload.click();} : undefined} convert={convertAction(target.id)} tabActions={cardActions(target.id)} grouped={!!props.board.groups?.some(group => group.cardIds.includes(target.id))} onClose={() => {setCardMenu(undefined); viewport.focus({preventScroll: true});}} onAction={remove => {
      void change(remove ? {type: 'removeFromGroup', id: props.board.id, cardId: target.id} : {type: 'removeCard', id: props.board.id, cardId: target.id});
    }}/>}</Show>
    <Show when={linkPrompt()} keyed>{target => <LinkPrompt x={target.x} y={target.y} onAdd={url => props.onAddLink?.(url, target.position)}
      onClose={() => {setLinkPrompt(undefined); viewport.focus({preventScroll: true});}}/>}</Show>
    <Show when={expandedAsset()}>{asset => <FileImage expanded asset={asset()} resolveFile={props.resolveFile} alt={expandedCard()?.content || asset().name} onClose={() => {setExpanded(undefined); queueMicrotask(() => imageTrigger?.focus({preventScroll: true}));}}/>}</Show>
  </section></WhiteboardLinks>;
}

export function WhiteboardEditor(props: {id: string; repository: Repository; checkSpelling?: SpellingCheck; icon?: IconRenderer; conversation?: ConversationRenderer; browser?: BrowserRenderer; integration?: IntegrationCardRenderer; app?: AppRenderer; appIcon?: (url: string) => JSX.Element; manageApp?: (url: string) => void; chooseApp?: () => void; previewSource?: (code: string) => string; openLink?: (url: string) => void; contributions?: () => CardContribution[]; cardDrag?: CardDrag; linkPreview?: LinkPreviewHost; openAsTab?: (card: Card, move: boolean) => void}) {
  const [revision, setRevision] = createSignal(0);
  const [pending, setPending] = createSignal(0);
  const [error, setError] = createSignal('');
  const unsubscribe = props.repository.subscribe(() => setRevision(value => value + 1));
  onCleanup(unsubscribe);
  const board = createMemo(() => { revision(); return props.repository.get(props.id); });
  const storageError = () => {revision(); return props.repository.error();};
  const report = (cause: unknown) => setError(String(cause instanceof Error ? cause.message : cause));
  async function change(input: Parameters<Repository['change']>[0]) {
    setError(''); setPending(value => value + 1);
    try { await props.repository.change(input); }
    catch (cause) { report(cause); throw cause; }
    finally { setPending(value => value - 1); }
  }
  function add(kind: Card['kind'], position: Placement, url?: string) {
    void change({type: 'putCard', id: props.id, card: {id: crypto.randomUUID(), kind, width: 340, height: 300, ...kind === 'markdown' && position.height === undefined ? {height: NOTE_LINE_HEIGHT, autoSize: true} : {}, ...position, ...(kind === 'conversation' ? {sessionId: crypto.randomUUID()} : {}),
      content: kind === 'mindmap' ? JSON.stringify(newMindmap()) : kind === 'code' ? sampleCode : kind === 'browser' ? url || 'about:blank' : ''}}).catch(() => {});
  }
  async function upload(file: File, pdf = false) {
    // The native channel moves raw bytes; the base64 fallback keeps the original limit.
    const native = props.repository.native, pdfLimit = native ? MAX_PDF_BYTES : MAX_FILE_BYTES;
    if (pdf ? file.size > pdfLimit : !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type) || file.size > MAX_FILE_BYTES)
      throw new Error(pdf ? `Choose a PDF under ${formatBytes(pdfLimit)}.` : 'Choose a PNG, JPEG, GIF or WebP image under 20 MiB.');
    const name = file.name.slice(0, 300) || (pdf ? 'Document.pdf' : 'Pasted image');
    if (native) return props.repository.uploadBlob(props.id, name, file);
    const data = await new Promise<string>((resolve, reject) => {const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file);});
    return props.repository.uploadFile(props.id, name, data.slice(data.indexOf(',') + 1));
  }
  // Web links save at once and fill in their preview: title and thumbnail first, then the AI description.
  const [loadingLinks, setLoadingLinks] = createSignal<ReadonlySet<string>>(new Set());
  const setLoading = (id: string, loading: boolean) => setLoadingLinks(previous => {const next = new Set(previous); if (loading) next.add(id); else next.delete(id); return next;});
  const currentLink = (id: string, url: string) => {
    const card = props.repository.get(props.id)?.cards.find(card => card.id === id);
    return card?.kind === 'link' && parseLink(card.content)?.url === url ? card : undefined;
  };
  async function thumbnail(page: LinkPage | undefined) {
    if (!page?.image) return;
    try {return await upload(await thumbnailFile(page.image));} catch {return;}
  }
  async function describe(id: string, url: string, page: LinkPage) {
    const description = await props.linkPreview!.describe(page).catch(() => '');
    const card = currentLink(id, url), link = card && parseLink(card.content);
    if (card && link && description && description !== link.description)
      await change({type: 'patchCard', id: props.id, cardId: id, patch: {content: linkContent({...link, description})}}).catch(() => {});
  }
  async function addLink(url: string, position: {x: number; y: number}) {
    const id = crypto.randomUUID();
    try {await change({type: 'putCard', id: props.id, card: {id, kind: 'link', ...position, ...LINK_SIZE, content: linkContent({url})}});}
    catch {return;}
    if (!props.linkPreview) return;
    setLoading(id, true);
    try {
      // Without a preview the card still links to its page by host name.
      const page = await props.linkPreview.page(url).catch(() => undefined);
      if (!page) return;
      const asset = await thumbnail(page), card = currentLink(id, url);
      if (!card) return;
      await change({type: 'putCard', id: props.id, asset, card: {...card, content: linkContent({url, title: page.title, description: page.description}), ...(asset ? {assetId: asset.id} : {})}});
      await describe(id, url, page);
    } catch {} finally {setLoading(id, false);}
  }
  // The card keeps its identity, position and group; only its kind and size change.
  async function convert(id: string) {
    const card = props.repository.get(props.id)?.cards.find(card => card.id === id);
    if (card?.kind === 'link') {
      if (parseLink(card.content)) await change({type: 'putCard', id: props.id, card: toBrowserCard(card)}).catch(() => {});
      return;
    }
    const url = card?.kind === 'browser' ? pastedUrl(card.content) : undefined;
    if (!url || loadingLinks().has(id)) return;
    setLoading(id, true);
    try {
      // Read the live pane (title, text, screenshot) before it closes.
      const page = await props.linkPreview?.page(url, id).catch(() => undefined);
      const asset = await thumbnail(page);
      const current = props.repository.get(props.id)?.cards.find(card => card.id === id);
      if (current?.kind !== 'browser') return;
      await change({type: 'putCard', id: props.id, asset, card: toLinkCard(current, page, asset?.id)});
      if (page && props.linkPreview) await describe(id, url, page);
    } catch {} finally {setLoading(id, false);}
  }
  // Dropped or chosen files become image cards, or PDF cards opened at page 1.
  async function image(file: File, position: {x: number; y: number}) {
    try {
      const pdf = isPdf(file), asset = await upload(file, pdf);
      await change({type: 'putCard', id: props.id, asset, card: pdf
        ? {id: crypto.randomUUID(), kind: 'pdf', ...position, width: 520, height: 680, content: '', assetId: asset.id}
        : {id: crypto.randomUUID(), kind: 'image', ...position, width: 340, height: 300, content: file.name, assetId: asset.id}});
    } catch (cause) { report(cause); }
  }
  return <><Show when={board()} fallback={<div class="wb-missing">{storageError() || 'This whiteboard could not be found.'}<Show when={storageError()}><button onClick={() => {void props.repository.refresh().catch(report);}}>Retry storage connection</button></Show></div>}>{value =>
    <Whiteboard chooseApp={props.chooseApp} contributions={props.contributions} cardDrag={props.cardDrag}
      onPlaceCard={(card, position) => {
        const item = card as CardDragItem;
        return change({type: 'putCard', id: props.id, card: {id: item.id || crypto.randomUUID(), kind: item.kind || 'integration', content: card.content, width: card.width, height: card.height, ...(item.sessionId ? {sessionId: item.sessionId} : {}), ...position}});
      }} onOpenAsTab={props.openAsTab} onContribution={(item, position) => {void change({type: 'putCard', id: props.id, card: {id: crypto.randomUUID(), ...item.card(), ...position}}).catch(() => {});}} checkSpelling={props.checkSpelling} icon={props.icon} openLink={props.openLink} board={value()} resolveFile={assetId => props.repository.readFile(props.id, assetId)} readFileRange={(assetId, offset, length) => props.repository.readFileRange(props.id, assetId, offset, length)} fileUrl={props.repository.native ? assetId => props.repository.fileUrl(props.id, assetId) : undefined} conversation={props.conversation} browser={props.browser} integration={props.integration} app={props.app} appIcon={props.appIcon} manageApp={props.manageApp} initialViewport={viewportStore.read(props.id)} onViewportChange={view => viewportStore.write(props.id, view)} previewSource={props.previewSource} onAdd={add} onAddLink={(url, position) => void addLink(url, position)} onConvert={id => void convert(id)} linkLoading={id => loadingLinks().has(id)} onImage={image} uploadImage={upload} report={report} status={error() || storageError() ? 'Not saved' : pending() ? 'Saving…' : 'Saved locally'}
      onPasteSelection={async (value, position) => {
        setError(''); setPending(count => count + 1);
        try {return await props.repository.pasteSelection(props.id, value, position);}
        finally {setPending(count => count - 1);}
      }} onChange={change} onRename={title => {void change({type: 'rename', id: props.id, title}).catch(() => {});}}
      onPatch={(cardId, patch) => change({type: 'patchCard', id: props.id, cardId, patch})}
      onDelete={cardId => {void change({type: 'removeCard', id: props.id, cardId}).catch(() => {});}}/>
  }</Show><Show when={error() || (board() && storageError())}><div class="wb-error" role="alert">{error() || storageError()} <button onClick={() => {setError(''); if (storageError()) void props.repository.refresh().catch(report);}}>{storageError() ? 'Retry' : 'Dismiss'}</button></div></Show></>;
}
