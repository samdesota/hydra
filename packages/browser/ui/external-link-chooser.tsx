import {For, Show, createSignal, onCleanup, onMount} from 'solid-js';
import {render} from 'solid-js/web';
import {createGatewayQuery} from '@438d/hyapp/solid';
// @ts-ignore Chromium-provided bridge
import {sendWithPromise} from 'chrome://resources/js/cr.js';
import {openBrowserPersistence, openRepository} from './repository';
import {nextPosition, workspaceQuery} from './model';
import {openExternalLink, type ExternalLink} from './external-link';
import {Avatar, Button, Icon, createTheme} from './design-system';

export async function startExternalLinkChooser() {
  document.title = 'Open in a workspace — Hydra';
  document.querySelector('webui-browser-app')?.remove();
  document.documentElement.classList.add('external-link-window');
  const style = document.createElement('link');
  style.rel = 'stylesheet'; style.href = 'hydra/shell.css';
  await new Promise<void>((resolve, reject) => {
    style.onload = () => resolve(); style.onerror = () => reject(new Error('Chooser stylesheet failed to load'));
    document.head.append(style);
  });
  const channel = new BroadcastChannel('hydra-workspaces');
  const repository = await openRepository(await openBrowserPersistence(), () => channel.postMessage('changed'));
  if (!repository.snapshot().workspaces.length) {
    await repository.client.dispatch('ensureWorkspace', {id: crypto.randomUUID(), name: 'Personal', position: nextPosition([])});
  }
  const mount = document.createElement('main');
  document.body.append(mount);
  function Chooser() {
    createTheme();
    const workspaces = createGatewayQuery(repository.client, workspaceQuery);
    const [request, setRequest] = createSignal<ExternalLink | null>(null);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    const close = () => sendWithPromise('hydraExternalLinkClose');
    const refresh = async () => {
      const next: ExternalLink | null = await sendWithPromise('hydraExternalLinkGet');
      setRequest(next);
      if (!next && !await close()) return refresh();
    };
    const run = async (action: () => Promise<unknown>) => {
      if (busy()) return;
      setBusy(true); setError('');
      try { await action(); }
      catch (cause) { setError(String(cause instanceof Error ? cause.message : cause)); }
      finally {
        setBusy(false);
        queueMicrotask(() => {
          if (request() && !mount.contains(document.activeElement)) {
            mount.querySelector<HTMLButtonElement>('[data-workspace-id]')?.focus();
          }
        });
      }
    };
    const cancel = () => run(async () => {
      if (request()) await sendWithPromise('hydraExternalLinkCancel', request()!.id);
      await refresh();
    });
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); void cancel(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const buttons = [...mount.querySelectorAll<HTMLButtonElement>('[data-workspace-id]:not(:disabled)')];
      if (!buttons.length) return;
      event.preventDefault();
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    };
    // New OS link clicks can join the queue while this window is already open.
    let polling = false;
    const timer = setInterval(async () => {
      if (busy() || polling) return;
      polling = true;
      try {
        const previous = request()?.id;
        const next: ExternalLink | null = await sendWithPromise('hydraExternalLinkGet');
        if (!busy() && previous === request()?.id) setRequest(next);
      } catch (cause) { setError(String(cause)); }
      finally { polling = false; }
    }, 500);
    onMount(() => { void run(refresh); document.addEventListener('keydown', keyboard); });
    channel.onmessage = () => { void repository.refresh().catch(cause => setError(String(cause))); };
    onCleanup(() => { clearInterval(timer); document.removeEventListener('keydown', keyboard); channel.close(); void repository.close(); });
    return <section class="external-link-chooser" aria-labelledby="chooser-title" aria-busy={busy()}>
      <header class="chooser-heading"><h1 id="chooser-title">Open in a workspace</h1>
        <span class="chooser-brand">hydra</span></header>
      <div class="chooser-url" title={request()?.url}><Icon name="globe" size={16}/><span>{request()?.url || 'Loading link…'}</span></div>
      <nav class="chooser-workspaces" aria-label="Choose workspace">
        <For each={workspaces.data()}>{workspace => <Button variant="ghost" class="chooser-workspace"
          data-workspace-id={workspace.id} disabled={busy() || !request()}
          onClick={() => void run(async () => {
            await openExternalLink(repository, request()!, workspace.id, id => sendWithPromise('hydraExternalLinkChoose', id));
            await refresh();
          })}>
          <Avatar name={workspace.name} size="sm"/><span>{workspace.name}</span><span class="chooser-arrow" aria-hidden="true">↗</span>
        </Button>}</For>
      </nav>
      <Show when={error() || workspaces.error()}><p class="chooser-error" role="alert">{error() || String(workspaces.error())}</p></Show>
      <footer><span>{(request()?.remaining || 0) > 1 ? `${request()!.remaining} links waiting` : '↑ ↓ Choose · ↵ Open'}</span>
        <Button variant="ghost" disabled={busy()} onClick={() => void cancel()}>Cancel <kbd>esc</kbd></Button></footer>
    </section>;
  }
  render(Chooser, mount);
  document.documentElement.dataset.hydraReady = 'true';
}
