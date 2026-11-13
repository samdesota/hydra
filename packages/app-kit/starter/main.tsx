import {render} from 'solid-js/web';
import {createEffect, createResource, createSignal, For, on, Show, onCleanup, type ParentProps} from 'solid-js';
import {A, Route, useLocation, useNavigate, useParams} from '@solidjs/router';
import {connectApp, type AppAsset} from '@hydra/app-kit';
import {HydraRouter} from '@hydra/app-kit/router';
import {createGatewayQuery} from '@hydra/app-kit/solid';
// Hydra's app UI kit: components, layouts and light/dark tokens that follow
// Hydra's theme. Layouts adapt to the app's width (sidebar, card or tab).
// Hydra shows the app's name and icon in a title bar above the app, so the app
// starts with its own navigation instead of repeating the name.
import {ActionBar, AppShell, Banner, Button, Card, Content, EmptyState, Field, FormSheet, Icon, IconButton, Input, ListGroup, ListRow, NavBar, Row, Section, SplitView, Spacer, Stack, Textarea} from '@hydra/app-kit/ui';
import {commands, reads, noteQuery, functions} from './model.ts';
import './style.css';

// Routes: `/` notes, `/new` new note, `/notes/:id` edit a note, `/files` workspace files.
// HydraRouter keeps the current route in the tab or card URL, so reopening the
// app returns to the same screen. Every distinct screen should have a route.
async function start() {
  const app = await connectApp({commands, reads, functions});
  function Notebook() {
    const notes = createGatewayQuery(app.client, noteQuery);
    const [error, setError] = createSignal('');
    const [busy, setBusy] = createSignal(false);
    const [status, setStatus] = createSignal('');
    // Recount on the server whenever the live note list changes.
    const [stats] = createResource(() => notes.data(), () => app.call('noteStats', {}));
    let disposed = false;
    onCleanup(() => {disposed = true;});
    async function run(action: () => Promise<unknown>, message: string) {
      if (busy()) return;
      setBusy(true); setError('');
      try {await action(); if (!disposed) setStatus(message);}
      catch (cause) {if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));}
      finally {if (!disposed) setBusy(false);}
    }

    function Shell(props: ParentProps) {
      const location = useLocation();
      const page = () => location.pathname.startsWith('/files') ? 'files' : 'notes';
      return <AppShell>
        <NavBar label="Sections" value={page()} items={[{value: 'notes', label: 'Notes', icon: 'note', href: '/'}, {value: 'files', label: 'Files', icon: 'folder', href: '/files'}]}/>
        <Show when={error() || notes.error()}><div class="banner"><Banner tone="danger" title="Something went wrong">{error() || String(notes.error())}</Banner></div></Show>
        {props.children}
      </AppShell>;
    }

    // One route for every notes path, so the editor stays mounted while the id
    // changes. `/` lists notes (and opens a blank note beside the list when
    // there is room); `/new` and `/notes/:id` open the editor.
    function Notes() {
      const params = useParams<{id?: string}>();
      const location = useLocation();
      const navigate = useNavigate();
      const [title, setTitle] = createSignal('');
      const [body, setBody] = createSignal('');
      const note = () => notes.data()?.find(item => item.id === params.id);
      // Load the note's saved text when the route changes or the note first
      // arrives; later live updates do not overwrite an in-progress edit.
      let adopted: string | undefined; // a new note's id once its draft is saved
      createEffect(on([() => params.id, note] as const, ([id, saved], previous) => {
        if (id && id === adopted) return;
        adopted = undefined;
        if (previous && previous[0] === id && (previous[1] || !saved)) return;
        setTitle(saved?.title ?? ''); setBody(saved?.body ?? ''); setStatus('');
      }));
      const edit = (set: (value: string) => void) => (event: {currentTarget: {value: string}}) => {set(event.currentTarget.value); setStatus('Unsaved changes');};
      const preview = (text: string) => text.split('\n').find(line => line.trim())?.trim() || 'No additional text';
      const missing = () => !!params.id && !notes.loading() && !note();
      const list = <Content>
        <div class="new-note"><ListGroup><ListRow icon="plus" title="New note" selected={location.pathname === '/new'} onClick={() => navigate('/new')}/></ListGroup></div>
        <Show when={!notes.loading()} fallback={<p class="ds-muted stats">Loading notes…</p>}>
          <Show when={notes.data()?.length} fallback={<EmptyState icon="note" title="No notes yet" description="Your first idea starts here."/>}>
            <nav aria-label="Notes"><ListGroup><For each={notes.data()}>{item =>
              <ListRow href={`/notes/${item.id}`} title={item.title} subtitle={preview(item.body)} selected={item.id === params.id}/>}</For></ListGroup></nav>
          </Show>
        </Show>
        {/* Counted by a server function whenever the live list changes. */}
        <Show when={stats()}>{value => <p class="ds-muted stats">{value().words} {value().words === 1 ? 'word' : 'words'} across {value().notes} {value().notes === 1 ? 'note' : 'notes'}</p>}</Show>
      </Content>;
      // The note is a page, not a form: a serif title and the body as plain
      // writing space, with save status and actions in a slim bar above.
      const editor = <Show when={!missing()} fallback={<EmptyState icon="note" title="Note not found" description="It may have been deleted."><Button size="sm" onClick={() => navigate('/new')}>Write a new note</Button></EmptyState>}>
        <form class="note" onSubmit={event => {event.preventDefault(); void run(async () => {
          const id = params.id || crypto.randomUUID();
          await app.client.dispatch('saveNote', {id, title: title(), body: body()});
          if (!params.id) {adopted = id; navigate(`/notes/${id}`, {replace: true});}
        }, 'Saved');}}>
          <ActionBar>
            <span class="status ds-muted" role="status">{status() || (params.id ? '' : 'New note')}</span><Spacer/>
            <Show when={params.id}>{id => <IconButton size="sm" variant="ghost" icon="trash" label="Delete note" disabled={busy()} onClick={() => void run(async () => {await app.client.dispatch('deleteNote', {id: id()}); navigate('/');}, 'Deleted')}/>}</Show>
            <Button size="sm" variant="primary" type="submit" disabled={busy() || !title().trim()}>Save</Button>
          </ActionBar>
          <Content width="readable">
            <input class="note-title" name="title" aria-label="Title" placeholder="Untitled" required maxLength={120} autocomplete="off" value={title()} onInput={edit(setTitle)}/>
            <textarea class="note-body" name="body" aria-label="Note" placeholder="Start writing…" maxLength={20000} value={body()} onInput={edit(setBody)}/>
          </Content>
        </form>
      </Show>;
      return <SplitView list={list} detail={editor} showDetail={location.pathname !== '/'} onBack={() => navigate('/')} backLabel="Notes"/>;
    }

    function Files() {
      const [assets, setAssets] = createSignal<AppAsset[]>([]);
      const [preview, setPreview] = createSignal('');
      void app.assets.list().then(value => {if (!disposed) setAssets(value);}).catch(cause => setError(String(cause)));
      return <>
        <ActionBar>
          <span class="ds-muted count">{assets().length} {assets().length === 1 ? 'file' : 'files'}</span><Spacer/>
          <label class="ds-button ds-button--secondary ds-button--sm upload"><Icon name="plus" size={14}/>Add file<input type="file" aria-label="Add a file" disabled={busy()} onChange={event => {
            const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
            if (file) void run(async () => {await app.assets.upload(file, file.name); setAssets(await app.assets.list());}, 'File uploaded');
          }}/></label>
        </ActionBar>
        <Content><Stack gap={5}>
          <Show when={assets().length} fallback={<EmptyState icon="folder" title="No files yet" description="Keep references and inspiration next to your notes."/>}>
            <ListGroup label="Files"><For each={assets()}>{asset => <ListRow icon="note" title={asset.name} subtitle={`${Math.max(1, Math.ceil(asset.byteSize / 1024))} KB`} trailing={<Row gap={1}>
              <Button size="sm" variant="ghost" disabled={busy()} onClick={() => void run(async () => {
                const blob = await app.assets.read(asset.id);
                setPreview(blob.type.startsWith('text/') || blob.type === 'application/json' ? (await blob.text()).slice(0, 20000) : `${asset.name}: ${blob.size} bytes · ${blob.type}`);
              }, 'File opened')}>Open</Button>
              <IconButton size="sm" variant="ghost" icon="trash" label={`Remove ${asset.name}`} disabled={busy()} onClick={() => void run(async () => {await app.assets.remove(asset.id); setAssets(await app.assets.list());}, 'File removed')}/>
            </Row>}/>}</For></ListGroup>
          </Show>
          <Show when={preview()}><Section title="Preview" actions={<Button size="sm" variant="ghost" onClick={() => setPreview('')}>Close</Button>}>
            <Card><pre class="preview">{preview()}</pre></Card>
          </Section></Show>
        </Stack></Content>
      </>;
    }

    return <HydraRouter root={Shell}>
      <Route path={['/', '/new', '/notes/:id']} component={Notes}/>
      <Route path="/files" component={Files}/>
      <Route path="*" component={() => <Content><EmptyState icon="warning" title="Page not found" description="This screen doesn’t exist."><A class="ds-button ds-button--secondary ds-button--sm" href="/">Back to notes</A></EmptyState></Content>}/>
    </HydraRouter>;
  }
  render(() => <Notebook/>, document.getElementById('root')!);
}
void start().catch(error => {const root = document.getElementById('root')!; root.textContent = `Unable to open this app: ${error.message}`; root.setAttribute('role', 'alert');});
