import {For, Show, createResource, createSignal, onCleanup, onMount} from 'solid-js';
import {Icon} from '../../browser/ui/design-system/icons';
import {inspectBook} from './frame';
import {HighlightsSection} from './highlights';
import type {IntegrationHost} from '../../integrations/src/ui';
import {bookUrl, highlightsUrl, libraryUrl} from './model';
import {listBooks, saveBook} from './storage';

type AgentImport = {id: string; name: string; size: number};
type AgentChunk = {data: string; next: number; size: number};
export function Library(props: {section: 'books' | 'highlights'; open: (url: string, title: string) => void; host?: IntegrationHost; replace?: (url: string, title: string) => void; agentRequest?: <T>(path: string, body?: unknown) => Promise<T>}) {
  const [books, {refetch}] = createResource(listBooks), [busy, setBusy] = createSignal(false), [error, setError] = createSignal('');
  const [dragging, setDragging] = createSignal(false);
  let dragDepth = 0, syncing = false;
  async function upload(files: Iterable<File> | null) {
    const values = files ? Array.from(files) : [];
    if (!values.length || busy()) return;
    setBusy(true); setError('');
    try {for (const file of values) {const book = await inspectBook(file); await saveBook(book);} await refetch();}
    catch (cause) {setError(String(cause)); await refetch();} finally {setBusy(false);}
  }
  async function syncAgentImports() {
    if (!props.agentRequest || syncing || busy()) return;
    syncing = true;
    try {
      const pending = await props.agentRequest<AgentImport[]>('/epubs');
      for (const entry of pending) {
        const parts: ArrayBuffer[] = []; let offset = 0;
        while (offset < entry.size) {
          const chunk = await props.agentRequest<AgentChunk>(`/epubs/${entry.id}?offset=${offset}`);
          const binary = atob(chunk.data), bytes = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
          const buffer = new ArrayBuffer(bytes.length); new Uint8Array(buffer).set(bytes);
          parts.push(buffer); offset = chunk.next;
          if (chunk.size !== entry.size || offset <= 0) throw new Error('Agent EPUB transfer was interrupted.');
        }
        const file = new File(parts, entry.name, {type: 'application/epub+zip'}), book = await inspectBook(file);
        if (book.id !== entry.id) throw new Error('Agent EPUB transfer failed verification.');
        await saveBook(book);
        await props.agentRequest(`/epubs/${entry.id}/complete`, {ok: true});
      }
      if (pending.length) await refetch();
    } catch (cause) {
      // Older native builds do not have this route; manual import remains usable.
      if (String(cause).includes('Unknown agent request') || String(cause).includes('does not support agent sessions')) return;
      setError(String(cause));
    } finally {syncing = false;}
  }
  onMount(() => {void syncAgentImports(); const timer = setInterval(() => void syncAgentImports(), 1500); onCleanup(() => clearInterval(timer));});
  const enter = (event: DragEvent) => {if (!event.dataTransfer?.types.includes('Files')) return; event.preventDefault(); dragDepth++; setDragging(true);};
  const leave = () => {dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) setDragging(false);};
  const drop = (event: DragEvent) => {event.preventDefault(); dragDepth = 0; setDragging(false); void upload(event.dataTransfer?.files || null);};
  return <section class="epub-library" classList={{'epub-dragging': dragging()}} onDragEnter={enter} onDragOver={event => {event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';}} onDragLeave={leave} onDrop={drop}>
    <Show when={dragging()}><div class="epub-drop" aria-hidden="true"><Icon name="import" size={28}/><strong>Drop EPUBs to import</strong></div></Show>
    <header><h1>Library</h1><Show when={props.section === 'books'}><div class="epub-library-actions">
      <label class="epub-import"><Icon name="import" size={16}/><span>{busy() ? 'Importing…' : 'Import'}</span><input aria-label="Import EPUB" type="file" accept=".epub,application/epub+zip" multiple disabled={busy()} onChange={event => {void upload(event.currentTarget.files); event.currentTarget.value = '';}}/></label>
    </div></Show></header>
    {/* Sections switch the tab's own URL, so restarts reopen the same section. */}
    <nav class="epub-library-sections" role="tablist" aria-label="Library sections">
      <button role="tab" aria-selected={props.section === 'books'} onClick={() => props.replace?.(libraryUrl, 'Library')}>Books</button>
      <button role="tab" aria-selected={props.section === 'highlights'} onClick={() => props.replace?.(highlightsUrl, 'Highlights')}>Highlights</button>
    </nav>
    <Show when={error() || books.error}><p role="alert">{error() || String(books.error)}</p></Show>
    <Show when={props.section === 'highlights'}><HighlightsSection open={props.open} host={props.host}/></Show>
    <Show when={props.section === 'books' && !books.loading} fallback={<Show when={props.section === 'books'}><p>Loading library…</p></Show>}>
      <div class="epub-shelf"><For each={books()} fallback={<div class="epub-library-empty"><span>▤</span><h2>Your next chapter starts here</h2><p>Import a DRM-free, reflowable EPUB to start reading.<br/>Your reading position is saved automatically.</p></div>}>{book =>
        <button class="epub-book" onClick={() => props.open(bookUrl(book.id), book.metadata.title)}>
          <div class="epub-cover"><Show when={book.metadata.cover} fallback={<><span>HYDRA LIBRARY</span><strong>{book.metadata.title}</strong><small>{book.metadata.author}</small></>}><img src={book.metadata.cover} alt=""/></Show></div>
          <strong>{book.metadata.title}</strong><span>{book.metadata.author || 'Unknown author'}</span><small>{book.progress ? 'Continue reading →' : 'Start reading →'}</small>
        </button>}
      </For></div>
    </Show>
  </section>;
}
export {Reader} from './reader';
