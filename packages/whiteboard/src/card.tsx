import type {IntegrationCardFrame, IntegrationCardRenderer} from '../../integrations/src/ui';
import type {PlacedCard} from '../../integrations/src/card-drag';
import {CardFrame} from './card-frame';
import {MindmapGraphic} from './mindmap-graphic';
import {layoutMindmap, parseMindmap} from './mindmap';
import {WhiteboardLinkContext} from './link-menu';
import {Widget} from './widget';
import {FileImage} from './file-image';
import {LinkCardView} from './link-view';
import {PdfView} from './pdf-view';
import type {FileRangeReader, FileResolver, FileUrlResolver} from './files';
import type {AppRenderer, BrowserRenderer, ConversationRenderer} from './editor';
import type {Rect} from './selection';
import {pointerDrag} from './pointer-drag';
import type {JSX} from 'solid-js';
import {Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, useContext} from 'solid-js';
import type {MarkdownControls} from './markdown-insert';
import type {ImageDrag} from './markdown-image-view';
import {RichMarkdown} from './rich-markdown';
import {Markdown} from './markdown';
import {AUTO_MIN_WIDTH, resizeCard, type Board, type Card} from './model';

export type CardPatch = Partial<Pick<Card, 'x' | 'y' | 'width' | 'height' | 'content' | 'autoSize'>>;
export function BoardCard(props: {card: Card; board: Board; resolveFile?: FileResolver; readFileRange?: FileRangeReader; fileUrl?: FileUrlResolver; onMarkdownImages?: (files: File[]) => void; zoom: number; readonly?: boolean; conversation?: ConversationRenderer; browser?: BrowserRenderer; integration?: IntegrationCardRenderer; app?: AppRenderer; appIcon?: (url: string) => JSX.Element; manageApp?: (url: string) => void; previewSource?: (code: string) => string;
  fullscreen?: boolean; obscured?: boolean; onFullscreen?: () => void; onExitFullscreen?: () => void; onCenter?: () => void;
  onMarkdownImageDrag?: ImageDrag;
  onMarkdownReady?: (controls: MarkdownControls | undefined) => void;
  selected?: boolean; grouped?: boolean; onSelect?: (extend: boolean) => void;
  onMove?: (event: PointerEvent, origin: {x: number; y: number}) => void; onBounds?: (rect: Rect) => void;
  onPatch?: (patch: CardPatch) => Promise<void>; onDelete?: () => void; onExpand?: () => void; report?: (error: unknown) => void;
  onPlace?: (card: PlacedCard) => void; linkLoading?: boolean}) {
  const [appName, setAppName] = createSignal('');
  let article!: HTMLElement;
  let previousActive = {browser: false, conversation: false};
  let wasFullscreen = false;
  // Track only `fullscreen`: card updates (e.g. a pane saving its URL) must not re-run this.
  // A re-run would stack a fresh overlay popover above the already-open card, dimming it and
  // blocking input.
  createEffect(on(() => !!props.fullscreen, fullscreen => {
    if (fullscreen) {
      previousActive = untrack(() => ({browser: browserActive(), conversation: conversationActive()}));
      wasFullscreen = true;
      const board = article.closest<HTMLElement>('.wb')!;
      const overlay = document.createElement('div');
      overlay.className = 'wb-fullscreen-overlay';
      overlay.setAttribute('popover', 'manual');
      overlay.setAttribute('aria-hidden', 'true');
      board.append(overlay);
      overlay.showPopover();
      const updateBounds = () => {
        const rect = board.getBoundingClientRect();
        Object.assign(overlay.style, {left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`});
        for (const [key, value] of Object.entries({left: rect.left, top: rect.top, width: rect.width, height: rect.height})) article.style.setProperty(`--wb-fullscreen-${key}`, `${value}px`);
      };
      updateBounds();
      const observer = new ResizeObserver(updateBounds);
      observer.observe(board);
      window.addEventListener('resize', updateBounds);
      onCleanup(() => {
        observer.disconnect(); window.removeEventListener('resize', updateBounds);
        overlay.hidePopover(); overlay.remove();
        for (const key of ['left', 'top', 'width', 'height']) article.style.removeProperty(`--wb-fullscreen-${key}`);
      });
      article.showPopover();
      setConversationActive(props.card.kind === 'conversation');
      setBrowserActive(props.card.kind === 'browser');
      article.querySelector<HTMLButtonElement>('[aria-label="Close fullscreen"]')?.focus({preventScroll: true});
    } else if (wasFullscreen) {
      if (article.matches(':popover-open')) article.hidePopover();
      setBrowserActive(previousActive.browser);
      setConversationActive(previousActive.conversation);
      article.querySelector<HTMLButtonElement>('[aria-label="Fullscreen pane"]')?.focus({preventScroll: true});
      wasFullscreen = false;
    }
  }));
  const links = useContext(WhiteboardLinkContext);
  const previewLink = (event: MessageEvent) => {
    const frame = article.querySelector('iframe');
    const data = event.data;
    if (frame && event.source === frame.contentWindow && data?.type === 'hydra-whiteboard-command') {
      if (typeof data.held === 'boolean') window.dispatchEvent(new CustomEvent('hydra-command-state', {detail: data.held}));
      return;
    }
    if (!frame || event.source !== frame.contentWindow || data?.type !== 'hydra-whiteboard-link' ||
        typeof data.url !== 'string' || !Number.isFinite(data.x) || !Number.isFinite(data.y)) return;
    if (data.x < 0 || data.y < 0 || data.x > frame.clientWidth || data.y > frame.clientHeight) return;
    const rect = frame.getBoundingClientRect();
    links?.open(data.url, {x: rect.left + data.x * props.zoom, y: rect.top + data.y * props.zoom}, frame);
  };
  onMount(() => window.addEventListener('message', previewLink));
  onCleanup(() => window.removeEventListener('message', previewLink));
  let activateMarkdown: ((x: number, y: number) => void) | undefined;
  const [browserActive, setBrowserActive] = createSignal(false);
  const [conversationActive, setConversationActive] = createSignal(false);
  const [textActive, setTextActive] = createSignal(false);
  const [imageRatio, setImageRatio] = createSignal(props.card.width / props.card.height);
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [geometry, setGeometry] = createSignal<CardPatch>();
  // Content-sized integration cards (IntegrationCardFrameProps.fitContent).
  const [fitted, setFitted] = createSignal<number>();
  const IntegrationFrame: IntegrationCardFrame = frameProps => <CardFrame {...frameProps} readonly={props.readonly} fullscreen={props.fullscreen}
    onContentHeight={height => setFitted(height + (article ? article.offsetHeight - article.clientHeight : 0))}
    onFullscreen={props.onFullscreen} onExitFullscreen={props.onExitFullscreen} onDelete={props.onDelete}/>;
  let cancelDrag: (() => void) | undefined;
  onCleanup(() => cancelDrag?.());
  const ownsLinkMenu = (target: EventTarget | null) => target instanceof HTMLElement && target.closest<HTMLElement>('.wb-link-menu')?.dataset.sourceCard === props.card.id;
  const deactivateOutside = (event: PointerEvent) => {if (!event.composedPath().includes(article) && !ownsLinkMenu(event.composedPath()[0])) {setConversationActive(false); setBrowserActive(false);}};
  onMount(() => document.addEventListener('pointerdown', deactivateOutside, true));
  onCleanup(() => document.removeEventListener('pointerdown', deactivateOutside, true));
  const card = () => ({...props.card, ...geometry()});
  const autoSize = () => card().kind === 'markdown' && !!card().autoSize && !editing();
  // Auto-size notes fit their text: at least AUTO_MIN_WIDTH wide, at most their saved width (wrapping
  // beyond it), and as tall as their content. A manual resize fixes the note at its chosen size.
  const [natural, setNatural] = createSignal<{width: number; height: number}>();
  const resized = (size: {width: number; height: number}): CardPatch => props.card.autoSize ? {...size, autoSize: false} : size;
  onMount(() => {
    const observer = new ResizeObserver(() => {if (autoSize()) setNatural({width: article.offsetWidth, height: article.offsetHeight});});
    observer.observe(article);
    onCleanup(() => observer.disconnect());
  });
  // The fitted height is saved with content so other views and agents see the grown note.
  const fittedHeight = (): CardPatch => {
    const height = natural()?.height;
    return autoSize() && height && Math.abs(height - props.card.height) >= 1 ? {height: resizeCard('markdown', 0, height).height} : {};
  };
  const resolveMarkdownImage = async (assetId: string) => {
    const asset = props.board.assets.find(asset => asset.id === assetId);
    try {return asset?.data || (asset && await props.resolveFile?.(asset.id)) || undefined;}
    catch {return undefined;}
  };
  const displaySize = createMemo(() => {
    const current = card();
    if (current.kind === 'mindmap') return layoutMindmap(parseMindmap(current.content));
    if (current.kind === 'integration' && fitted() && !props.fullscreen) return {width: current.width, height: fitted()!};
    if (autoSize() && natural()) return natural()!;
    if (props.card.kind !== 'image' || editing()) return {width: current.width, height: current.height};
    const width = Math.min(current.width, current.height * imageRatio());
    return {width, height: width / imageRatio()};
  });
  createEffect(() => props.onBounds?.({...card(), ...displaySize()}));
  function gesture(event: PointerEvent, resize = false, origin = {x: event.clientX, y: event.clientY}) {
    if (props.fullscreen || props.readonly || (event.type === 'pointerdown' ? event.button !== 0 : !(event.buttons & 1))) return;
    event.preventDefault(); event.stopPropagation();
    cancelDrag?.();
    if (!resize && props.onMove) {props.onMove(event, origin); return;}
    const start = {...props.card, ...displaySize()}, x = origin.x, y = origin.y;
    const move = (e: PointerEvent) => {
      const dx = (e.clientX - x) / props.zoom, dy = (e.clientY - y) / props.zoom;
      setGeometry(resize ? resized(resizeCard(props.card.kind, start.width + dx, start.height + dy))
        : {x: start.x + dx, y: start.y + dy});
    };
    const end = async (commit: boolean) => {
      try { if (commit && geometry()) await props.onPatch?.(geometry()!); }
      catch (error) { props.report?.(error); }
      finally { setGeometry(undefined); }
    };
    move(event);
    cancelDrag = pointerDrag(event, {target: article, cursor: resize ? 'nwse-resize' : 'grabbing', move, finish: end});
  }
  let lastBrowserClick: {time: number; x: number; y: number} | undefined;
  function startDrag(event: PointerEvent) {
    const target = event.target as HTMLElement;
    // Idle browser addresses share the card's click-versus-drag threshold.
    const dragInput = target.closest<HTMLInputElement>('input[data-card-drag-input="true"]');
    const integrationDrag = target.closest('.wb-card-frame-drag');
    if (props.fullscreen || props.readonly || event.button !== 0 || (!dragInput && target.closest('a,button,textarea,input')) ||
      (!dragInput && target.closest('.wb-browser-content')) || target.closest('.wb-conversation-content') || (!integrationDrag && target.closest('.wb-integration-content')) || (textActive() && target.closest('.wb-rich-host')) || target.closest('.wb-card-editor')) return;
    event.preventDefault(); event.stopPropagation(); cancelDrag?.();
    props.onSelect?.(event.shiftKey);
    const origin = {x: event.clientX, y: event.clientY};
    if (dragInput || target.closest('.wb-browser-drag') || integrationDrag) {
      // Shield immediately: native browser surfaces can otherwise swallow the
      // first move before the pointer has crossed the drag threshold.
      cancelDrag = pointerDrag(event, {target: article, cursor: 'grabbing', move: next => {
        if (Math.hypot(next.clientX - origin.x, next.clientY - origin.y) < 4) return;
        cancelDrag?.();
        gesture(next, false, origin);
      }, finish: commit => {
        if (commit && !event.shiftKey) dragInput?.focus({preventScroll: true});
        // The native-surface shield consumes click/dblclick events. Recognize
        // two stationary handle clicks here while retaining immediate shielding.
        if (!dragInput && commit && !event.shiftKey) {
          const previous = lastBrowserClick;
          lastBrowserClick = {time: event.timeStamp, ...origin};
          if (previous && event.timeStamp - previous.time < 500 && Math.hypot(origin.x - previous.x, origin.y - previous.y) < 4) {
            lastBrowserClick = undefined; props.onCenter?.();
          }
        } else lastBrowserClick = undefined;
      }});
      return;
    }
    const clear = () => {
      article.removeEventListener('pointermove', move); article.removeEventListener('pointerup', up);
      article.removeEventListener('pointercancel', clear);
      if (article.hasPointerCapture(event.pointerId)) article.releasePointerCapture(event.pointerId);
    };
    const move = (next: PointerEvent) => {
      if (Math.hypot(next.clientX - origin.x, next.clientY - origin.y) < 4) return;
      clear(); gesture(next, false, origin);
    };
    const up = (next: PointerEvent) => {
      clear();
      if (event.shiftKey) {article.focus({preventScroll: true}); return;}
      if (target.closest('.wb-rich-host')) activateMarkdown?.(next.clientX, next.clientY);
      else article.focus({preventScroll: true});
    };
    article.setPointerCapture(event.pointerId);
    article.addEventListener('pointermove', move); article.addEventListener('pointerup', up); article.addEventListener('pointercancel', clear);
    cancelDrag = clear;
  }
  async function save() {
    setSaving(true);
    try { await props.onPatch?.({content: draft()}); setEditing(false); }
    catch (error) { props.report?.(error); }
    finally { setSaving(false); }
  }
  return <article ref={article} popover={props.fullscreen ? "manual" : undefined} inert={props.obscured} class="wb-card" classList={{'wb-fullscreen': !!props.fullscreen, 'wb-app-card': props.card.kind === 'app', 'wb-integration-card': props.card.kind === 'integration', 'wb-pdf-card': props.card.kind === 'pdf', 'wb-mindmap-card': props.card.kind === 'mindmap', 'wb-selected': !!props.selected, 'wb-grouped-card': !!props.grouped, 'wb-browser-card': props.card.kind === 'browser', 'wb-link-card': props.card.kind === 'link', 'wb-conversation-card': props.card.kind === 'conversation', 'wb-text-active': textActive(), 'wb-markdown-card': props.card.kind === 'markdown', 'wb-auto-size': autoSize(), 'wb-readonly': !!props.readonly, 'wb-image-card': props.card.kind === 'image' && !editing()}} tabindex={props.readonly ? undefined : 0}
    data-active={conversationActive() || browserActive()} on:pointerdown={startDrag}
    onDblClick={event => {
      const target = (article.getRootNode() as Document | ShadowRoot).elementFromPoint(event.clientX, event.clientY);
      if (target?.closest('.wb-card-top,.wb-card-frame-drag') && !target.closest('button,input')) {event.stopPropagation(); props.onCenter?.();}
    }}
    on:focusin={event => {if ((event.target as HTMLElement).closest('.wb-conversation-content')) setConversationActive(true); if ((event.target as HTMLElement).closest('.wb-rich-host')) setTextActive(true);}}
    on:focusout={event => {if (ownsLinkMenu(event.relatedTarget)) return; if (!article.contains(event.relatedTarget as Node | null)) setConversationActive(false); if (!article.contains(event.relatedTarget as Node | null) || !(event.relatedTarget as HTMLElement | null)?.closest('.wb-rich-host')) setTextActive(false);}}
    onKeyDown={event => {
      if (props.fullscreen) {if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); props.onExitFullscreen?.();} return;}
      if (props.readonly) return;
      if (event.key === 'Escape' && browserActive()) {event.preventDefault(); event.stopPropagation(); setBrowserActive(false); article.focus({preventScroll: true}); return;}
      if (event.key === 'Escape' && conversationActive()) {event.preventDefault(); event.stopPropagation(); setConversationActive(false); article.focus({preventScroll: true}); return;}
      if ((event.key === 'Backspace' || event.key === 'Delete') && !editing() && !textActive() && !conversationActive() && !browserActive() &&
        !(event.target as HTMLElement).closest('input,textarea,select,[contenteditable],iframe,.wb-conversation-content')) {
        event.preventDefault(); event.stopPropagation(); props.onDelete?.(); return;
      }
      if (event.target !== article) return;
      if (event.key === 'Enter' && props.card.kind === 'browser') {setBrowserActive(true); return;}
      if (event.key === 'Enter' && props.card.kind === 'conversation' && props.card.sessionId && props.conversation) {setConversationActive(true); article.querySelector<HTMLElement>('.wb-conversation-content')?.focus(); return;}
      const directions: Record<string, [number, number]> = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
      const direction = directions[event.key]; if (!direction) return;
      event.preventDefault(); const step = event.shiftKey ? 50 : 10;
      props.onPatch?.({x: props.card.x + direction[0] * step, y: props.card.y + direction[1] * step}).catch(props.report);
    }} data-card-id={props.card.id} style={{left: `${card().x}px`, top: `${card().y}px`, width: autoSize() ? undefined : `${displaySize().width}px`, height: autoSize() ? undefined : `${displaySize().height}px`, '--wb-max-width': `${Math.max(AUTO_MIN_WIDTH, card().width)}px`}}>
    <Show when={props.card.kind !== 'integration' && (!props.readonly || props.card.kind === 'image')}><div class="wb-card-top" aria-label="Drag card">
      <Show when={props.card.kind === 'browser'}><span class="wb-browser-drag" title="Drag browser"/></Show>
      <div class="wb-card-controls" role="group" aria-label="Card controls">
        <Show when={props.card.kind === 'app' && !props.readonly && props.manageApp}><button aria-label="Manage app" title="Manage app" onClick={() => props.manageApp?.(props.card.content)}>Manage</button></Show>
        <Show when={props.fullscreen}><button aria-label="Close fullscreen" onClick={props.onExitFullscreen}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg><span>Close</span></button></Show>
        <Show when={!props.fullscreen && !props.readonly && (props.card.kind === 'conversation' || props.card.kind === 'browser' || props.card.kind === 'integration' || props.card.kind === 'app' || props.card.kind === 'pdf')}><button aria-label="Fullscreen pane" title="Fullscreen pane" onClick={props.onFullscreen}>⛶</button></Show>
        <Show when={props.card.kind === 'image'}><button aria-label="Expand image" onClick={props.onExpand}>⛶</button></Show>
        <Show when={!props.readonly && !props.fullscreen}><Show when={props.card.kind === 'code'}><button aria-label={`Edit ${props.card.kind} card`} onClick={() => {setDraft(props.card.content); setEditing(true);}}>Edit</button></Show>
        <button aria-label="Delete card" onClick={props.onDelete}>×</button></Show>
      </div>
    </div></Show>
    <Show when={props.card.kind === 'conversation'}><span class="wb-conversation-label" title={props.card.content || 'Conversation'}>{props.card.content || 'Conversation'}</span></Show>
    <Show when={props.card.kind === 'app'}><span class="wb-conversation-label" title={appName()}>{props.appIcon?.(props.card.content)}{appName() || 'App'}</span></Show>
    <div class="wb-card-content">
      <Show when={props.card.kind === 'integration'}><div class="wb-integration-content">
        <Show when={props.integration} fallback={<p>Open this board in Hydra to view this integration.</p>}>{untrack(() => props.integration?.({card: () => props.card, readonly: props.readonly, save: content => props.onPatch?.({content}) || Promise.resolve(), place: props.onPlace && (async card => props.onPlace!(card)), Frame: IntegrationFrame}))}</Show>
      </div></Show>
      <Show when={props.card.kind === 'app'}><Show when={!props.readonly && props.app} fallback={<div class="wb-conversation-placeholder">Open this app card in its Hydra profile.</div>}><div class="wb-app-content">{untrack(() => props.app?.({cardId: props.card.id, get url() {return props.card.content;}, onName: setAppName, onNavigate: content => {if (content !== props.card.content) void props.onPatch?.({content}).catch(props.report);}}))}</div></Show></Show>
      <Show when={props.card.kind === 'browser'}>
        <Show when={!props.readonly && props.browser} fallback={<div class="wb-conversation-placeholder"><strong>Browser</strong><p>{props.card.content}</p><p>Open this board in Hydra to browse.</p></div>}>
          <div class="wb-browser-content">{untrack(() => props.browser?.({card: () => props.card, active: browserActive,
            onNavigate: content => {void props.onPatch?.({content}).catch(props.report);}}))}</div>
        </Show>
      </Show>
      <Show when={props.card.kind === 'conversation'}>
        <Show when={!props.readonly && props.conversation && props.card.sessionId} fallback={<div class="wb-conversation-placeholder"><strong>{props.card.content || 'Agent conversation'}</strong><p>This conversation is available in its original local whiteboard.</p></div>}>
          <div class="wb-conversation-content" tabindex="0">{untrack(() => props.conversation?.(props.card, props.board.id))}</div>
        </Show>
      </Show>
      <Show when={editing()} fallback={<>
        <Show when={props.card.kind === 'mindmap'}><MindmapGraphic content={props.card.content} readonly={props.readonly} onDeleteRoot={props.onDelete}
          onDragStart={(event, origin) => {props.onSelect?.(false); gesture(event, false, origin);}} onChange={async tree => {
          const before = layoutMindmap(parseMindmap(props.card.content)), after = layoutMindmap(tree);
          await props.onPatch?.({content: JSON.stringify(tree), x: props.card.x + (before.width - after.width) / 2, y: props.card.y + (before.height - after.height) / 2}).catch(props.report);
        }}/></Show>
        <Show when={props.card.kind === 'markdown'}><Show when={!props.readonly} fallback={<Markdown text={props.card.content} resolveImage={resolveMarkdownImage}/>}><RichMarkdown onImageDrag={props.onMarkdownImageDrag} onError={props.report} resolveImage={resolveMarkdownImage} onImages={props.onMarkdownImages} onReady={controls => {activateMarkdown = controls?.activate; props.onMarkdownReady?.(controls);}} text={props.card.content} onChange={content => props.onPatch?.({content, ...fittedHeight()})}/></Show></Show>
        <Show when={props.card.kind === 'image'}><FileImage asset={props.board.assets.find(asset => asset.id === props.card.assetId)} resolveFile={props.resolveFile} alt={props.card.content} onRatio={setImageRatio}/></Show>
        {/* Keyed on the asset: replacing the file remounts the reader, and a stale reader never saves into the new document. */}
        <Show when={props.card.kind === 'pdf' && props.card.assetId} keyed>{assetId => <PdfView asset={props.board.assets.find(asset => asset.id === assetId)} readRange={props.readFileRange} fileUrl={props.fileUrl}
          initial={props.card.content} zoom={props.fullscreen ? 1 : props.zoom} readonly={props.readonly} report={props.report}
          onPosition={content => assetId === props.card?.assetId ? props.onPatch?.({content}) : undefined}/>}</Show>
        <Show when={props.card.kind === 'link'}><LinkCardView card={props.card} asset={props.board.assets.find(asset => asset.id === props.card.assetId)} resolveFile={props.resolveFile} loading={props.linkLoading}/></Show>
        <Show when={props.card.kind === 'code'}><Widget card={props.card} board={props.board} resolveFile={props.resolveFile} previewSource={props.previewSource}/></Show>
      </>}>
        <form class="wb-card-editor" onSubmit={event => {event.preventDefault(); void save();}}>
          <label>{props.card.kind === 'image' ? 'Alternative text' : props.card.kind === 'code' ? 'HTML, CSS and JavaScript' : 'Markdown'}
            <textarea autofocus spellcheck={props.card.kind !== 'code'} value={draft()} onInput={event => setDraft(event.currentTarget.value)} maxLength={200000}/>
          </label>
          <div><button type="submit" disabled={saving()}>{saving() ? 'Saving…' : props.card.kind === 'code' ? 'Save & run' : 'Save'}</button><button type="button" disabled={saving()} onClick={() => setEditing(false)}>Cancel</button></div>
        </form>
      </Show>
    </div>
    <Show when={!props.readonly && !props.fullscreen && props.card.kind !== 'mindmap'}><button class="wb-resize" aria-label="Resize card" on:pointerdown={event => gesture(event, true)}
      onKeyDown={event => {
        if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault(); props.onPatch?.(resized(resizeCard(props.card.kind, (autoSize() ? displaySize().width : props.card.width) + (event.key === 'ArrowRight' ? 20 : event.key === 'ArrowLeft' ? -20 : 0),
          (autoSize() ? displaySize().height : props.card.height) + (event.key === 'ArrowDown' ? 20 : event.key === 'ArrowUp' ? -20 : 0)))).catch(props.report);
      }}>◢</button></Show>
  </article>;
}
