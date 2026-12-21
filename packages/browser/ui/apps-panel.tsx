import {createResource, createSignal, For, Show} from 'solid-js';
import type {AppRpc} from '../../app-kit/src/frame';
import {AppAppearanceEditor} from './app-appearance-editor';
import {TabIcon} from './tab-icon';
import {appUrl} from '../../app-kit/src/tabs';
import type {AppIcon} from '../../app-kit/src/appearance';
import type {AppManifest} from '../../app-kit/src/protocol';
import {createCodeConsent} from './code-consent';
import {Button, Dialog, Field, Input} from './design-system';
export type Installed = {id: string; manifest: AppManifest; icon?: AppIcon};
export function AppsPanel(props: {close: () => void; rpc: AppRpc; initialManageId?: string; onChange?: () => void; open: (app: Installed) => Promise<unknown>; place?: (app: Installed) => Promise<unknown>}) {
  const [apps, {refetch}] = createResource(() => props.rpc<Installed[]>({type: 'list'}));
  const [managing, setManaging] = createSignal(props.initialManageId || '');
  const [directory, setDirectory] = createSignal(''), [updating, setUpdating] = createSignal('');
  const [error, setError] = createSignal(''), [busy, setBusy] = createSignal(false);
  const run = async (action: () => Promise<unknown>) => {setError(''); setBusy(true); try {await action();} catch (cause) {setError(String(cause instanceof Error ? cause.message : cause));} finally {setBusy(false);}};
  const consent = createCodeConsent();
  function requestInstall() {
    const source = directory().trim(), id = updating(), name = apps()?.find(app => app.id === id)?.manifest.name;
    consent.ask({title: id ? `Update ${name || 'app'}?` : 'Install this app?', confirm: id ? 'Update and run' : 'Install and run',
      detail: <><strong>{id ? 'New code from' : 'App code from'}</strong><span>{source}</span></>,
      run: () => void run(async () => {
        await props.rpc({type: 'install', consent: true, directory: source, ...(id ? {id} : {})});
        await refetch(); props.onChange?.(); setDirectory(''); setUpdating('');
      })});
  }
  const selected = () => apps()?.find(app => app.id === managing());
  return <Dialog id="hydra-apps" open onClose={props.close} title={<Show when={selected()} fallback="Apps">{app =>
    <span class="app-breadcrumb"><button type="button" aria-label="Back to apps" onClick={() => setManaging('')}>Apps</button><span aria-hidden="true">/</span><span aria-current="page">{app().manifest.name}</span></span>
  }</Show>}><div class="apps-panel">
    <Show when={selected()} keyed>{app => <AppAppearanceEditor app={app} rpc={props.rpc} close={() => setManaging('')} saved={async () => {await refetch(); props.onChange?.();}}/>}</Show>
    <Show when={!managing()}>
    <p>Apps run inside Hydra with their own data and files.</p>
    <Show when={!apps.error}><Show when={apps()?.length} fallback={<p>No apps installed yet.</p>}><ul><For each={apps()}>{app => <li>
      <div class="app-list-name"><TabIcon url={appUrl(app.id)} size={24}/><div><strong>{app.manifest.name}</strong><small>{app.manifest.version}</small></div></div>
      <div><Button disabled={busy()} onClick={() => void run(() => props.open(app))}>Open app</Button>
      <Show when={props.place}><Button disabled={busy()} onClick={() => void run(() => props.place!(app))}>Add to whiteboard</Button></Show>
      <Button variant="ghost" disabled={busy()} onClick={() => setManaging(app.id)}>Manage</Button>
      <Button variant="ghost" disabled={busy()} onClick={() => setUpdating(app.id)}>Update code</Button></div>
    </li>}</For></ul></Show></Show>
    <form onSubmit={event => {event.preventDefault(); requestInstall();}}>
      <h3>{updating() ? 'Update app' : 'Install app'}</h3>
      <p>Install only apps you trust. App server code runs with your local user’s permissions.</p>
      <Field label="Built app directory">{field => <Input {...field} aria-label="Built app directory" placeholder="/path/to/my-app/.hydra" value={directory()} onInput={event => setDirectory(event.currentTarget.value)} required/>}</Field>
      <Button type="submit" variant="primary" disabled={busy() || !directory().trim()}>{busy() ? 'Installing…' : updating() ? 'Update app' : 'Install app'}</Button>
      <Show when={updating()}><Button variant="ghost" type="button" onClick={() => setUpdating('')}>Cancel update</Button></Show>
    </form></Show>
    <Show when={error() || apps.error}><p role="alert">{error() || String(apps.error)}</p></Show>
  </div>{consent.view()}</Dialog>;
}
