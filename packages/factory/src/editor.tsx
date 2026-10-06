import {createSignal, onMount, onCleanup, Show, createMemo} from 'solid-js';
import type {Connection} from './client';
import {type Task, type TaskFields, type Status, type Priority} from './model';
import {marked} from 'marked';
import DOMPurify from 'dompurify';
import {Icon} from './icons';

export function TaskEditor(props: {connection: Connection; task?: Task; status?: Status; close: () => void; saved: (text: string) => void; registerLeave: (guard: ((next: () => void) => void) | undefined) => void}) {
  const task = props.task;
  const [title, setTitle] = createSignal(task?.title || '');
  const [description, setDescription] = createSignal(task?.description || '');
  const [preview, setPreview] = createSignal(false);
  const rendered = createMemo(() => DOMPurify.sanitize(marked.parse(description(), {async: false}), {USE_PROFILES: {html: true}}));
  const [busy, setBusy] = createSignal(false), [error, setError] = createSignal('');
  const [confirmClose, setConfirmClose] = createSignal(false);
  const id = task?.id || crypto.randomUUID();
  let panel!: HTMLElement;
  let leave = props.close;
  const fields = (): TaskFields => ({
    title: title(), description: description(),
    criteria: task?.criteria || '', verification: task?.verification || '',
    repository: task?.repository || props.connection.repository,
    status: (task?.status as Status) || props.status || 'todo',
    priority: (task?.priority as Priority) || 'none', labels: task?.labels || [],
  });
  const initial = JSON.stringify(fields());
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
  async function save(event: SubmitEvent) {
    event.preventDefault(); if (busy()) return;
    setBusy(true); setError('');
    try {
      if (task) await props.connection.client.dispatch('updateTask', {...fields(), id, revision: task.revision});
      else await props.connection.client.dispatch('createTask', {...fields(), id});
      props.saved(task ? `FAC-${task.number} updated` : 'Task created'); props.close();
    } catch (error) {setError(error instanceof Error ? error.message : String(error));}
    finally {setBusy(false);}
  }
  async function archive() {
    if (!task || busy()) return;
    setBusy(true); setError('');
    try {await props.connection.client.dispatch('archiveTask', {id, revision: task.revision, archived: !task.archived}); props.saved(task.archived ? 'Task restored' : 'Task archived'); props.close();}
    catch (error) {setError(String(error));} finally {setBusy(false);}
  }
  return <aside ref={panel} class="task-panel" aria-labelledby="editor-heading" onKeyDown={event => {if (event.key === 'Escape') {event.preventDefault(); close();}}}>
    <form onSubmit={save}>
      <header class="editor-header"><span class="breadcrumb"><span id="editor-heading">{task ? `FAC-${task.number}` : 'New task'}</span></span><button type="button" class="icon-button" aria-label="Close task" onClick={close}><Icon name="close"/></button></header>
      <div class="editor-scroll">
        <label class="sr-only" for="task-title">Task title</label><textarea rows="1" id="task-title" class="title-input" placeholder="Task title" required maxlength="200" value={title()} onInput={e => setTitle(e.currentTarget.value)}/>
        <div class="description-tabs" role="group" aria-label="Description mode">
          <button type="button" aria-pressed={!preview()} onClick={() => setPreview(false)}>Write</button>
          <button type="button" aria-pressed={preview()} onClick={() => setPreview(true)}>Preview</button>
        </div>
        <Show when={preview()} fallback={<><label class="sr-only" for="task-description">Description</label><textarea id="task-description" class="description-input" rows="10" placeholder="Describe the task…" maxlength="20000" value={description()} onInput={e => setDescription(e.currentTarget.value)}/></>}>
          <div class="markdown-preview" aria-label="Description preview"><Show when={description().trim()} fallback={<p class="muted">Nothing to preview yet.</p>}><div innerHTML={rendered()}/></Show></div>
        </Show>
        <Show when={error()}><div role="alert" class="error-banner">{error()}</div></Show>
      </div>
      <footer class="editor-footer"><Show when={task} fallback={<span/>}><button type="button" class="text-button" disabled={busy()} onClick={archive}><Icon name="archive"/>{task?.archived ? 'Restore task' : 'Archive task'}</button></Show><div><button type="button" class="button" onClick={close} disabled={busy()}>Cancel</button><button type="submit" class="button primary" disabled={busy() || !title().trim()}>{busy() ? 'Saving…' : task ? 'Save changes' : 'Create task'}</button></div></footer>
      <Show when={confirmClose()}><div class="discard" role="alert"><span>Discard unsaved changes?</span><button type="button" class="button" onClick={() => setConfirmClose(false)}>Keep editing</button><button type="button" class="button danger" onClick={() => leave()}>Discard</button></div></Show>
    </form>
  </aside>;
}
