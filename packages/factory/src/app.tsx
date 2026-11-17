import {createMemo, createSignal, createEffect, For, onCleanup, onMount, Show} from 'solid-js';
import {createGatewayQuery} from '@438d/hyapp/solid';
import type {Connection} from './client';
import {taskQuery, sessionQuery, runQuery, reviewQuery, statuses, statusNames, type Task, type Status} from './model';
import {Board, TaskList} from './board';
import {TaskEditor} from './editor';
import {TerminalPool, type TerminalTarget} from './terminal-pool';
import {CaptureWidget} from '../widget/capture-widget';
import {Icon} from './icons';
import {notificationPermission, useAgentNotifications} from './notifications';

export function App(props: {connection: Connection}) {
  const runRows = createGatewayQuery(props.connection.client, runQuery);
  const reviewRows = createGatewayQuery(props.connection.client, reviewQuery);
  const sessionRows = createGatewayQuery(props.connection.client, sessionQuery);
  const query = createGatewayQuery(props.connection.client, taskQuery);
  const [view, setView] = createSignal(localStorage.getItem('factory.view') === 'board' ? 'board' : 'list');
  const [archived, setArchived] = createSignal(false), [search, setSearch] = createSignal('');
  const [statusFilter, setStatusFilter] = createSignal('all');
  const [selectedTaskId, setSelectedTaskId] = createSignal<string>();
  const [terminalTarget, setTerminalTarget] = createSignal<TerminalTarget>();
  const [editor, setEditor] = createSignal<{task?: Task; status?: Status}>();
  const [notice, setNotice] = createSignal(''), [error, setError] = createSignal(''), [busy, setBusy] = createSignal(false);
  const storedWidth = Number(localStorage.getItem('factory.panelWidth'));
  const [panelWidth, setPanelWidth] = createSignal(Number.isFinite(storedWidth) && storedWidth >= 30 && storedWidth <= 65 ? storedWidth : 42);
  const [resizing, setResizing] = createSignal(false);
  let shell!: HTMLDivElement;
  function resizePanel(width: number) {setPanelWidth(Math.max(30, Math.min(65, width)));}
  function finishResize() {
    if (!resizing()) return;
    setResizing(false);
    localStorage.setItem('factory.panelWidth', String(panelWidth()));
  }
  let searchInput!: HTMLInputElement;
  let noticeTimer: ReturnType<typeof setTimeout>;
  let opener: HTMLElement | null = null;
  const tasks = () => query.data() || [];
  let restoredTask = false;
  createEffect(() => {
    const rows = query.data();
    if (restoredTask || !rows) return;
    restoredTask = true;
    const task = rows.find(row => row.id === localStorage.getItem('factory.selectedTask'));
    if (task) {setArchived(task.archived); setEditor({task}); setSelectedTaskId(task.id);}
  });
  const filtered = () => !!search() || statusFilter() !== 'all';
  const visible = createMemo(() => tasks().filter(task => task.archived === archived() && (statusFilter() === 'all' || task.status === statusFilter()) && `FAC-${task.number} ${task.title} ${task.description}`.toLowerCase().includes(search().trim().toLowerCase())));
  function notify(text: string) {setNotice(text); clearTimeout(noticeTimer); noticeTimer = setTimeout(() => setNotice(''), 3500);}
  let requestLeave: ((next: () => void) => void) | undefined;
  function open(value: {task?: Task; status?: Status}) {
    if (value.task && selectedTaskId() === value.task.id) return;
    const next = () => {opener = document.activeElement as HTMLElement; setEditor(value); setSelectedTaskId(value.task?.id); if (value.task) localStorage.setItem('factory.selectedTask', value.task.id); else localStorage.removeItem('factory.selectedTask');};
    if (requestLeave) requestLeave(next); else next();
  }
  function close() {localStorage.removeItem('factory.selectedTask'); setEditor(undefined); setSelectedTaskId(undefined); queueMicrotask(() => opener?.isConnected && opener.focus());}
  function navigate(archive: boolean) {
    const next = () => {localStorage.removeItem('factory.selectedTask'); setEditor(undefined); setSelectedTaskId(undefined); setArchived(archive); setSearch(''); setStatusFilter('all');};
    if (requestLeave) requestLeave(next); else next();
  }
  const notifications = notificationPermission();
  useAgentNotifications({sessions: sessionRows.data, runs: runRows.data, reviews: reviewRows.data, tasks: query.data, open: task => {setArchived(task.archived); open({task});}});
  function chooseView(value: string) {setView(value); localStorage.setItem('factory.view', value);}
  async function move(id: string, status: Status) {
    const task = tasks().find(task => task.id === id); if (!task || task.status === status || busy()) return;
    setBusy(true); setError('');
    try {await props.connection.client.dispatch('moveTask', {id, status, revision: task.revision}); notify(`FAC-${task.number} moved`);}
    catch (error) {setError(String(error));} finally {setBusy(false);}
  }
  onMount(() => {
    const key = (e: KeyboardEvent) => {
      if (editor() || document.querySelector('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return;
      if (e.key.toLowerCase() === 'c') {e.preventDefault(); open({});}
      if (e.key === '/') {e.preventDefault(); searchInput.focus();}
    };
    document.addEventListener('keydown', key); onCleanup(() => {document.removeEventListener('keydown', key); clearTimeout(noticeTimer);});
  });
  return <div ref={shell} class="app-shell" classList={{'has-task-panel': !!editor(), resizing: resizing()}} style={{'--panel-width': `${panelWidth()}%`}}>
    <TerminalPool connection={props.connection} sessions={sessionRows.data()} runs={runRows.data() || []} reviews={reviewRows.data() || []} target={terminalTarget()}/>
    <CaptureWidget endpoint={location.origin} context={() => 'Factory task board'}/>
    <main><header class="topbar"><h1>{archived() ? 'Archive' : 'All tasks'}<span>{tasks().filter(t => t.archived === archived()).length}</span></h1><div class="topbar-actions"><Show when={notifications.permission() === 'default'}><button class="text-button enable-notifications" title="Notify when an agent finishes while Factory is in the background" onClick={() => void notifications.request()}><Icon name="bell"/>Enable notifications</button></Show><button class="text-button archive-navigation" onClick={() => navigate(!archived())}><Icon name={archived() ? 'board' : 'archive'}/>{archived() ? 'All tasks' : 'Archive'}</button><button class="button primary new-task" onClick={() => open({})}><Icon name="plus"/>New task</button></div></header>
      <div class="toolbar"><div class="view-switch" role="group" aria-label="Task view"><button aria-pressed={view() === 'board'} onClick={() => chooseView('board')}><Icon name="board"/>Board</button><button aria-pressed={view() === 'list'} onClick={() => chooseView('list')}><Icon name="list"/>List</button></div><span class="toolbar-divider"/><label class="search"><Icon name="search"/><input ref={searchInput} aria-label="Search tasks" placeholder="Search tasks…" value={search()} onInput={e => setSearch(e.currentTarget.value)}/><kbd>/</kbd></label><div class="filters"><Icon name="filter"/><select aria-label="Filter status" value={statusFilter()} onChange={e => setStatusFilter(e.currentTarget.value)}><option value="all">Status</option><For each={statuses}>{s => <option value={s}>{statusNames[s]}</option>}</For></select><Show when={filtered()}><button class="text-button" onClick={() => {setSearch(''); setStatusFilter('all');}}>Clear</button></Show></div></div>
      <Show when={error() || query.error()}><div class="error-banner" role="alert">{error() || 'Connection interrupted. Your saved tasks are safe.'}<button class="button" onClick={() => location.reload()}>Reconnect</button></div></Show>
      <Show when={!query.loading()} fallback={<div class="loading">Loading your workspace…</div>}><Show when={view() === 'board'} fallback={<TaskList reviews={reviewRows.data() || []} sessions={sessionRows.data() || []} selectedId={selectedTaskId()} tasks={visible()} open={task => open({task})}/>}><Board reviews={reviewRows.data() || []} sessions={sessionRows.data() || []} selectedId={selectedTaskId()} tasks={visible()} archived={archived()} filtered={filtered()} open={task => open({task})} create={status => open({status})} move={(id, status) => void move(id, status)} busy={busy()}/></Show></Show>

    </main>
    <Show when={editor()}><div class="panel-divider" role="separator" aria-label="Resize task panel" aria-orientation="vertical" aria-valuemin={30} aria-valuemax={65} aria-valuenow={Math.round(panelWidth())} aria-valuetext={`${Math.round(panelWidth())}% task panel width`} tabindex="0"
      onPointerDown={event => {if (event.button !== 0) return; event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); setResizing(true);}}
      onPointerMove={event => {if (!resizing()) return; const bounds = shell.getBoundingClientRect(); resizePanel((bounds.right - event.clientX) / bounds.width * 100);}}
      onPointerUp={event => {finishResize(); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);}}
      onPointerCancel={finishResize} onLostPointerCapture={finishResize}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        resizePanel(event.key === 'Home' ? 30 : event.key === 'End' ? 65 : panelWidth() + (event.key === 'ArrowLeft' ? 1 : -1) * (event.shiftKey ? 5 : 1));
        localStorage.setItem('factory.panelWidth', String(panelWidth()));
      }}/></Show>
    <Show when={editor()} keyed>{value => <TaskEditor terminalTarget={setTerminalTarget} runs={runRows.data() || []} reviews={reviewRows.data() || []} sessions={sessionRows.data() || []} connection={props.connection} task={value.task} status={value.status} close={close} saved={notify} persisted={id => {setSelectedTaskId(id); localStorage.setItem('factory.selectedTask', id);}} registerLeave={guard => {requestLeave = guard;}}/>}</Show><Show when={notice()}><div class="toast" role="status"><span>✓</span>{notice()}</div></Show>
  </div>;
}
