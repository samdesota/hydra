import {For, Show, createMemo, createResource, createSignal, onCleanup} from 'solid-js';
import {Icon} from '../../browser/ui/design-system/icons';
import {pointerCardDrag, type CardDragItem} from '../../integrations/src/card-drag';
import type {IntegrationHost} from '../../integrations/src/ui';
import {bookUrl, chapterLabel, highlightCardContent, highlightCardSize, type Highlight, type Location, type Metadata} from './model';
import {deleteHighlight, listBooks, listHighlights, onHighlightsChanged, saveHighlight} from './storage';

// Opening a highlight from the global tab asks the (re)mounted reader to jump.
export const [jumpRequest, setJumpRequest] = createSignal<{bookId: string; location: Location; highlight: string}>();

/** The card a highlight becomes on a whiteboard. */
export const highlightCardItem = (highlight: Highlight, bookTitle?: string): CardDragItem =>
  ({content: highlightCardContent(highlight), ...highlightCardSize, title: bookTitle || 'Highlight', preview: highlight.text});
type Mode = 'date' | 'book';
type Group = {key: string; label: string; detail?: string; ids: string[]};
const dayOf = (time: number) => {const date = new Date(time); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();};
function dayLabel(day: number) {
  const today = dayOf(Date.now());
  if (day === today) return 'Today';
  if (day === dayOf(today - 12 * 3600_000)) return 'Yesterday';
  const date = new Date(day);
  return date.toLocaleDateString(undefined, {weekday: 'long', month: 'long', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'});
}
const time = (value: number) => new Date(value).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'});
function readingOrder(books: Map<string, Metadata>) {
  return (a: Highlight, b: Highlight) => {
    const spine = books.get(a.bookId)?.spine || [];
    return spine.indexOf(a.href) - spine.indexOf(b.href) || a.start - b.start;
  };
}
export function groupHighlights(highlights: Highlight[], books: Map<string, Metadata>, mode: Mode, scope: 'all' | 'book'): Group[] {
  const groups = new Map<string, Highlight[]>();
  const keyOf = (value: Highlight) => mode === 'date' ? String(dayOf(value.created)) : scope === 'all' ? value.bookId : value.href;
  for (const value of highlights) {const key = keyOf(value); groups.set(key, [...(groups.get(key) || []), value]);}
  const entries = [...groups.entries()];
  if (mode === 'date') {
    // Newest day first; within a day, in the order they were made.
    return entries.sort(([a], [b]) => Number(b) - Number(a))
      .map(([key, values]) => ({key, label: dayLabel(Number(key)), ids: values.sort((a, b) => a.created - b.created).map(value => value.id)}));
  }
  const order = readingOrder(books);
  if (scope === 'all') {
    return entries.sort(([, a], [, b]) => Math.max(...b.map(value => value.created)) - Math.max(...a.map(value => value.created)))
      .map(([key, values]) => ({key, label: books.get(key)?.title || 'Unknown book', detail: books.get(key)?.author, ids: values.sort(order).map(value => value.id)}));
  }
  return entries.sort(([, [a]], [, [b]]) => order(a, b))
    .map(([key, values]) => ({key, label: chapterLabel(books.get(values[0].bookId), key) || 'Chapter', ids: values.sort(order).map(value => value.id)}));
}

type Board = {host?: IntegrationHost; report?: (cause: unknown) => void};
function Entry(props: Board & {highlight: () => Highlight | undefined; mode: Mode; scope: 'all' | 'book'; books: Map<string, Metadata>;
  open: (value: Highlight) => void; save: (value: Highlight) => void; remove: (id: string) => void}) {
  const [picking, setPicking] = createSignal(false);
  let boardButton!: HTMLButtonElement;
  let timer: ReturnType<typeof setTimeout> | undefined, pending: string | undefined;
  const flush = () => {
    clearTimeout(timer); timer = undefined;
    const value = props.highlight();
    if (value && pending !== undefined && pending !== value.note) props.save({...value, note: pending, updated: Date.now()});
    pending = undefined;
  };
  onCleanup(flush);
  return <Show when={props.highlight()}>{value => {
    const meta = () => {
      const book = props.books.get(value().bookId), chapter = chapterLabel(book, value().href);
      if (props.mode === 'date') return [props.scope === 'all' ? book?.title : '', chapter, time(value().created)].filter(Boolean).join(' · ');
      return [props.scope === 'all' ? chapter : '', new Date(value().created).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})].filter(Boolean).join(' · ');
    };
    const item = () => highlightCardItem(value(), props.books.get(value().bookId)?.title);
    // Drag the entry (not its note or buttons) onto any whiteboard.
    const drag = (event: PointerEvent) => {
      if (!props.host || (event.target as Element).closest('textarea, .epub-hl-actions')) return;
      pointerCardDrag(event, props.host.cardDrag, item);
    };
    return <article class="epub-hl" data-color={value().color} data-draggable={props.host ? '' : undefined} onPointerDown={drag}>
      <button class="epub-hl-quote" title="Go to highlight" onClick={() => props.open(value())}>{value().text}</button>
      <textarea class="epub-hl-note" aria-label="Highlight note" placeholder="Add a note…" maxLength={4000} rows={1} value={value().note}
        onInput={event => {pending = event.currentTarget.value; clearTimeout(timer); timer = setTimeout(flush, 500);}} onBlur={flush}/>
      <footer><span>{meta()}</span><span class="epub-hl-actions">
        <Show when={props.host}>{host => <>
          <button ref={boardButton} class="epub-hl-board" aria-label="Add to whiteboard" title="Add to whiteboard" aria-haspopup="menu" aria-expanded={picking()} onClick={() => setPicking(!picking())}><Icon name="board-add" size={14}/></button>
          <Show when={picking()}>{(() => {const Picker = host().BoardPicker; return <Picker label="Add highlight to" anchor={boardButton} onClose={() => setPicking(false)}
            onPick={id => void host().placeCard(id, item()).catch(cause => props.report?.(cause))}/>;})()}</Show>
        </>}</Show>
        <button class="epub-hl-remove" aria-label="Remove highlight" title="Remove highlight" onClick={() => {clearTimeout(timer); pending = undefined; props.remove(value().id);}}><Icon name="close" size={14}/></button>
      </span></footer>
    </article>;
  }}</Show>;
}

export function HighlightList(props: Board & {highlights: Highlight[]; books: Map<string, Metadata>; scope: 'all' | 'book';
  open: (value: Highlight) => void; save: (value: Highlight) => void; remove: (id: string) => void}) {
  const [mode, setMode] = createSignal<Mode>('date');
  const byId = createMemo(() => new Map(props.highlights.map(value => [value.id, value])));
  const groups = createMemo(() => groupHighlights(props.highlights, props.books, mode(), props.scope));
  return <div class="epub-hl-list">
    <div class="epub-hl-modes" role="group" aria-label="Group highlights by">
      <button aria-pressed={mode() === 'date'} onClick={() => setMode('date')}>Date</button>
      <button aria-pressed={mode() === 'book'} onClick={() => setMode('book')}>{props.scope === 'all' ? 'Book' : 'Chapter'}</button>
    </div>
    <For each={groups()} fallback={<p class="epub-hl-empty">Select text while reading to highlight it. Your highlights and notes will appear here.</p>}>{group =>
      <section class="epub-hl-group"><h3>{group.label}<Show when={group.detail}><small>{group.detail}</small></Show></h3>
        <For each={group.ids}>{id => <Entry host={props.host} report={props.report} highlight={() => byId().get(id)} mode={mode()} scope={props.scope} books={props.books} open={props.open} save={props.save} remove={props.remove}/>}</For>
      </section>}
    </For>
  </div>;
}

export function HighlightsSection(props: {open: (url: string, title: string) => void; host?: IntegrationHost}) {
  const [data, {refetch}] = createResource(async () => {
    const [books, highlights] = await Promise.all([listBooks(), listHighlights()]);
    return {books: new Map(books.map(book => [book.id, book.metadata])), highlights};
  });
  const [error, setError] = createSignal('');
  onCleanup(onHighlightsChanged(() => void refetch()));
  const fail = (cause: unknown) => setError('Highlight could not be saved: ' + String(cause));
  return <div class="epub-highlights-page">
    <Show when={error() || data.error}><p role="alert">{error() || String(data.error)}</p></Show>
    <Show when={data()} fallback={<p>Loading highlights…</p>}>{value =>
      <HighlightList host={props.host} report={fail} highlights={value().highlights} books={value().books} scope="all"
        open={highlight => {setJumpRequest({bookId: highlight.bookId, location: highlight.location, highlight: highlight.id}); props.open(bookUrl(highlight.bookId), value().books.get(highlight.bookId)?.title || 'Book');}}
        save={highlight => void saveHighlight(highlight).catch(fail)} remove={id => void deleteHighlight(id).catch(fail)}/>}
    </Show>
  </div>;
}
