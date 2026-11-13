import {render} from 'solid-js/web';
import {createEffect, createResource, createSignal, For, on, Show, onCleanup, type ParentProps} from 'solid-js';
import {A, Route, useLocation, useNavigate, useParams} from '@solidjs/router';
import {connectApp, type AppAsset} from '@hydra/app-kit';
import {HydraRouter} from '@hydra/app-kit/router';
import {createGatewayQuery} from '@hydra/app-kit/solid';
import {commands, reads, noteQuery, functions} from './model.ts';
import './style.css';

// Routes: `/` new note, `/notes/:id` edit a note, `/files` workspace files.
// HydraRouter keeps the current route in the tab or card URL, so reopening the
// app returns to the same screen. Every distinct screen should have a route.
async function start() {
  const app = await connectApp({commands, reads, functions});
  function Notebook() {
    const notes = createGatewayQuery(app.client, noteQuery);
    const [error, setError] = createSignal('');
    const [busy, setBusy] = createSignal(false);
    const [status, setStatus] = createSignal('Ready');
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
      const onFiles = () => location.pathname.startsWith('/files');
      return <main>
        <header><div><p class="eyebrow">YOUR LOCAL WORKSPACE</p><h1>{app.manifest.name}</h1><p class="subtitle">A little space for your next big idea.</p></div><span class="badge">Saved on this device</span></header>
        <div class="sections" role="navigation" aria-label="Sections"><A href="/" classList={{active: !onFiles()}}>Notes</A><A href="/files" classList={{active: onFiles()}}>Files</A></div>
        {props.children}
        <Show when={error() || notes.error()}><p role="alert">{error() || String(notes.error())}</p></Show>
      </main>;
    }

    // One route for both paths, so the editor stays mounted while the id changes.
    function Notes() {
      const params = useParams<{id?: string}>();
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
        setTitle(saved?.title ?? ''); setBody(saved?.body ?? ''); setStatus('Ready');
      }));
      const missing = () => !!params.id && !notes.loading() && !note();
      return <div class="layout">
        <aside><div class="section-heading"><h2>Notes</h2><A class="quiet" href="/" end>+ New</A></div>
          <Show when={stats()}>{value => <p class="subtitle stats">{value().words} {value().words === 1 ? 'word' : 'words'} across {value().notes} {value().notes === 1 ? 'note' : 'notes'}</p>}</Show>
          <Show when={!notes.loading()} fallback={<p>Loading notes…</p>}>
            <Show when={notes.data()?.length} fallback={<p class="empty">Your first idea starts here.<br/>Write a note to get going.</p>}>
              <nav aria-label="Notes"><For each={notes.data()}>{item => <A href={`/notes/${item.id}`}>{item.title}</A>}</For></nav>
            </Show>
          </Show>
        </aside>
        <Show when={!missing()} fallback={<section class="editor"><h2>Note not found</h2><p class="empty">It may have been deleted. <A href="/">Write a new note</A>.</p></section>}>
          <section class="editor"><div class="section-heading"><h2>{params.id ? 'Edit note' : 'New note'}</h2><span class="status" role="status">{status()}</span></div>
            <form onSubmit={event => {event.preventDefault(); void run(async () => {
              const id = params.id || crypto.randomUUID();
              await app.client.dispatch('saveNote', {id, title: title(), body: body()});
              if (!params.id) {adopted = id; navigate(`/notes/${id}`, {replace: true});}
            }, 'Saved');}}>
              <label>Title<input name="title" placeholder="What’s on your mind?" required maxLength={120} value={title()} onInput={event => setTitle(event.currentTarget.value)}/></label>
              <label>Note<textarea name="body" placeholder="Make room for an idea…" maxLength={20000} value={body()} onInput={event => setBody(event.currentTarget.value)}/></label>
              <div class="actions"><button class="primary" disabled={busy() || !title().trim()} type="submit">Save note</button><Show when={params.id}>{id => <button type="button" class="quiet" disabled={busy()} onClick={() => void run(async () => {await app.client.dispatch('deleteNote', {id: id()}); navigate('/');}, 'Deleted')}>Delete note</button>}</Show></div>
            </form>
          </section>
        </Show>
      </div>;
    }

    function Files() {
      const [assets, setAssets] = createSignal<AppAsset[]>([]);
      const [preview, setPreview] = createSignal('');
      void app.assets.list().then(value => {if (!disposed) setAssets(value);}).catch(cause => setError(String(cause)));
      return <>
        <section class="attachments"><div class="section-heading"><div><h2>Workspace files</h2><p class="subtitle">Keep references and inspiration close.</p></div><label class="upload">Add a file<input type="file" aria-label="Add a file" disabled={busy()} onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
          if (file) void run(async () => {await app.assets.upload(file, file.name); setAssets(await app.assets.list());}, 'File uploaded');
        }}/></label></div>
          <Show when={assets().length} fallback={<p class="empty">No files yet. Add an image, document, or anything you want to keep.</p>}>
            <ul><For each={assets()}>{asset => <li><span><strong>{asset.name}</strong><small>{Math.max(1, Math.ceil(asset.byteSize / 1024))} KB</small></span><div><button class="quiet" disabled={busy()} onClick={() => void run(async () => {
              const blob = await app.assets.read(asset.id);
              setPreview(blob.type.startsWith('text/') || blob.type === 'application/json' ? (await blob.text()).slice(0, 20000) : `${asset.name}: ${blob.size} bytes · ${blob.type}`);
            }, 'File opened')}>Inspect</button><button class="quiet" disabled={busy()} onClick={() => void run(async () => {await app.assets.remove(asset.id); setAssets(await app.assets.list());}, 'File removed')}>Remove</button></div></li>}</For></ul>
          </Show>
        </section>
        <Show when={preview()}><section class="attachments"><div class="section-heading"><h2>File contents</h2><button class="quiet" onClick={() => setPreview('')}>Close</button></div><pre style={{"white-space": "pre-wrap", "overflow-wrap": "anywhere"}}>{preview()}</pre></section></Show>
      </>;
    }

    return <HydraRouter root={Shell}>
      <Route path={['/', '/notes/:id']} component={Notes}/>
      <Route path="/files" component={Files}/>
      <Route path="*" component={() => <section class="attachments"><h2>Page not found</h2><p class="empty"><A href="/">Back to notes</A></p></section>}/>
    </HydraRouter>;
  }
  render(() => <Notebook/>, document.getElementById('root')!);
}
void start().catch(error => {const root = document.getElementById('root')!; root.textContent = `Unable to open this app: ${error.message}`; root.setAttribute('role', 'alert');});
