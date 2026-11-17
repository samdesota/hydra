import {For, Show, createEffect, createResource, createSignal, createUniqueId, onCleanup, onMount} from 'solid-js';
import {Icon, type IconName} from '../../browser/ui/design-system/icons';
import type {IntegrationCardFrame, IntegrationHost} from '../../integrations/src/ui';
import {BookFrame} from './frame';
import {HighlightList, highlightCardItem, jumpRequest, setJumpRequest} from './highlights';
import {isLibraryUrl, libraryUrl, passageCardSize, passageContent, type Highlight, type HighlightDraft, type Location} from './model';
import {deleteHighlight, getBook, listHighlights, onHighlightsChanged, saveHighlight, saveProgress} from './storage';

function Tool(props: {label: string; icon: IconName; onClick: () => void; disabled?: boolean; expanded?: boolean; reverse?: boolean; ref?: (element: HTMLButtonElement) => void}) {
  const id = createUniqueId();
  return <span class="epub-tool"><button ref={element => props.ref?.(element)} aria-label={props.label} aria-describedby={id} aria-expanded={props.expanded} disabled={props.disabled} onClick={props.onClick}>
    <Icon name={props.icon} size={18} class={props.reverse ? 'epub-reverse' : ''}/>
  </button><span role="tooltip" id={id}>{props.label}</span></span>;
}
export function Reader(props: {bookId: string; initial?: Location; embedded?: boolean; onLocation?: (location: Location) => Promise<unknown>; open?: (url: string, title: string, matches?: (tabUrl: string) => boolean) => void;
  host?: IntegrationHost; Frame?: IntegrationCardFrame}) {
  const [book] = createResource(() => props.bookId, getBook);
  const [toc, setToc] = createSignal(false), [placing, setPlacing] = createSignal(false), [error, setError] = createSignal('');
  const [location, setLocation] = createSignal<Location>(), [placed, setPlaced] = createSignal(false), [hot, setHot] = createSignal(false);
  const [returnTo, setReturnTo] = createSignal<Location>(), [saving, setSaving] = createSignal(false);
  const [intro, setIntro] = createSignal(true);
  const [panel, setPanel] = createSignal(false), [highlights, setHighlights] = createSignal<Highlight[]>([]), [ready, setReady] = createSignal(false);
  // Whiteboard passages stay read-only views; highlighting belongs to the reader tab.
  const loadHighlights = () => listHighlights(props.bookId).then(setHighlights, cause => setError('Highlights could not be loaded: ' + String(cause)));
  // Notes can also be edited from whiteboard highlight cards.
  onMount(() => {if (!props.embedded) {void loadHighlights(); onCleanup(onHighlightsChanged(() => void loadHighlights()));}});
  let placeButton: HTMLButtonElement | undefined;
  const keepHighlight = (value: Highlight) => {
    setHighlights(list => list.some(item => item.id === value.id) ? list.map(item => item.id === value.id ? value : item) : [...list, value]);
    void saveHighlight(value).catch(cause => setError('Highlight could not be saved: ' + String(cause)));
  };
  const draftHighlight = (draft: HighlightDraft) => {
    const old = highlights().find(item => item.id === draft.id), now = Date.now();
    keepHighlight({...draft, bookId: props.bookId, created: old?.created ?? now, updated: now});
  };
  const removeHighlight = (id: string) => {
    setHighlights(list => list.filter(item => item.id !== id));
    void deleteHighlight(id).catch(cause => setError('Highlight could not be removed: ' + String(cause)));
  };
  createEffect(() => {
    const request = jumpRequest();
    if (!ready() || props.embedded || request?.bookId !== props.bookId) return;
    setJumpRequest(undefined); send({type: 'epub-go', location: request.location, highlight: request.highlight, preview: true});
  });
  let topPointerAt = 0;
  const hoverTop = () => {topPointerAt = Date.now(); setHot(true);};
  let introTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(introTimer));
  let send: (message: object) => void = () => {};
  const navigate = (href: string) => {send({type: 'epub-go', location: {href, element: 0, offset: 0}, preview: !props.embedded}); setToc(false);};
  const save = (value: Location) => props.embedded ? props.onLocation?.(value) || Promise.resolve() : saveProgress(props.bookId, value);
  const persist = (value: Location) => {
    setLocation(value); setPlaced(false);
    if (!returnTo()) void save(value).catch(cause => setError('Position could not be saved: ' + String(cause)));
  };
  const explore = (origin: Location) => {
    if (props.embedded || returnTo()) return;
    setReturnTo(origin);
    // Capture the exact departure position before the page changes. Subsequent exploration never writes progress.
    void save(origin).catch(cause => setError('Position could not be saved: ' + String(cause)));
  };
  async function continueHere() {
    const current = location(); if (!current) return;
    setSaving(true);
    try {await save(current); setReturnTo(undefined); setError('');}
    catch (cause) {setError('Position could not be saved: ' + String(cause));}
    finally {setSaving(false);}
  }
  function resume() {
    const origin = returnTo(); if (!origin) return;
    // Keep exploration active until the restored location arrives: queued
    // location messages from the preview must not overwrite the saved bookmark.
    returning = true; send({type: 'epub-go', location: origin});
  }
  let returning = false;
  const displayed = (value: Location) => {
    if (intro() && introTimer === undefined) introTimer = setTimeout(() => setIntro(false), 2500);
    setLocation(value); setReady(true); if (returning) {returning = false; setReturnTo(undefined);}};
  async function place(boardId: string) {
    try {await props.host?.placeCard(boardId, {content: passageContent({bookId: props.bookId, location: location()!}), ...passageCardSize}); setPlaced(true);}
    catch (cause) {setError(String(cause));}
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || toc() || placing()) return;
    if (event.key === 'Escape' && panel()) {setPanel(false); return;}
    if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]')) return;
    const direction = ['ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key) ? -1 : ['ArrowRight', 'ArrowDown', 'PageDown'].includes(event.key) ? 1 : 0;
    if (!direction) return;
    event.preventDefault(); event.stopPropagation();
    send({type: 'epub-step', direction});
  };
  return <section onKeyDown={onKeyDown} class="epub-reader" onPointerLeave={() => setHot(false)} classList={{'epub-embedded': !!props.embedded, 'epub-controls-visible': !props.embedded && (intro() || hot() || toc() || placing() || panel())}}>
    <Show when={!book.error} fallback={<p role="alert">{String(book.error)}</p>}><Show when={book()} keyed fallback={<p>Opening book…</p>}>{value => {
      const title = () => <div class="epub-reader-title"><strong>{value.metadata.title}</strong><span>{value.metadata.toc.find(item => item.href.split('#')[0] === location()?.href)?.label || 'Book'}</span></div>;
      const contents = () => <>
        <Show when={placing() && props.host && placeButton}>{(() => {const Picker = props.host!.BoardPicker; return <Picker label="Place passage on" anchor={placeButton!} onPick={id => void place(id)} onClose={() => setPlacing(false)}/>;})()}</Show>
        <Show when={error()}><p role="alert">{error()}</p></Show>
        <div class="epub-reading-area"><Show when={toc()}><aside class="epub-toc" aria-label="Table of contents"><h2>Contents</h2><For each={value.metadata.toc}>{item => <button onClick={() => navigate(item.href)}>{item.label}</button>}</For></aside></Show>
          <Show when={panel()}><aside class="epub-hl-pane" aria-label="Highlights"><header><h2>Highlights</h2><button aria-label="Close highlights" onClick={() => setPanel(false)}><Icon name="close" size={16}/></button></header>
            <HighlightList host={props.host} report={cause => setError(String(cause))} highlights={highlights()} books={new Map([[value.id, value.metadata]])} scope="book" open={item => send({type: 'epub-go', location: item.location, highlight: item.id, preview: true})} save={keepHighlight} remove={removeHighlight}/>
          </aside></Show>
          <BookFrame book={value} cardDrag={props.embedded ? undefined : props.host?.cardDrag}
            dragHighlight={id => {const item = highlights().find(entry => entry.id === id); return item && highlightCardItem(item, value.metadata.title);}} highlights={props.embedded ? undefined : highlights} saveHighlight={draftHighlight} deleteHighlight={removeHighlight} initial={props.initial || (props.embedded ? undefined : value.progress)} previewJumps={!props.embedded} embedded={props.embedded} explore={explore} readingPointer={at => {if (!props.embedded && at > topPointerAt) setHot(false);}}
            location={persist} displayed={displayed} controls={value => {send = value;}} error={setError}/>
        </div>
        <Show when={returnTo()}><div class="epub-resume" role="status"><span>Your reading place is saved</span><button disabled={saving()} onClick={resume}>Return to last location</button><button disabled={saving()} onClick={() => void continueHere()}>{saving() ? 'Saving…' : 'Continue reading here'}</button></div></Show>
      </>;
      if (props.embedded && props.Frame) {
        const Frame = props.Frame;
        return <Frame title={title()} leading={<Tool label="Table of contents" icon="layers" expanded={toc()} onClick={() => {setToc(!toc()); setPlacing(false);}}/>}
          actions={<><Tool label="Previous page" icon="chevron" reverse onClick={() => send({type: 'epub-step', direction: -1})}/><Tool label="Next page" icon="chevron" onClick={() => send({type: 'epub-step', direction: 1})}/></>}>
          {contents()}
        </Frame>;
      }
      return <>
        <div class="epub-top-edge" onPointerEnter={hoverTop} onPointerMove={hoverTop} onPointerLeave={() => setHot(false)}><header class="epub-reader-controls">
          <Tool label="Back to library" icon="arrow" reverse onClick={() => props.open?.(libraryUrl, 'Library', isLibraryUrl)}/>
          <Tool label="Table of contents" icon="layers" expanded={toc()} onClick={() => {setToc(!toc()); setPlacing(false);}}/>
          {title()}
          <Tool label="Highlights" icon="highlight" expanded={panel()} onClick={() => {setPanel(!panel()); setPlacing(false);}}/>
          <Tool label="Previous page" icon="chevron" reverse onClick={() => send({type: 'epub-step', direction: -1})}/>
          <Tool label="Next page" icon="chevron" onClick={() => send({type: 'epub-step', direction: 1})}/>
          <Show when={props.host}><Tool ref={element => {placeButton = element;}} label={placed() ? 'Placed on whiteboard' : 'Place on whiteboard'} icon={placed() ? 'check' : 'board-add'} disabled={!location()} expanded={placing()} onClick={() => {setPlacing(!placing()); setToc(false); setPanel(false);}}/></Show>
        </header></div>
        {contents()}
      </>;
    }}</Show></Show>
  </section>;
}
