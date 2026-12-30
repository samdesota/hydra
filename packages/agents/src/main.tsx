import {SpellingTextarea} from './spelling-textarea';
import {writeApprovalPreference} from './approval-preference';
import type {ApprovalModeValue} from './approval-mode';
import {ComposerBar} from './composer-bar';
import {AddMenu} from './folder-controls';
import {ConversationLinkContext} from './conversation-link';
import {For, Show, createSignal, onCleanup, onMount} from 'solid-js';
import {createStore, reconcile} from 'solid-js/store';
import {api, watch} from './client';
import {AccountsDialog} from './accounts';
import {integrationsAvailable} from './integrations';
import {Icon} from '../../browser/ui/design-system/icons';
import {Setup} from './setup';
import {fetchProviders, readCachedProviders} from './providers';
import {MenuSelect} from '../../browser/ui/design-system/menu-select';
import {ModelEffortSelect, effortFor, rememberEffort} from './effort';
import {TurnView} from './turn';
import {ApprovalGroup} from './approval-group';
import {readDraft, writeDraft} from './draft';
import {ComposerAttachmentList, attachmentEvents, composerAttachments} from './attachments';
import type {Session, Turn, Work, WhiteboardContext} from './types';
import {scrollFollower, type ScrollFollower} from './scroll-follow';

const providerNames: Record<string, string> = {codex: 'Codex', anthropic: 'Claude', open: 'Ollama'};
const basename = (folder: string) => folder.split('/').filter(Boolean).at(-1) || folder;
type Snapshot = {session: Session; turns: Turn[]};
function Conversation(props: {id: string; initial?: Snapshot; title: (title: string) => void; embedded?: boolean; beforeSend?: () => Promise<void>}) {
  const [state, setState] = createStore<{session?: Session; turns: Turn[]; work: Record<string, Work[]>}>({turns: [], work: {}});
  const [changingMode, setChangingMode] = createSignal(false), [changingModel, setChangingModel] = createSignal(false), [changingEffort, setChangingEffort] = createSignal(false);
  const [providers, setProviders] = createSignal(readCachedProviders());
  // Only the conversation's own provider: switching between Codex and Claude
  // would lose the provider's history. Keep the current model listed even if
  // the catalog no longer offers it.
  const modelOptions = () => {
    const session = state.session; if (!session) return [];
    const models = providers().find(provider => provider.id === session.provider)?.models || [];
    const options = models.map(model => ({value: model.id, label: model.name}));
    return session.model && !options.some(option => option.value === session.model) ? [{value: session.model, label: session.model}, ...options] : options;
  };
  const catalogModel = (model = state.session?.model) => providers().find(provider => provider.id === state.session?.provider)?.models.find(entry => entry.id === model);
  const [error, setError] = createSignal('');
  const [prompt, updatePrompt] = createSignal(readDraft(props.id)), [sending, setSending] = createSignal(false), [older, setOlder] = createSignal(false);
  function setPrompt(value: string) {updatePrompt(value); writeDraft(props.id, value);}
  const attachments = composerAttachments(message => setError(message));
  const drop = attachmentEvents(attachments, () => false);
  const canSend = () => !sending() && !attachments.uploading() && !attachments.failed() && (!!prompt().trim() || attachments.items.length > 0);
  const pendingApprovals = () => state.turns.filter(turn => turn.status === 'running').flatMap(turn =>
    (state.work[turn.id] || []).filter(item => item.kind === 'approval' && item.status === 'pending'));
  const offerIntegrations = integrationsAvailable();
  const [accountIds, setAccountIds] = createSignal<string[]>([]), [integrations, setIntegrations] = createSignal(false);
  async function changeAccounts(connectionIds: string[]) {await api(`/sessions/${props.id}/accounts`, {connectionIds}); setAccountIds(connectionIds);}
  const [workErrors, setWorkErrors] = createStore<Record<string, string>>({});
  const [moreWork, setMoreWork] = createStore<Record<string, boolean>>({});
  const pages = new Map<string, number>(), loading = new Set<string>();
  const abort = new AbortController();
  let container!: HTMLDivElement;
  const scrollRoot = () => (props.embedded ? container?.querySelector('.transcript') : container?.closest('.agent-host')) as HTMLElement | null;
  let scroller: ScrollFollower | undefined;
  const follow = () => scroller?.follow();
  const [moreBelow, setMoreBelow] = createSignal(false);
  // A new turn follows only the first stretch of its response, then holds so the
  // reader starts at its top; the "…" control jumps to the latest output.
  const followTurn = (id: string) => scroller?.followTurn(() => {
    const turn = container.querySelector(`.turn[data-turn-id="${CSS.escape(id)}"]`);
    if (!turn) return undefined;
    // The response begins below the prompt and its attachments.
    const prompt = [...turn.querySelectorAll('.user-message, .turn-attachments')].at(-1);
    const start = prompt ? prompt.getBoundingClientRect().bottom : turn.getBoundingClientRect().top;
    return turn.getBoundingClientRect().bottom - start;
  });
  let cursor = 0, retry: ReturnType<typeof setTimeout> | undefined, requestId = crypto.randomUUID(), previousPrompt = '';
  const active = () => state.turns.some(turn => turn.status === 'running');
  // The agent has paused while its background work runs; it can take a message.
  const [waiting, setWaiting] = createSignal(false);
  const background = () => active() && waiting(), busy = () => active() && !waiting();
  function mergeTurns(incoming: Turn[]) {
    const rows = new Map(state.turns.map(row => [row.id, {...row}]));
    for (const row of incoming) rows.set(row.id, row);
    setState('turns', reconcile([...rows.values()].sort((a, b) => a.number - b.number)));
  }
  function mergeWork(turnId: string, incoming: Work[]) {
    const rows = new Map((state.work[turnId] || []).map(row => [row.id, {...row}]));
    for (const row of incoming) rows.set(row.id, row);
    setState('work', turnId, reconcile([...rows.values()].sort((a, b) => a.position - b.position)));
  }
  async function loadWork(turnId: string, next = false) {
    if (loading.has(turnId) || (pages.has(turnId) && !next && !workErrors[turnId])) return;
    loading.add(turnId); setWorkErrors(turnId, '');
    try {
      const rows = await api<Work[]>(`/sessions/${props.id}/work/${turnId}?after=${pages.get(turnId) || 0}`);
      mergeWork(turnId, rows); pages.set(turnId, rows.at(-1)?.position || pages.get(turnId) || 0); setMoreWork(turnId, rows.length === 100);
    } catch (error) {setWorkErrors(turnId, String(error));} finally {loading.delete(turnId);}
  }
  async function stream() {
    if (abort.signal.aborted) return;
    try {
      await watch(props.id, cursor, abort.signal, event => {
        if (event.sequence <= cursor) return;
        if (event.type === 'turn') {
          const started = !state.turns.some(turn => turn.id === event.turn.id);
          mergeTurns([event.turn]); setWaiting(false);
          if (started) followTurn(event.turn.id);
          if (event.turn.status !== 'running' && event.turn.status !== 'cancelled') {
            setState('work', event.turn.id, []); pages.delete(event.turn.id); setMoreWork(event.turn.id, false);
          }
        }
        else if (event.type === 'waiting') setWaiting(event.waiting);
        else if (event.type === 'session') {setState('session', 'title', event.title); props.title(event.title);}
        else mergeWork(event.item.turnId, [event.item]);
        cursor = event.sequence; follow();
      });
    } catch {}
    if (!abort.signal.aborted) retry = setTimeout(stream, 1500);
  }
  async function load() {
    try {
      const snapshot = props.initial || await api<Snapshot>(`/sessions/${props.id}`);
      if (abort.signal.aborted) return;
      setState('session', snapshot.session); setWaiting(!!snapshot.session.waiting); mergeTurns(snapshot.turns); setOlder(snapshot.turns.length === 30);
      setAccountIds(await api<string[]>(`/sessions/${props.id}/accounts`));
      props.title(snapshot.session.title); cursor = snapshot.session.cursor;
      for (const turn of snapshot.turns.filter(t => t.status === 'running')) {
        do {await loadWork(turn.id, pages.has(turn.id));} while (moreWork[turn.id] && !workErrors[turn.id] && !abort.signal.aborted);
      }
      // An opened conversation shows its latest output, or the start of the turn still being written.
      const running = state.turns.filter(turn => turn.status === 'running').at(-1);
      if (running) followTurn(running.id); else follow();
      void stream();
    } catch (error) {setError(String(error));}
  }
  async function loadOlder() {
    try {const {turns: rows} = await api<{turns: Turn[]}>(`/sessions/${props.id}?before=${state.turns[0]?.number}`);
      mergeTurns(rows); setOlder(rows.length === 30);
    } catch (error) {setError(String(error));}
  }
  async function send(event: Event) {
    event.preventDefault(); if (busy() || !canSend()) return;
    setSending(true); setError('');
    const sentPrompt = prompt(), sentAttachments = attachments.payload();
    // A retry reuses the request ID only when the message is unchanged.
    const signature = JSON.stringify([sentPrompt, sentAttachments.map(file => file.id)]);
    if (previousPrompt && previousPrompt !== signature) requestId = crypto.randomUUID();
    previousPrompt = signature;
    try {
      await props.beforeSend?.();
      const turn = await api<Turn>(`/sessions/${props.id}/turns`, {id: requestId, prompt: sentPrompt, attachments: sentAttachments});
      attachments.sent(sentAttachments.map(file => file.id));
      const started = !state.turns.some(row => row.id === turn.id);
      mergeTurns([turn]); if (started) followTurn(turn.id);
      if (prompt() === sentPrompt) setPrompt(''); requestId = crypto.randomUUID(); previousPrompt = '';
    } catch (error) {setError(String(error));} finally {setSending(false);}
  }
  async function changeApprovalMode(approvalsReviewer: ApprovalModeValue) {
    if (active() || changingMode()) return;
    setChangingMode(true); setError('');
    try {
      await api(`/sessions/${props.id}/approval-mode`, {approvalsReviewer});
      setState('session', 'approvalsReviewer', approvalsReviewer);
      writeApprovalPreference(approvalsReviewer);
    } catch (error) {setError(String(error));} finally {setChangingMode(false);}
  }
  async function changeModel(model: string) {
    if (active() || changingModel() || model === state.session?.model) return;
    setChangingModel(true); setError('');
    try {
      await api(`/sessions/${props.id}/model`, {model});
      setState('session', 'model', model);
      // Keep the effort when the new model supports it; otherwise use its default.
      const current = state.session?.effort || '', next = effortFor(catalogModel(model), current);
      if (next !== current) {await api(`/sessions/${props.id}/effort`, {effort: next}); setState('session', 'effort', next);}
    } catch (error) {setError(String(error));} finally {setChangingModel(false);}
  }
  async function changeEffort(effort: string) {
    if (active() || changingEffort() || effort === (state.session?.effort || '')) return;
    setChangingEffort(true); setError('');
    try {
      await api(`/sessions/${props.id}/effort`, {effort});
      setState('session', 'effort', effort);
      rememberEffort(effort);
    } catch (error) {setError(String(error));} finally {setChangingEffort(false);}
  }
  async function stop() {try {await api(`/sessions/${props.id}/cancel`, {});} catch (error) {setError(String(error));}}
  const contentResize = new ResizeObserver(follow);
  onMount(() => {const root = scrollRoot(); if (root) scroller = scrollFollower(root, {moreBelow: setMoreBelow}); contentResize.observe(container.querySelector('.transcript-content')!);
    // The model list only feeds the picker; the transcript comes first.
    void load().then(() => fetchProviders()).then(setProviders, () => {});});
  onCleanup(() => {abort.abort(); clearTimeout(retry); contentResize.disconnect(); scroller?.dispose();});
  return <div class="conversation" ref={container}>
    <main class="transcript"><div class="transcript-content"><Show when={older()}><button class="subtle" onClick={loadOlder}>Load earlier turns</button></Show>
      <For each={state.turns}>{turn => <TurnView turn={turn} background={background()} sessionId={props.id} work={state.work[turn.id] || []}
        load={() => loadWork(turn.id, !!pages.has(turn.id) && !!moreWork[turn.id])} more={!!moreWork[turn.id]} error={workErrors[turn.id] || ''}/>}</For>
      <Show when={error()}><p class="error" role="alert">{error()}</p></Show>
    </div></main>
    <footer><Show when={active() && moreBelow()}>
      <button type="button" class="more-below" aria-label="Scroll to latest output" title="Scroll to latest output" onClick={() => scroller?.toBottom()}>…</button>
    </Show><Show when={pendingApprovals().length} fallback={<form class="composer" classList={{'is-dragging': drop.dragging()}} onSubmit={send} onPaste={drop.onPaste} onDragOver={drop.onDragOver} onDragLeave={drop.onDragLeave} onDrop={drop.onDrop}>
      <ComposerAttachmentList attachments={attachments}/><SpellingTextarea aria-label="Message agent" placeholder="Follow up with your agent…" rows={2} value={prompt()} onInput={e => setPrompt(e.currentTarget.value)}
      onKeyDown={e => {if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send(e);}}/>
      <ComposerBar integrations={offerIntegrations() ? {count: accountIds().length, open: () => setIntegrations(true)} : undefined} status={background() ? 'Background work running' : active() ? 'Agent is working' : '⌘ Enter to send'}
        model={<Show when={modelOptions().length} fallback={<span class="pill" title={`${providerNames[state.session?.provider || ''] || state.session?.provider || 'Agent'} model`}>{state.session?.model || 'Default model'}</span>}>
          <ModelEffortSelect label="Model" value={state.session?.model || ''} placeholder="Default model" disabled={active() || sending() || changingModel() || changingEffort()} options={modelOptions()} onModel={value => void changeModel(value)}
            model={catalogModel()} effort={state.session?.effort || ''} onEffort={value => void changeEffort(value)}/>
        </Show>}
        approval={['codex', 'anthropic'].includes(state.session?.provider || '') ? {value: state.session?.approvalsReviewer || 'user', disabled: active() || sending() || changingMode(), onChange: changeApprovalMode} : undefined}
        context={<><Show when={state.session?.folders.length}><div class="pill-group" role="group" aria-label="Working folders">
          <span class="pill" title={state.session!.folders.join('\n')}><Icon name="folder" size={14}/>{basename(state.session!.folders[0])}<Show when={state.session!.folders.length > 1}><small>+{state.session!.folders.length - 1}</small></Show></span>
        </div></Show><AddMenu attachments={attachments}/></>}>
        <Show when={active()}>
          <button type="button" class="send-button stop-button" classList={{'is-secondary': background()}} aria-label="Stop" title="Stop" onClick={stop}><svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="2"/></svg></button>
        </Show>
        <Show when={!busy()}><button class="primary send-button" aria-label="Send" title="Send" disabled={!canSend()}><Icon name="arrow" class="point-up" size={16}/></button></Show>
      </ComposerBar>
    </form>}>
      <div class="approval-dock"><div class="approval-dock-content"><ApprovalGroup sessionId={props.id} items={pendingApprovals()} stop={stop}/></div>
      </div>
    </Show><div class="accounts-control"><AccountsDialog open={integrations()} onClose={() => setIntegrations(false)} selected={accountIds()} change={changeAccounts}/></div></footer>
  </div>;
}
export function AgentView(props: {openLink?: (url: string) => void; id: string; title: (title: string) => void; open: (id: string) => void; whiteboard?: WhiteboardContext; beforeSend?: () => Promise<void>}) {
  const [exists, setExists] = createSignal(false), [ready, setReady] = createSignal(false), [error, setError] = createSignal('');
  // Opening the conversation reuses the snapshot that proved it exists.
  let initial: Snapshot | undefined;
  async function load() {
    try {initial = await api<Snapshot>(`/sessions/${props.id}`); setExists(true); setReady(true); setError('');}
    catch (error) {if (String(error).includes('Session not found.')) {setExists(false); setReady(true); setError('');} else setError(String(error));}
  }
  onMount(load);
  return <ConversationLinkContext.Provider value={props.openLink}><div class="agent-app" classList={{'agent-embedded': !!props.whiteboard}}><Show when={error()}><p role="alert" class="error">{error()}</p><button onClick={load}>Retry worker connection</button></Show>
    <Show when={ready()} fallback={<p class="muted">Connecting to the browser worker…</p>}>
      <Show when={exists()} fallback={<Setup id={props.id} whiteboard={props.whiteboard} beforeSend={props.beforeSend} open={props.open} created={session => {props.title(session.title); setExists(true);}}/>}>
        <Conversation id={props.id} initial={initial} embedded={!!props.whiteboard} beforeSend={props.beforeSend} title={props.title}/>
      </Show>
    </Show></div></ConversationLinkContext.Provider>;
}
