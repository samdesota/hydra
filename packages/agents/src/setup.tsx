import {SpellingTextarea} from './spelling-textarea';
import {ComposerAttachmentList, attachmentEvents, composerAttachments} from './attachments';
import {readApprovalPreference, writeApprovalPreference} from './approval-preference';
import type {ApprovalModeValue} from './approval-mode';
import {ComposerBar} from './composer-bar';
import {Show, createSignal, onMount} from 'solid-js';
import {AccountsDialog} from './accounts';
import {api} from './client';
import {integrationsAvailable} from './integrations';
import {ProviderHelp} from './provider-help';
import {FolderControls} from './folder-controls';
import {fetchAgentModelPreference, fetchProviders, preferredEffort, preferredModel, readCachedProviders, type AgentModelPreference} from './providers';
import {Icon} from '../../browser/ui/design-system/icons';
import {MenuSelect} from '../../browser/ui/design-system/menu-select';
import {ModelEffortSelect, effortFor, rememberEffort} from './effort';
import type {Session, WhiteboardContext} from './types';
export function Setup(props: {id: string; open: (id: string) => void; created: (session: Session) => void; whiteboard?: WhiteboardContext; beforeSend?: () => Promise<void>}) {
  const [approvalMode, setApprovalMode] = createSignal<ApprovalModeValue>(readApprovalPreference());
  // Cached models show at once; the picker only waits when nothing is cached.
  const cached = readCachedProviders();
  const [providers, setProviders] = createSignal(cached), [selection, setSelection] = createSignal(preferredModel(cached));
  const [modelPreference, setModelPreference] = createSignal<AgentModelPreference | null>(null);
  let modelTouched = false;
  const [checking, setChecking] = createSignal(true), [connections, setConnections] = createSignal(false);
  const loading = () => checking() && !providers().length;
  const [connectionIds, setConnectionIds] = createSignal<string[]>([]), [integrations, setIntegrations] = createSignal(false);
  const offerIntegrations = integrationsAvailable();
  const [folders, setFolders] = createSignal<string[]>([]), [prompt, setPrompt] = createSignal('');
  const [error, setError] = createSignal(''), [busy, setBusy] = createSignal(false), [recent, setRecent] = createSignal<Session[]>([]);
  const choices = () => providers().flatMap(p => p.models.map(m => ({...m, provider: p.id, key: JSON.stringify([p.id, m.id])})));
  const selected = () => choices().find(m => m.key === selection());
  // The remembered effort, narrowed to what the selected model supports.
  const [wantedEffort, setWantedEffort] = createSignal('');
  let effortTouched = false;
  const effort = () => effortFor(selected(), wantedEffort());
  // Follow the saved preference until the user picks a model here.
  const applyPreferredModel = () => {if (!modelTouched || !selected()) setSelection(preferredModel(providers(), modelPreference())); if (!effortTouched) setWantedEffort(preferredEffort(providers(), modelPreference()));};
  let requestId = crypto.randomUUID(), previousAttempt = '';
  const attachments = composerAttachments(message => setError(message));
  const drop = attachmentEvents(attachments, busy);
  const hasMessage = () => !!prompt().trim() || attachments.items.length > 0;
  const ready = () => hasMessage() && !attachments.uploading() && !attachments.failed();
  async function refresh(force = false) {
    setChecking(true); setError('');
    try {
      const fresh = await fetchProviders({refresh: force}); setProviders(fresh);
      applyPreferredModel();
    } catch (error) {setError(String(error));} finally {setChecking(false);}
  }
  onMount(() => {void fetchAgentModelPreference().then(value => {setModelPreference(value); applyPreferredModel();}, () => {}); void refresh(); void api<Session[]>('/sessions').then(setRecent).catch(error => setError(String(error)));});
  async function submit(event: Event) {
    event.preventDefault(); const choice = selected(); if (busy() || !ready() || !choice) return;
    setBusy(true); setError('');
    const values = {approvalsReviewer: ['codex', 'anthropic'].includes(choice.provider) ? approvalMode() : 'user', provider: choice.provider, model: choice.id, effort: effort(), folders: folders(), connectionIds: connectionIds(), prompt: prompt(), attachments: attachments.payload()};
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
    <form class="setup-dock" onSubmit={submit}>
      <Show when={connections()}><section class="provider-panel" aria-label="Connect providers"><div class="panel-heading"><h2>Connect providers</h2><button type="button" aria-label="Close provider connections" onClick={() => setConnections(false)}><Icon name="close" size={12}/></button></div>
        <p>Agents use your own Codex, Claude or Ollama. Hydra uses their existing sign-ins, so connect one, then check connections.</p>
        <Show when={!checking()}><ProviderHelp revision={providers()}/></Show>
        <button type="button" disabled={checking()} onClick={() => void refresh(true)}>{checking() ? 'Checking…' : 'Check connections'}</button>
        <Show when={!checking()}><span class="muted">{providers().length ? providers().map(p => p.name).join(', ') + ' connected' : 'No connected providers found'}</span></Show>
      </section></Show>
      <div class="composer" classList={{'is-dragging': drop.dragging()}} onPaste={drop.onPaste} onDragOver={drop.onDragOver} onDragLeave={drop.onDragLeave} onDrop={drop.onDrop}>
      <ComposerAttachmentList attachments={attachments}/>
      <SpellingTextarea aria-label="First prompt" placeholder="Ask anything…" value={prompt()} onInput={e => setPrompt(e.currentTarget.value)} required={!attachments.items.length} rows={2}
        onKeyDown={e => {if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(e);}}/>
        <ComposerBar integrations={offerIntegrations() ? {count: connectionIds().length, open: () => setIntegrations(true)} : undefined} status="⌘ Enter to send"
          model={<ModelEffortSelect label="Model" value={selection()} disabled={loading()} placeholder={loading() ? 'Checking connections…' : 'No models connected'}
            options={providers().flatMap(provider => provider.models.map(model => ({value: JSON.stringify([provider.id, model.id]), label: model.name, group: provider.name})))} onModel={value => {modelTouched = true; setSelection(value);}}
            model={selected()} effort={effort()} onEffort={value => {effortTouched = true; setWantedEffort(value); rememberEffort(value);}}
            action={{label: 'Connect providers', icon: 'plus', onSelect: () => setConnections(true)}}/>}
          approval={['codex', 'anthropic'].includes(selected()?.provider || '') ? {value: approvalMode(), disabled: busy(), onChange: value => {setApprovalMode(value); writeApprovalPreference(value);}} : undefined}
          context={<FolderControls folders={folders()} recent={recent().flatMap(session => session.folders)} attachments={attachments} disabled={busy()} onChange={setFolders}/>}>
          <button class="primary send-button" aria-label="Start agent" title="Start agent" disabled={loading() || busy() || !ready() || !selected()}>{busy() ? '…' : <Icon name="arrow" class="point-up" size={16}/>}</button>
        </ComposerBar>
      </div>
      <div class="accounts-control"><AccountsDialog open={integrations()} onClose={() => setIntegrations(false)} selected={connectionIds()} change={setConnectionIds}/></div>
      <Show when={error()}><p role="alert" class="setup-error">{error()}</p></Show>
    </form>
  </main>;
}
