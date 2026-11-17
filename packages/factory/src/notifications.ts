import {createEffect, createSignal, onCleanup} from 'solid-js';
import type {ImplementationRun, Review, Session, Task} from './model';
import {idleDecision, notificationBody, notificationEvents, type AgentEvent, type AgentSnapshot} from './notification-events';

const supported = typeof Notification !== 'undefined';
// The review queue polls once a second; give it time to receive a completion report before deciding.
const idleDelay = 2500, idleRecheck = 1000, idleLimit = 20000;

export function notificationPermission() {
  const [permission, setPermission] = createSignal<NotificationPermission | 'unsupported'>(supported ? Notification.permission : 'unsupported');
  return {permission, async request() {if (supported) setPermission(await Notification.requestPermission());}};
}

export function useAgentNotifications(props: {sessions: () => Session[] | undefined; runs: () => ImplementationRun[] | undefined; reviews: () => Review[] | undefined; tasks: () => Task[] | undefined; open: (task: Task) => void}) {
  let previous: AgentSnapshot | undefined;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const current = (): AgentSnapshot => ({sessions: props.sessions() || [], runs: props.runs() || [], reviews: props.reviews() || []});
  function show(event: AgentEvent) {
    if (!supported || Notification.permission !== 'granted' || (document.visibilityState === 'visible' && document.hasFocus())) return;
    const task = props.tasks()?.find(row => row.id === event.taskId);
    const notification = new Notification(task ? `FAC-${task.number} ${task.title}` : 'Factory', {body: notificationBody(event.kind), tag: event.key});
    notification.onclick = () => {window.focus(); notification.close(); if (task) props.open(task);};
  }
  function settleIdle(event: AgentEvent & {sessionId: string}, started: number) {
    timers.delete(event.key);
    const decision = idleDecision(event.sessionId, current());
    if (decision === 'wait' && Date.now() - started < idleLimit) {timers.set(event.key, setTimeout(() => settleIdle(event, started), idleRecheck)); return;}
    if (decision !== 'suppress') show(event);
  }
  createEffect(() => {
    const sessions = props.sessions(), runs = props.runs(), reviews = props.reviews();
    if (!sessions || !runs || !reviews) return;
    const next = {sessions, runs, reviews};
    for (const event of notificationEvents(previous, next)) {
      clearTimeout(timers.get(event.key)); timers.delete(event.key);
      if (event.kind === 'idle') {const started = Date.now(); timers.set(event.key, setTimeout(() => settleIdle(event, started), idleDelay));}
      else show(event);
    }
    previous = next;
  });
  onCleanup(() => {for (const timer of timers.values()) clearTimeout(timer);});
}
