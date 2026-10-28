import {BrowserPlacementContext, browserLink} from './browser-placement';
import {ImageViewer} from './image-viewer';
import {pointerDrag} from './pointer-drag';
import {For, Show, batch, createEffect, createMemo, createSignal, onCleanup, type Accessor, type JSX} from 'solid-js';
import {BoardCard, type CardPatch} from './card';
import {sampleCode, serializeBoard, type Board, type Card} from './model';
import type {Repository} from './repository';
import {defaultViewport, viewportStore, type Viewport} from './viewport';

export type ConversationRenderer = (card: Card, boardId: string) => JSX.Element;
export type BrowserRenderer = (props: {card: Accessor<Card>; active: Accessor<boolean>; onNavigate: (url: string) => void}) => JSX.Element;
type Placement = {x: number; y: number; width?: number; height?: number};
export function Whiteboard(props: {board: Board; readonly?: boolean; conversation?: ConversationRenderer; browser?: BrowserRenderer; previewSource?: (code: string) => string;
  initialViewport?: Viewport; onViewportChange?: (viewport: Viewport) => void;
  onPatch?: (id: string, patch: CardPatch) => Promise<void>; onDelete?: (id: string) => void;
  report?: (error: unknown) => void; onAdd?: (kind: Card['kind'], position: Placement, url?: string) => void;
  onImage?: (file: File, position: Placement) => void; onRename?: (title: string) => void; status?: string}) {
  const [placing, setPlacing] = createSignal<'conversation' | 'browser'>();
  const [placement, setPlacement] = createSignal<Placement>();
  const [expanded, setExpanded] = createSignal<string>();
  const expandedCard = () => props.board.cards.find(card => card.id === expanded());
  const expandedAsset = () => props.board.assets.find(asset => asset.id === expandedCard()?.assetId);
  const initialViewport = props.initialViewport || defaultViewport();
  const [zoom, setZoom] = createSignal(initialViewport.zoom);
  const [pan, setPan] = createSignal(initialViewport.pan);
  const saveViewport = () => props.onViewportChange?.({pan: pan(), zoom: zoom()});
  createEffect(saveViewport);
  let cancelPan: (() => void) | undefined;
  onCleanup(() => {cancelPan?.(); saveViewport();});
  let viewport!: HTMLDivElement;
  let imageTrigger: HTMLButtonElement | null = null;
  let upload!: HTMLInputElement;
  let menu!: HTMLDivElement;
  let imagePosition: {x: number; y: number} | undefined;
  const [menuPosition, setMenuPosition] = createSignal({x: 0, y: 0});
  const worldPoint = (event: MouseEvent) => {const r = viewport.getBoundingClientRect(); return {x: (event.clientX - r.left - pan().x) / zoom(), y: (event.clientY - r.top - pan().y) / zoom()};};
  const center = () => ({x: (viewport.clientWidth / 2 - pan().x) / zoom() - 170, y: (viewport.clientHeight / 2 - pan().y) / zoom() - 140});
  function zoomTo(next: number, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
    next = Math.max(.25, Math.min(2, next));
    const factor = next / zoom();
    batch(() => {setPan({x: x - (x - pan().x) * factor, y: y - (y - pan().y) * factor}); setZoom(next);});
  }
  function panStart(event: PointerEvent) {
    if (event.button !== 0) return;
    if (placing()) {
      event.preventDefault();
      const start = worldPoint(event);
      setPlacement({...start, width: 520, height: 480});
      cancelPan = pointerDrag(event, {target: viewport, cursor: 'nwse-resize', move: next => {
        const end = worldPoint(next);
        setPlacement({x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
          width: Math.max(320, Math.min(2400, Math.abs(end.x - start.x))), height: Math.max(240, Math.min(2400, Math.abs(end.y - start.y)))});
      }, finish: commit => {
        if (commit) props.onAdd?.(placing()!, placement()!);
        setPlacing(undefined); setPlacement(undefined);
      }});
      return;
    }
    if ((event.target as HTMLElement).closest('.wb-card')) return;
    cancelPan?.();
    const origin = pan(), x = event.clientX, y = event.clientY;
    const target = event.currentTarget as HTMLElement;
    const move = (e: PointerEvent) => setPan({x: origin.x + e.clientX - x, y: origin.y + e.clientY - y});
    const clear = () => {target.removeEventListener('pointermove', begin); window.removeEventListener('pointerup', clear); window.removeEventListener('pointercancel', clear);};
    const begin = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - x, e.clientY - y) < 4) return;
      clear(); move(e);
      cancelPan = pointerDrag(e, {cursor: 'grabbing', move, finish: commit => {if (!commit) setPan(origin);}});
    };
    target.addEventListener('pointermove', begin); window.addEventListener('pointerup', clear); window.addEventListener('pointercancel', clear);
    cancelPan = clear;
  }

  const browserPlacement = {
    drag(event: PointerEvent, url: string) {
      if (props.readonly || !props.browser || !browserLink(url)) return;
      cancelPan?.();
      let moved = false;
      let last = event;
      const inside = () => {const r = viewport.getBoundingClientRect(); return last.clientX >= r.left && last.clientX < r.right && last.clientY >= r.top && last.clientY < r.bottom;};
      cancelPan = pointerDrag(event, {target: viewport, cursor: 'grabbing', move: next => {
        last = next;
        moved ||= Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) >= 4;
        setPlacement(moved && inside() ? {...worldPoint(next), width: 520, height: 480} : undefined);
      }, finish: commit => {
        if (commit && moved && inside()) props.onAdd?.('browser', {...worldPoint(last), width: 520, height: 480}, url);
        setPlacement(undefined);
      }});
    },
  };

  function exportBoard() {
    const url = URL.createObjectURL(new Blob([serializeBoard(props.board)], {type: 'application/json'}));
    const link = document.createElement('a'); link.href = url; link.download = 'whiteboard.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <BrowserPlacementContext.Provider value={!props.readonly && props.browser ? browserPlacement : undefined}><section class="wb" aria-label="Whiteboard" data-save-state={props.status}>
    <header class="wb-toolbar" inert={!!expandedAsset()}>
      <div class="wb-identity">
        <Show when={!props.readonly} fallback={<strong>{props.board.title}</strong>}><input aria-label="Whiteboard title" value={props.board.title} maxLength={100}
          onChange={event => { const title = event.currentTarget.value.trim(); if (title) props.onRename?.(title); else event.currentTarget.value = props.board.title; }}/></Show></div>
      <Show when={!props.readonly}><input class="wb-file" ref={upload} type="file" accept="image/png,image/jpeg,image/gif,image/webp" aria-label="Upload image" onChange={event => {
        const file = event.currentTarget.files?.[0]; if (file) props.onImage?.(file, imagePosition || center()); event.currentTarget.value = '';
      }}/></Show>
      <div class="wb-toolbar-end"><div class="wb-zoom" role="group" aria-label="Canvas zoom"><button aria-label="Zoom out" onClick={() => zoomTo(zoom() / 1.2)}>−</button><button aria-label="Reset view" onClick={() => batch(() => {setZoom(1); setPan({x: 0, y: 0});})}>{Math.round(zoom() * 100)}%</button><button aria-label="Zoom in" onClick={() => zoomTo(zoom() * 1.2)}>＋</button></div><Show when={props.readonly || (props.status && props.status !== 'Saved locally')}><span class="wb-status" role="status">{props.readonly ? 'Read only' : props.status}</span></Show><button onClick={exportBoard}>Export</button></div>
    </header>
    <div ref={viewport} class="wb-viewport" tabindex="-1" classList={{'wb-placing': !!placing()}} onKeyDown={event => {
        if (!placing()) return;
        if (event.key === 'Escape') {setPlacing(undefined); setPlacement(undefined);}
        if (event.key === 'Enter') {props.onAdd?.(placing()!, {...menuPosition(), width: 520, height: 480}); setPlacing(undefined);}
      }} inert={!!expandedAsset()} style={{"--wb-dot-radius": `${zoom()}px`, "background-position": `${pan().x}px ${pan().y}px`, "background-size": `${22 * zoom()}px ${22 * zoom()}px`}} on:pointerdown={panStart}
      onDblClick={event => {if (!props.readonly && !placing() && !(event.target as HTMLElement).closest('.wb-card')) props.onAdd?.('markdown', worldPoint(event));}}
      onContextMenu={event => {
        if (props.readonly || (event.target as HTMLElement).closest('.wb-card')) return;
        event.preventDefault(); setMenuPosition(worldPoint(event));
        menu.showPopover();
        const bounds = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - bounds.width))}px`;
        menu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - bounds.height))}px`;
        menu.querySelector('button')?.focus();
      }}
      on:wheel={event => {
        const conversation = (event.target as HTMLElement).closest('.wb-conversation-card');
        if (!event.ctrlKey && !event.metaKey && conversation?.getAttribute('data-active') === 'true' && (event.target as HTMLElement).closest('.wb-conversation-content')) return;
        const content = !conversation && (event.target as HTMLElement).closest('.wb-card-content');
        if (!event.ctrlKey && !event.metaKey && content && content.scrollHeight > content.clientHeight) return;
        event.preventDefault(); const rect = viewport.getBoundingClientRect();
        if (event.ctrlKey || event.metaKey) zoomTo(zoom() * Math.exp(-event.deltaY * .01), event.clientX - rect.left, event.clientY - rect.top);
        else setPan({x: pan().x - event.deltaX, y: pan().y - event.deltaY});
      }} onDragOver={event => {if (!props.readonly && event.dataTransfer?.types.includes('Files')) event.preventDefault();}}
      onDrop={event => {
        if (props.readonly) return; event.preventDefault(); const rect = viewport.getBoundingClientRect();
        const file = event.dataTransfer?.files[0]; if (file) props.onImage?.(file, {x: (event.clientX - rect.left - pan().x) / zoom(), y: (event.clientY - rect.top - pan().y) / zoom()});
      }}>
      <Show when={!props.board.cards.length}><div class="wb-welcome"><span>ROOM FOR YOUR NEXT IDEA</span><h1>Start anywhere.</h1><p>Double-click to write a thought. Right-click to add a card, or drop an image anywhere.</p></div></Show>
      <Show when={placing()}><div class="wb-placement-hint" role="status">Drag to size your {placing() === 'browser' ? 'browser' : 'conversation'} · Enter for default size · Escape to cancel</div></Show>
      <div class="wb-world" style={{transform: `translate(${pan().x}px, ${pan().y}px) scale(${zoom()})`}}>
        <For each={props.board.cards.map(card => card.id)}>{id => <BoardCard card={props.board.cards.find(card => card.id === id)!} board={props.board} zoom={zoom()} readonly={props.readonly} conversation={props.conversation} browser={props.browser} previewSource={props.previewSource}
          onExpand={() => {imageTrigger = viewport.querySelector(`[data-card-id="${id}"] [aria-label="Expand image"]`); setExpanded(id);}} onPatch={patch => props.onPatch!(id, patch)} onDelete={() => props.onDelete?.(id)} report={props.report}/>}</For>
        <Show when={placement()}>{rect => <div class="wb-placement" style={{left: `${rect().x}px`, top: `${rect().y}px`, width: `${rect().width}px`, height: `${rect().height}px`}}/>}</Show>
      </div>
    </div>
    <Show when={!props.readonly}><div ref={menu} popover="auto" class="wb-context-menu" role="menu" aria-label="Add a card" onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault(); const items = [...menu.querySelectorAll('button')];
      const current = items.indexOf(menu.getRootNode() instanceof ShadowRoot ? (menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement : document.activeElement as HTMLButtonElement);
      items[(current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }}>
      <button role="menuitem" onClick={() => {menu.hidePopover(); props.onAdd?.('markdown', menuPosition());}}>Markdown card</button>
      <button role="menuitem" onClick={() => {menu.hidePopover(); imagePosition = menuPosition(); upload.click();}}>Image card</button>
      <button role="menuitem" onClick={() => {menu.hidePopover(); props.onAdd?.('code', menuPosition());}}>Code card</button>
      <Show when={props.browser}><button role="menuitem" onClick={() => {menu.hidePopover(); setPlacing('browser'); viewport.focus();}}>New browser</button></Show>
      <Show when={props.conversation}><button role="menuitem" onClick={() => {menu.hidePopover(); setPlacing('conversation'); viewport.focus();}}>New conversation</button></Show>
    </div></Show>
    <Show when={expandedAsset()}>{asset => <ImageViewer src={asset().data} alt={expandedCard()?.content || asset().name} onClose={() => {setExpanded(undefined); queueMicrotask(() => imageTrigger?.focus({preventScroll: true}));}}/>}</Show>
  </section></BrowserPlacementContext.Provider>;
}

export function WhiteboardEditor(props: {id: string; repository: Repository; conversation?: ConversationRenderer; browser?: BrowserRenderer; previewSource?: (code: string) => string}) {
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
    void change({type: 'putCard', id: props.id, card: {id: crypto.randomUUID(), kind, width: 340, height: 300, ...position, ...(kind === 'conversation' ? {sessionId: crypto.randomUUID()} : {}),
      content: kind === 'code' ? sampleCode : kind === 'browser' ? url || 'about:blank' : ''}}).catch(() => {});
  }
  async function image(file: File, position: {x: number; y: number}) {
    try {
      if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type) || file.size > 5_000_000) throw new Error('Choose a PNG, JPEG, GIF or WebP image under 5 MB.');
      const data = await new Promise<string>((resolve, reject) => {const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file);});
      const asset = {id: crypto.randomUUID(), name: file.name.slice(0, 300), data};
      await change({type: 'putCard', id: props.id, asset, card: {id: crypto.randomUUID(), kind: 'image', ...position, width: 340, height: 300, content: file.name, assetId: asset.id}});
    } catch (cause) { report(cause); }
  }
  return <><Show when={board()} fallback={<div class="wb-missing">{storageError() || 'This whiteboard could not be found.'}<Show when={storageError()}><button onClick={() => {void props.repository.refresh().catch(report);}}>Retry storage connection</button></Show></div>}>{value =>
    <Whiteboard board={value()} conversation={props.conversation} browser={props.browser} initialViewport={viewportStore.read(props.id)} onViewportChange={view => viewportStore.write(props.id, view)} previewSource={props.previewSource} onAdd={add} onImage={image} report={report} status={error() || storageError() ? 'Not saved' : pending() ? 'Saving…' : 'Saved locally'}
      onRename={title => {void change({type: 'rename', id: props.id, title}).catch(() => {});}}
      onPatch={(cardId, patch) => change({type: 'patchCard', id: props.id, cardId, patch})}
      onDelete={cardId => {void change({type: 'removeCard', id: props.id, cardId}).catch(() => {});}}/>
  }</Show><Show when={error() || (board() && storageError())}><div class="wb-error" role="alert">{error() || storageError()} <button onClick={() => {setError(''); if (storageError()) void props.repository.refresh().catch(report);}}>{storageError() ? 'Retry' : 'Dismiss'}</button></div></Show></>;
}
