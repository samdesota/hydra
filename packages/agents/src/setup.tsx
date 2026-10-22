import {For, Show, createSignal, onMount} from 'solid-js';
import {api} from './client';
import {FolderPicker} from './folder-picker';
import {Icon} from '../../browser/ui/design-system/icons';
import {MenuSelect} from '../../browser/ui/design-system/menu-select';
import type {Session} from './types';
type Provider = {id: string; name: string; models: {id: string; name: string; default?: boolean}[]};
const basename = (folder: string) => folder.split('/').filter(Boolean).at(-1) || folder;
export function Setup(props: {id: string; open: (id: string) => void; created: (session: Session) => void}) {
  const [providers, setProviders] = createSignal<Provider[]>([]), [selection, setSelection] = createSignal('');
  const [loading, setLoading] = createSignal(true), [connections, setConnections] = createSignal(false);
  const [folders, setFolders] = createSignal<string[]>([]), [prompt, setPrompt] = createSignal('');
  const [browser, setBrowser] = createSignal(false);
  const [error, setError] = createSignal(''), [busy, setBusy] = createSignal(false), [recent, setRecent] = createSignal<Session[]>([]);
  const choices = () => providers().flatMap(p => p.models.map(m => ({...m, provider: p.id, key: JSON.stringify([p.id, m.id])})));
  const selected = () => choices().find(m => m.key === selection());
  const recentFolders = () => [...new Set(recent().flatMap(s => s.folders))].filter(f => !folders().includes(f));
  let requestId = crypto.randomUUID(), previousAttempt = '';
  async function refresh() {
    setLoading(true); setError('');
    try {setProviders(await api<Provider[]>('/providers'));
      if (!selected()) setSelection(choices().find(m => m.default)?.key || choices()[0]?.key || '');
    } catch (error) {setProviders([]); setSelection(''); setError(String(error));} finally {setLoading(false);}
  }
  onMount(() => {void refresh(); void api<Session[]>('/sessions').then(setRecent).catch(error => setError(String(error)));});
  function add(folder: string) {if (folder && !folders().includes(folder)) setFolders([...folders(), folder]); setBrowser(false);}
  async function submit(event: Event) {
    event.preventDefault(); const choice = selected(); if (busy() || !prompt().trim() || !choice) return;
    setBusy(true); setError('');
    const values = {provider: choice.provider, model: choice.id, folders: folders(), prompt: prompt()};
    const signature = JSON.stringify(values);
    if (previousAttempt && previousAttempt !== signature) requestId = crypto.randomUUID();
    previousAttempt = signature;
    try {props.created(await api<Session>('/sessions', {id: requestId, sessionId: props.id, ...values}));}
    catch (error) {setError(String(error));} finally {setBusy(false);}
  }
  return <main class="setup">
    <div class="setup-welcome"><div class="agent-mark"><Icon name="layers" size={25}/></div><h1>What do you want to do?</h1></div>
    <form class="setup-dock" onSubmit={submit}>
      <Show when={connections()}><section class="provider-panel" aria-label="Connect providers"><div class="panel-heading"><h2>Connect providers</h2><button type="button" aria-label="Close provider connections" onClick={() => setConnections(false)}><Icon name="close" size={12}/></button></div>
        <p>Hydra uses your existing provider sign-ins. Sign in from a terminal, then check connections.</p>
        <dl><dt>Codex</dt><dd><code>codex login</code></dd><dt>Claude</dt><dd><code>claude auth login</code></dd><dt>Ollama</dt><dd>Start Ollama with a downloaded model.</dd></dl>
        <button type="button" disabled={loading()} onClick={refresh}>{loading() ? 'Checking…' : 'Check connections'}</button>
        <Show when={!loading()}><span class="muted">{providers().length ? providers().map(p => p.name).join(', ') + ' connected' : 'No connected providers found'}</span></Show>
      </section></Show>
      <div class="composer">
      <textarea aria-label="First prompt" placeholder="Ask anything…" value={prompt()} onInput={e => setPrompt(e.currentTarget.value)} required rows={2}
        onKeyDown={e => {if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(e);}}/>
        <div class="setup-composer-actions">
      <div class="folder-actions">
        <Show when={folders().length}><MenuSelect label="Working folders" icon="folder" caption={folders().length > 1 ? `${folders().length} folders` : folders().length ? basename(folders()[0]!) : 'No folder'} values={folders()}
          options={[...folders().map(folder => ({value: folder, label: basename(folder), description: folder, group: 'Working folders', icon: 'folder' as const})), ...recentFolders().map(folder => ({value: folder, label: basename(folder), description: folder, group: 'Recent folders', icon: 'folder' as const}))]}
          onChange={folder => folders().includes(folder) ? setFolders(folders().filter(f => f !== folder)) : add(folder)}
          action={{label: 'Browse folders…', icon: 'folder', onSelect: () => setBrowser(true)}}/>
        </Show>
        <MenuSelect label="Add folder" icon="folder-plus" iconOnly options={recentFolders().map(folder => ({value: folder, label: basename(folder), description: folder, group: 'Recent folders', icon: 'folder' as const}))} onChange={add}
          action={{label: 'Browse folders…', icon: 'folder', onSelect: () => setBrowser(true)}}/>
      </div>
<div class="model-actions">
          <MenuSelect label="Model" align="end" value={selection()} disabled={loading()} placeholder={loading() ? 'Checking connections…' : 'No models connected'}
            options={providers().flatMap(provider => provider.models.map(model => ({value: JSON.stringify([provider.id, model.id]), label: model.name, group: provider.name})))} onChange={setSelection}
            action={{label: 'Connect providers', icon: 'plus', onSelect: () => setConnections(true)}}/>
          <button class="primary send-agent" aria-label="Start agent" disabled={loading() || busy() || !prompt().trim() || !selected()}>{busy() ? '…' : <Icon name="arrow" class="point-up" size={16}/>}</button>
        </div></div>
      </div>
      <Show when={error()}><p role="alert" class="setup-error">{error()}</p></Show>
    </form>
    <Show when={browser()}><FolderPicker choose={add} close={() => setBrowser(false)}/></Show>
  </main>;
}
