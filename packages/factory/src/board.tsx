import {sessionActivity, sessionUnread} from './model';
import {For, Show} from 'solid-js';
import {Icon} from './icons';
import {statuses, statusNames, type Status, type Task, type Session, type Review} from './model';

export function StatusMark(props: {status: string}) {return <span class={`status-mark ${props.status}`} aria-hidden="true">{props.status === 'done' ? '✓' : ''}</span>;}
export function TaskCard(props: {reviews?: Review[]; sessions: Session[]; selected?: boolean; task: Task; open: (task: Task) => void; draggable?: boolean; move?: (id: string, status: Status) => void}) {
  const task = () => props.task;
  let start: {x: number; y: number} | undefined;
  let dragged = false;
  let target: HTMLElement | null = null;
  function reset() {target?.classList.remove('drop-target'); target = null; start = undefined;}
  return <button class="task-card" classList={{selected: props.selected}} aria-current={props.selected ? 'true' : undefined} draggable={false} onPointerDown={e => {
    dragged = false;
    if (!props.draggable || e.button !== 0) return;
    start = {x: e.clientX, y: e.clientY}; e.currentTarget.setPointerCapture(e.pointerId);
  }} onPointerMove={e => {
    if (!start) return;
    if (!dragged && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) return;
    dragged = true; e.currentTarget.classList.add('dragging');
    target?.classList.remove('drop-target');
    target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-column]') || null;
    target?.classList.add('drop-target');
  }} onPointerUp={e => {
    const status = target?.dataset.column as Status | undefined;
    e.currentTarget.classList.remove('dragging'); reset();
    if (dragged && status) props.move?.(task().id, status);
  }} onPointerCancel={e => {e.currentTarget.classList.remove('dragging'); reset();}}
    onKeyDown={e => {
      if (!props.draggable || !e.altKey || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      const index = statuses.indexOf(task().status as Status) + (e.key === 'ArrowRight' ? 1 : -1);
      if (statuses[index]) {e.preventDefault(); props.move?.(task().id, statuses[index]);}
    }}
    title="Open task · Alt + left/right arrow to change status"
    onClick={e => {if (dragged) {e.preventDefault(); return;} props.open(task());}}>

    <div class="card-meta"><span>FAC-{task().number}</span><SessionBadge reviews={props.reviews} sessions={props.sessions} taskId={task().id}/></div>
    <div class="card-title">{task().title}</div>
    <Show when={task().description}><p class="card-description">{task().description}</p></Show>
  </button>;
}
export function Board(props: {reviews?: Review[]; sessions: Session[]; selectedId?: string; tasks: Task[]; archived: boolean; filtered: boolean; open: (task: Task) => void; create: (status: Status) => void; move: (id: string, status: Status) => void; busy: boolean}) {
  return <div class="board"><For each={statuses}>{status => {
    const rows = () => props.tasks.filter(task => task.status === status);
    return <section class="column" data-column={status} aria-label={statusNames[status]}>
      <header class="column-heading"><StatusMark status={status}/><h2>{statusNames[status]}</h2><span class="count">{rows().length}</span><Show when={!props.archived}><button class="icon-button" aria-label={`Add task to ${statusNames[status]}`} onClick={() => props.create(status)}><Icon name="plus" size={15}/></button></Show></header>
      <div class="column-cards"><For each={rows()}>{task => <TaskCard reviews={props.reviews} sessions={props.sessions} selected={props.selectedId === task.id} task={task} open={props.open} draggable={!props.archived && !props.busy} move={props.move}/>}</For>
      <Show when={!rows().length}><div class="column-empty"><span class="empty-lines"><i/><i/><i/></span><p>{props.filtered ? 'No matching tasks' : 'No tasks yet'}</p></div></Show>
      <Show when={!props.archived}><button class="add-card" onClick={() => props.create(status)}><Icon name="plus" size={14}/>Add task</button></Show></div>
    </section>;
  }}</For></div>;
}
export function TaskList(props: {reviews?: Review[]; sessions: Session[]; selectedId?: string; tasks: Task[]; open: (task: Task) => void}) {
  return <div class="task-list"><For each={statuses}>{status => {
    const rows = () => props.tasks.filter(task => task.status === status);
    return <Show when={rows().length}><section><header class="list-group"><StatusMark status={status}/>{statusNames[status]}<span class="count">{rows().length}</span></header><For each={rows()}>{task => <button class="task-row" classList={{selected: props.selectedId === task.id}} aria-current={props.selectedId === task.id ? 'true' : undefined} onClick={() => props.open(task)}><span class="row-id">FAC-{task.number}</span><span class="row-title">{task.title}</span><SessionBadge reviews={props.reviews} sessions={props.sessions} taskId={task.id}/><span class="row-date">{new Date(task.updatedAt).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}</span></button>}</For></section></Show>;
  }}</For><Show when={!props.tasks.length}><div class="list-empty"><Icon name="list" size={30}/><h2>No tasks here yet</h2><p>Create a task or adjust your filters to get started.</p></div></Show></div>;
}

function SessionBadge(props: {reviews?: Review[]; sessions: Session[]; taskId: string}) {
  const state = () => {
    const rows = props.sessions.filter(row => row.taskId === props.taskId);
    const running = rows.filter(row => sessionActivity(row) === 'working').length;
    if (running) return running > 1 ? `${running} working` : 'working';
    if (props.reviews?.some(row => row.taskId === props.taskId && ['queued', 'generating'].includes(row.state))) return 'summarizing';
    if (rows.some(row => row.state === 'starting')) return 'starting';
    for (const state of ['waiting', 'starting', 'unknown', 'idle']) if (rows.some(row => sessionActivity(row) === state)) return state;
    return rows.at(-1) ? sessionActivity(rows.at(-1)!) : undefined;
  };
  return <><Show when={props.sessions.some(row => row.taskId === props.taskId && sessionUnread(row))}><span class="unread-dot" role="img" aria-label="Unread agent response" title="Unread agent response"/></Show><Show when={state()}><span class="session-badge" title="Agent activity"><span class={`session-dot ${state()?.includes('working') ? 'working' : state()}`}/>{state()}</span></Show></>;
}
