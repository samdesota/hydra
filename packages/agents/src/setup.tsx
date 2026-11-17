import {SpellingTextarea} from './spelling-textarea';
import {AttachButton, ComposerAttachmentList, attachmentEvents, composerAttachments} from './attachments';
import {readApprovalPreference, writeApprovalPreference} from './approval-preference';
import {ApprovalMode, type ApprovalModeValue} from './approval-mode';
import {Show, createSignal, onMount} from 'solid-js';
import {Accounts} from './accounts';
import {api} from './client';
import {FolderControls} from './folder-controls';
import {Icon} from '../../browser/ui/design-system/icons';
import {MenuSelect} from '../../browser/ui/design-system/menu-select';
import type {Session, WhiteboardContext} from './types';
type Provider = {id: string; name: string; models: {id: string; name: string; default?: boolean}[]};
export function Setup(props: {id: string; open: (id: string) => void; created: (session: Session) => void; whiteboard?: WhiteboardContext; beforeSend?: () => Promise<void>}) {
  const [approvalMode, setApprovalMode] = createSignal<ApprovalModeValue>(readApprovalPreference());
  const [providers, setProviders] = createSignal<Provider[]>([]), [selection, setSelection] = createSignal('');
  const [loading, setLoading] = createSignal(true), [connections, setConnections] = createSignal(false);
  const [connectionIds, setConnectionIds] = createSignal<string[]>([]);
  const [folders, setFolders] = createSignal<string[]>([]), [prompt, setPrompt] = createSignal('');
  const [error, setError] = createSignal(''), [busy, setBusy] = createSignal(false), [recent, setRecent] = createSignal<Session[]>([]);
  const choices = () => providers().flatMap(p => p.models.map(m => ({...m, provider: p.id, key: JSON.stringify([p.id, m.id])})));
  const selected = () => choices().find(m => m.key === selection());
  let requestId = crypto.randomUUID(), previousAttempt = '';
  const attachments = composerAttachments(message => setError(message));
  const drop = attachmentEvents(attachments, busy);
  const hasMessage = () => !!prompt().trim() || attachments.items.length > 0;
  const ready = () => hasMessage() && !attachments.uploading() && !attachments.failed();
  async function refresh() {
    setLoading(true); setError('');
    try {setProviders(await api<Provider[]>('/providers'));
      if (!selected()) setSelection(choices().find(m => m.default)?.key || choices()[0]?.key || '');
    } catch (error) {setProviders([]); setSelection(''); setError(String(error));} finally {setLoading(false);}
  }
  onMount(() => {void refresh(); void api<Session[]>('/sessions').then(setRecent).catch(error => setError(String(error)));});
  async function submit(event: Event) {
    event.preventDefault(); const choice = selected(); if (busy() || !ready() || !choice) return;
    setBusy(true); setError('');
    const values = {approvalsReviewer: choice.provider === 'codex' ? approvalMode() : 'user', provider: choice.provider, model: choice.id, folders: folders(), connectionIds: connectionIds(), prompt: prompt(), attachments: attachments.payload()};
    const signature = JSON.stringify(values);
    if (previousAttempt && previousAttempt !== signature) requestId = crypto.randomUUID();
    previousAttempt = signature;
    try {
      await props.beforeSend?.();
      const session = await api<Session>('/sessions', {id: requestId, sessionId: props.id, ...values, ...(props.whiteboard ? {whiteboard: props.whiteboard} : {})});
      attachments.sent(values.attachments.map(file => file.id)); props.created(session);
    }
    catch (error) {setError(String(error));} finally {setBusy(false);}
  }
  return <main class="setup">
    <div class="setup-welcome"><div class="agent-mark"><Icon name="layers" size={25}/></div><h1>{props.whiteboard ? 'Talk about this whiteboard' : 'What do you want to do?'}</h1><Show when={props.whiteboard}><p class="muted">Your agent can read the notes, images, and cards around it.</p></Show></div>
    <form class="setup-dock" onSubmit={submit}>
      <Show when={connections()}><section class="provider-panel" aria-label="Connect providers"><div class="panel-heading"><h2>Connect providers</h2><button type="button" aria-label="Close provider connections" onClick={() => setConnections(false)}><Icon name="close" size={12}/></button></div>
        <p>Hydra uses your existing provider sign-ins. Sign in from a terminal, then check connections.</p>
        <dl><dt>Codex</dt><dd><code>codex login</code></dd><dt>Claude</dt><dd><code>claude auth login</code></dd><dt>Ollama</dt><dd>Start Ollama with a downloaded model.</dd></dl>
        <button type="button" disabled={loading()} onClick={refresh}>{loading() ? 'Checking…' : 'Check connections'}</button>
        <Show when={!loading()}><span class="muted">{providers().length ? providers().map(p => p.name).join(', ') + ' connected' : 'No connected providers found'}</span></Show>
      </section></Show>
      <div class="composer" classList={{'is-dragging': drop.dragging()}} onPaste={drop.onPaste} onDragOver={drop.onDragOver} onDragLeave={drop.onDragLeave} onDrop={drop.onDrop}>
      <ComposerAttachmentList attachments={attachments}/>
      <SpellingTextarea aria-label="First prompt" placeholder="Ask anything…" value={prompt()} onInput={e => setPrompt(e.currentTarget.value)} required={!attachments.items.length} rows={2}
        onKeyDown={e => {if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(e);}}/>
        <div class="setup-composer-actions">
      <div class="composer-context"><AttachButton attachments={attachments} disabled={busy()}/><FolderControls folders={folders()} recent={recent().flatMap(session => session.folders)} disabled={busy()} onChange={setFolders}/></div>
<div class="model-actions">
          <Accounts selected={connectionIds()} change={setConnectionIds}/>
          <Show when={selected()?.provider === 'codex'}><ApprovalMode value={approvalMode()} disabled={busy()} onChange={value => {setApprovalMode(value); writeApprovalPreference(value);}}/></Show>
          <MenuSelect label="Model" align="end" value={selection()} disabled={loading()} placeholder={loading() ? 'Checking connections…' : 'No models connected'}
            options={providers().flatMap(provider => provider.models.map(model => ({value: JSON.stringify([provider.id, model.id]), label: model.name, group: provider.name})))} onChange={setSelection}
            action={{label: 'Connect providers', icon: 'plus', onSelect: () => setConnections(true)}}/>
          <button class="primary send-agent" aria-label="Start agent" disabled={loading() || busy() || !ready() || !selected()}>{busy() ? '…' : <Icon name="arrow" class="point-up" size={16}/>}</button>
        </div></div>
      </div>
      <Show when={error()}><p role="alert" class="setup-error">{error()}</p></Show>
    </form>
  </main>;
}
