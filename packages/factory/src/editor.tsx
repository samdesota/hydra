import {ProviderDialog, type AgentProvider} from './provider-dialog';
import {ChangeActions} from './change-actions';
import {MergeChanges} from './merge-changes';
import {ChangeSummary} from './change-summary';
import {sessionActivity, sessionUnread} from './model';
import {createSignal, onMount, onCleanup, Show, createMemo, For} from 'solid-js';
import type {Connection} from './client';
import {taskQuery, type ImplementationRun, type Review, type Session, type Task, type TaskFields, type Status, type Priority} from './model';
import {marked} from 'marked';
import DOMPurify from 'dompurify';
import {SessionTerminal, sessionAction} from './terminal';
import {Icon} from './icons';

export function TaskEditor(props: {runs: ImplementationRun[]; reviews: Review[]; sessions: Session[]; connection: Connection; task?: Task; status?: Status; close: () => void; saved: (text: string) => void; persisted?: (id: string) => void; registerLeave: (guard: ((next: () => void) => void) | undefined) => void}) {
  const [task, setTask] = createSignal(props.task);
  const id = props.task?.id || crypto.randomUUID();
  const tabKey = `factory.task.${id}.tab`;
  const [activeTab, selectTab] = createSignal(props.task ? localStorage.getItem(tabKey) || 'details' : 'details');
  function setActiveTab(value: string) {selectTab(value); if (task()) localStorage.setItem(tabKey, value);}
  const taskSessions = () => props.sessions.filter(session => session.taskId === id);
  const sessionRun = () => props.runs.filter(row => row.sessionId === selectedSession()?.id).at(-1);
  const latestTaskRun = () => props.runs.filter(row => row.taskId === id).at(-1);
  const sessionReview = () => props.reviews.find(row => row.id === sessionRun()?.id);
  const selectedSession = () => taskSessions().find(session => session.id === activeTab());
  const [requestId, setRequestId] = createSignal<{id: string; provider: AgentProvider}>();
  const [providerDialog, setProviderDialog] = createSignal(false);
  const [title, setTitle] = createSignal(task()?.title || '');
  const [description, setDescription] = createSignal(task()?.description || '');
  const [preview, setPreview] = createSignal(false);
  const rendered = createMemo(() => DOMPurify.sanitize(marked.parse(description(), {async: false}), {USE_PROFILES: {html: true}}));
  const [busy, setBusy] = createSignal(false), [error, setError] = createSignal('');
  const [confirmClose, setConfirmClose] = createSignal(false);
  let panel!: HTMLElement;
  let leave = props.close;
  const fields = (): TaskFields => ({
    title: title(), description: description(),
    criteria: task()?.criteria || '', verification: task()?.verification || '',
    repository: task()?.repository || props.connection.repository,
    status: (task()?.status as Status) || props.status || 'todo',
    priority: (task()?.priority as Priority) || 'none', labels: task()?.labels || [],
  });
  let initial = JSON.stringify(fields());
  function requestLeave(next: () => void) {
    if (busy()) return;
    leave = next;
    if (JSON.stringify(fields()) !== initial) setConfirmClose(true);
    else next();
  }
  function close() {requestLeave(props.close);}
  onMount(() => {
    props.registerLeave(requestLeave);
    panel.querySelector<HTMLTextAreaElement>('#task-title')?.focus();
    onCleanup(() => props.registerLeave(undefined));
  });
  async function refreshTask() {
    if (!task()) return;
    const fresh = (await props.connection.client.fetch(taskQuery)).find(row => row.id === id);
    if (fresh && fresh.title === task()!.title && fresh.description === task()!.description) {
      const wasClean = JSON.stringify(fields()) === initial;
      setTask(fresh);
      if (wasClean) initial = JSON.stringify(fields());
    }
  }
  async function loadSavedTask() {
    const fresh = (await props.connection.client.fetch(taskQuery)).find(row => row.id === id);
    if (!fresh) throw new Error('Could not reload the saved task. Try again.');
    setTask(fresh); initial = JSON.stringify(fields());
    props.persisted?.(id);
    localStorage.setItem(tabKey, activeTab());
  }
  async function save(event: SubmitEvent) {
    event.preventDefault(); if (busy() || !title().trim()) return;
    const start = (event.submitter as HTMLButtonElement | null)?.value === 'start-session';
    setBusy(true); setError('');
    try {
      await refreshTask();
      const existing = !!task();
      if (existing) await props.connection.client.dispatch('updateTask', {...fields(), id, revision: task()!.revision});
      else await props.connection.client.dispatch('createTask', {...fields(), id});
      await loadSavedTask();
      props.saved(existing ? `FAC-${task()!.number} updated` : 'Task created');
      setConfirmClose(false);
      if (start) setProviderDialog(true);
    } catch (error) {setError(error instanceof Error ? error.message : String(error));}
    finally {setBusy(false);}
  }
  async function launchSession(provider: AgentProvider) {
    const sessionId = requestId()?.provider === provider ? requestId()!.id : crypto.randomUUID(); setRequestId({id: sessionId, provider});
    const session = await sessionAction(props.connection, '/api/sessions', {id: sessionId, taskId: id, revision: task()!.revision, provider});
    await loadSavedTask();
    setActiveTab(session.id); setRequestId(undefined);
  }
  async function startSession(provider: AgentProvider) {
    setProviderDialog(false);
    if (!task() || busy() || !title().trim()) return;
    setBusy(true); setError('');
    try {
      await refreshTask();
      if (JSON.stringify(fields()) !== initial) {
        await props.connection.client.dispatch('updateTask', {...fields(), id, revision: task()!.revision});
        await loadSavedTask();
        initial = JSON.stringify(fields());
      }
      await launchSession(provider);
    } catch (error) {setError(error instanceof Error ? error.message : String(error));}
    finally {setBusy(false);}
  }
  async function archive() {
    if (!task() || busy()) return;
    setBusy(true); setError('');
    try {await props.connection.client.dispatch('archiveTask', {id, revision: task()!.revision, archived: !task()!.archived}); props.saved(task()!.archived ? 'Task restored' : 'Task archived'); props.close();}
    catch (error) {setError(String(error));} finally {setBusy(false);}
  }
  return <aside ref={panel} class="task-panel" aria-labelledby="editor-heading" onKeyDown={event => {if (event.key === 'Escape') {event.preventDefault(); close();}}}>
    <form onSubmit={event => {if (activeTab() !== 'details') event.preventDefault(); else void save(event);}}>
      <header class="editor-header"><span class="breadcrumb"><span id="editor-heading">{task() ? `FAC-${task()!.number}` : 'New task'}</span></span><button type="button" class="icon-button" aria-label="Close task" onClick={close}><Icon name="close"/></button></header>
      <Show when={task()}>
        <div class="session-tabs" role="tablist" aria-label="Task tabs"><button type="button" role="tab" aria-selected={activeTab() === 'details'} onClick={() => setActiveTab('details')}>Details</button><Show when={props.runs.some(row => row.taskId === id)}><button type="button" role="tab" aria-selected={activeTab() === 'changes'} onClick={() => setActiveTab('changes')}>Change Summary</button></Show><For each={taskSessions()}>{(session, index) => <button type="button" role="tab" aria-selected={activeTab() === session.id} onClick={() => setActiveTab(session.id)}>{session.snapshot.provider === 'claude' ? 'Claude' : 'Codex'} {index() + 1}<Show when={sessionUnread(session)}><span class="unread-dot" role="img" aria-label="Unread agent response" title="Unread agent response"/></Show><span class={`session-dot ${sessionActivity(session)}`} title={sessionActivity(session)}/></button>}</For><button type="button" class="start-session" disabled={busy() || !title().trim() || task()?.archived} onClick={() => setProviderDialog(true)}>{busy() ? 'Working…' : 'Start Session'}</button></div>
      </Show>
      <Show when={activeTab() === 'details'}>
      <div class="editor-scroll">
        <label class="sr-only" for="task-title">Task title</label><textarea rows="1" id="task-title" class="title-input" placeholder="Task title" required maxlength="200" disabled={busy()} value={title()} onInput={e => setTitle(e.currentTarget.value)}/>
        <div class="description-tabs" role="group" aria-label="Description mode">
          <button type="button" aria-pressed={!preview()} onClick={() => setPreview(false)}>Write</button>
          <button type="button" aria-pressed={preview()} onClick={() => setPreview(true)}>Preview</button>
        </div>
        <Show when={preview()} fallback={<><label class="sr-only" for="task-description">Description</label><textarea id="task-description" class="description-input" rows="10" placeholder="Describe the task…" maxlength="20000" disabled={busy()} value={description()} onInput={e => setDescription(e.currentTarget.value)}/></>}>
          <div class="markdown-preview" aria-label="Description preview"><Show when={description().trim()} fallback={<p class="muted">Nothing to preview yet.</p>}><div innerHTML={rendered()}/></Show></div>
        </Show>
        <Show when={error()}><div role="alert" class="error-banner">{error()}</div></Show>
      </div>
      <footer class="editor-footer"><Show when={task()} fallback={<span/>}><button type="button" class="text-button" disabled={busy()} onClick={archive}><Icon name="archive"/>{task()?.archived ? 'Restore task' : 'Archive task'}</button></Show><div><button type="button" class="button" onClick={close} disabled={busy()}>Cancel</button><button type="submit" class="button" classList={{primary: !!task()}} disabled={busy() || !title().trim()}>{busy() ? 'Saving…' : task() ? 'Save task' : 'Create task'}</button><Show when={!task()}><button type="submit" class="button primary" value="start-session" disabled={busy() || !title().trim()}>Create task and start session</button></Show></div></footer>
      </Show>
      <Show when={activeTab() === 'changes'}><ChangeSummary connection={props.connection} runs={props.runs.filter(row => row.taskId === id)} reviews={props.reviews.filter(row => row.taskId === id)}/></Show>
      <Show when={activeTab() !== 'details' && activeTab() !== 'changes' && activeTab()} keyed>{sessionId => <Show when={selectedSession()}><SessionTerminal connection={props.connection} session={selectedSession()!} run={sessionRun()} actions={<Show when={sessionRun()}>{run => <>
        <Show when={run().id === latestTaskRun()?.id}><ChangeActions connection={props.connection} runId={run().id}/></Show>
        <Show when={sessionReview()} keyed>{review => <MergeChanges connection={props.connection} run={run()} review={review} latest={run().id === latestTaskRun()?.id}/>}</Show>
      </>}</Show>} onImplement={refreshTask}/></Show>}</Show>
      <Show when={activeTab() !== 'details' && error()}><div class="session-error" role="alert">{error()}</div></Show>
      <Show when={confirmClose()}><div class="discard" role="alert"><span>Discard unsaved changes?</span><button type="button" class="button" onClick={() => setConfirmClose(false)}>Keep editing</button><button type="button" class="button danger" onClick={() => leave()}>Discard</button></div></Show>
    </form>
  <Show when={providerDialog()}><ProviderDialog choose={provider => void startSession(provider)} close={() => setProviderDialog(false)}/></Show>
    </aside>;
}
