import {render} from 'solid-js/web';
import {createResource, createSignal, For, Show, onCleanup} from 'solid-js';
import {connectApp, type AppAsset} from '@hydra/app-kit';
import {createGatewayQuery} from '@hydra/app-kit/solid';
import {commands, reads, noteQuery, functions} from './model.ts';
import './style.css';

async function start() {
  const app = await connectApp({commands, reads, functions});
  function Notebook() {
    const notes = createGatewayQuery(app.client, noteQuery);
    const [selected, select] = createSignal('');
    const [title, setTitle] = createSignal('');
    const [body, setBody] = createSignal('');
    const [assets, setAssets] = createSignal<AppAsset[]>([]);
    const [preview, setPreview] = createSignal('');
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
    void app.assets.list().then(setAssets).catch(cause => setError(String(cause)));
    function fresh() {select(''); setTitle(''); setBody(''); setStatus('New note');}
    return <main>
      <header><div><p class="eyebrow">YOUR LOCAL WORKSPACE</p><h1>{app.manifest.name}</h1><p class="subtitle">A little space for your next big idea.</p></div><span class="badge">Saved on this device</span></header>
      <div class="layout">
        <aside><div class="section-heading"><h2>Notes</h2><button class="quiet" onClick={fresh}>+ New</button></div>
          <Show when={stats()}>{value => <p class="subtitle stats">{value().words} {value().words === 1 ? 'word' : 'words'} across {value().notes} {value().notes === 1 ? 'note' : 'notes'}</p>}</Show>
          <Show when={!notes.loading()} fallback={<p>Loading notes…</p>}>
            <Show when={notes.data()?.length} fallback={<p class="empty">Your first idea starts here.<br/>Write a note to get going.</p>}>
              <nav aria-label="Notes"><For each={notes.data()}>{note => <button classList={{selected: selected() === note.id}} onClick={() => {select(note.id); setTitle(note.title); setBody(note.body); setStatus('Ready');}}>{note.title}</button>}</For></nav>
            </Show>
          </Show>
        </aside>
        <section class="editor"><div class="section-heading"><h2>{selected() ? 'Edit note' : 'New note'}</h2><span class="status" role="status">{status()}</span></div>
          <form onSubmit={event => {event.preventDefault(); void run(async () => {
            const id = selected() || crypto.randomUUID();
            await app.client.dispatch('saveNote', {id, title: title(), body: body()}); select(id);
          }, 'Saved');}}>
            <label>Title<input name="title" placeholder="What’s on your mind?" required maxLength={120} value={title()} onInput={event => setTitle(event.currentTarget.value)}/></label>
            <label>Note<textarea name="body" placeholder="Make room for an idea…" maxLength={20000} value={body()} onInput={event => setBody(event.currentTarget.value)}/></label>
            <div class="actions"><button class="primary" disabled={busy() || !title().trim()} type="submit">Save note</button><Show when={selected()}><button type="button" class="quiet" disabled={busy()} onClick={() => void run(async () => {await app.client.dispatch('deleteNote', {id: selected()}); fresh();}, 'Deleted')}>Delete note</button></Show></div>
          </form>
        </section>
      </div>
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
      <Show when={error() || notes.error()}><p role="alert">{error() || String(notes.error())}</p></Show>
    </main>;
  }
  render(() => <Notebook/>, document.getElementById('root')!);
}
void start().catch(error => {const root = document.getElementById('root')!; root.textContent = `Unable to open this app: ${error.message}`; root.setAttribute('role', 'alert');});
