import {Show, createEffect, createResource, createSignal, onCleanup} from 'solid-js';
import {Icon} from '../../browser/ui/design-system/icons';
import type {IntegrationCardFrame} from '../../integrations/src/ui';
import type {PlacedCard} from '../../integrations/src/card-drag';
import {setJumpRequest} from './highlights';
import {MAX_HIGHLIGHT_NOTE, bookUrl, chapterLabel, passageCardSize, passageContent, type HighlightCard} from './model';
import {getBook, getHighlight, onHighlightsChanged, saveHighlight} from './storage';

// A highlight on a whiteboard: the quoted text, a link back to its place in
// the book, and the highlight's own note (edited in place, shared with the book).
export function HighlightCardView(props: {card: () => HighlightCard; readonly?: boolean; Frame: IntegrationCardFrame;
  open: (url: string, title: string, matches?: (tabUrl: string) => boolean) => void; place?: (card: PlacedCard) => Promise<unknown>}) {
  const [book] = createResource(() => props.card().bookId, id => getBook(id).then(value => value.metadata, () => undefined));
  const [highlight, {refetch}] = createResource(() => props.card().highlightId, getHighlight);
  onCleanup(onHighlightsChanged(() => void refetch()));
  const [error, setError] = createSignal('');
  // Refetches keep the previous value, so typing is never interrupted.
  const missing = () => !['unresolved', 'pending'].includes(highlight.state) && !highlight.latest;
  const title = () => book()?.title || 'Book';
  const chapter = () => chapterLabel(book(), props.card().location.href);
  let note: HTMLTextAreaElement | undefined, link!: HTMLButtonElement, menu!: HTMLDivElement;
  let timer: ReturnType<typeof setTimeout> | undefined, pending: string | undefined;
  // Other views (the book, the highlights list) may edit the note; never
  // overwrite what is being typed here.
  createEffect(() => {const value = highlight.latest?.note ?? ''; if (note && !note.matches(':focus') && pending === undefined) note.value = value;});
  async function flush() {
    clearTimeout(timer); timer = undefined;
    const value = pending; pending = undefined;
    const current = await getHighlight(props.card().highlightId).catch(() => undefined);
    if (value === undefined || !current || current.note === value) return;
    try {await saveHighlight({...current, note: value, updated: Date.now()}); setError('');}
    catch (cause) {setError('Note could not be saved: ' + String(cause));}
  }
  onCleanup(() => void flush());
  function openTab() {
    const value = props.card();
    setJumpRequest({bookId: value.bookId, location: value.location, highlight: value.highlightId});
    props.open(bookUrl(value.bookId), title());
  }
  function openCard() {
    const value = props.card();
    void props.place?.({content: passageContent({bookId: value.bookId, location: value.location}), ...passageCardSize})
      .catch(cause => setError(String(cause)));
  }
  function showMenu() {
    const rect = link.getBoundingClientRect();
    Object.assign(menu.style, {left: `${Math.max(8, Math.min(rect.left, innerWidth - 200))}px`, top: `${rect.bottom + 4}px`});
    menu.showPopover({source: link} as ShowPopoverOptions); menu.querySelector('button')?.focus();
  }
  const Frame = props.Frame;
  // Just the quote (also the card's drag handle) and its note; the card is as tall as they are.
  return <Frame compact fitContent fullscreenable={false}>
    <article class="epub-hl-card" data-color={props.card().color}>
      <blockquote class="wb-card-frame-drag">
        <p>{props.card().text}</p>
        <button ref={link} class="epub-hl-card-link" aria-haspopup="menu" title="Open the book at this highlight"
          onClick={() => menu.matches(':popover-open') ? menu.hidePopover() : showMenu()}>
          <Icon name="book" size={12}/><span>{[title(), chapter()].filter(Boolean).join(' · ')}</span><Icon name="chevron" size={10} class="epub-hl-card-caret"/>
        </button>
      </blockquote>
      <div ref={menu} popover="auto" role="menu" class="epub-hl-card-menu" aria-label="Open book"
        onKeyDown={event => {
          if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
          event.preventDefault(); const items = [...menu.querySelectorAll('button')], index = items.indexOf(event.target as HTMLButtonElement);
          items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
        }}>
        <Show when={props.place && !props.readonly}><button role="menuitem" onClick={() => {menu.hidePopover(); openCard();}}><Icon name="board-add" size={14}/>Open as card</button></Show>
        <button role="menuitem" onClick={() => {menu.hidePopover(); openTab();}}><Icon name="new-tab" size={14}/>Open in new tab</button>
      </div>
      <Show when={missing()} fallback={
        <textarea ref={element => {note = element; element.value = highlight.latest?.note ?? '';}} class="epub-hl-note" aria-label="Highlight note" placeholder="Add a note…" maxLength={MAX_HIGHLIGHT_NOTE} readOnly={props.readonly}
          onInput={event => {pending = event.currentTarget.value; clearTimeout(timer); timer = setTimeout(() => void flush(), 500);}} onBlur={() => void flush()}/>}>
        <p class="epub-hl-card-missing">This highlight was removed from the book.</p>
      </Show>
      <Show when={error()}><p role="alert" class="epub-hl-card-missing">{error()}</p></Show>
    </article>
  </Frame>;
}
