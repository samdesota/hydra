import type {ImplementationRun, Review, Session} from './model';

export type AgentSnapshot = {sessions: Session[]; runs: ImplementationRun[]; reviews: Review[]};
export type AgentEvent =
  | {kind: 'idle' | 'waiting'; key: string; sessionId: string; taskId: string}
  | {kind: 'summary_ready' | 'summary_failed'; key: string; reviewId: string; taskId: string};

const generating = new Set(['queued', 'generating']);

/** Transitions worth a desktop notification. The first snapshot is a baseline and never notifies. */
export function notificationEvents(previous: AgentSnapshot | undefined, next: AgentSnapshot): AgentEvent[] {
  if (!previous) return [];
  const events: AgentEvent[] = [];
  const sessions = new Map(previous.sessions.map(row => [row.id, row]));
  for (const session of next.sessions) {
    const before = sessions.get(session.id);
    if (session.state !== 'running' || before?.state !== 'running' || before.activity !== 'working') continue;
    if (session.activity === 'idle' || session.activity === 'waiting') events.push({kind: session.activity, key: `session:${session.id}`, sessionId: session.id, taskId: session.taskId});
  }
  const reviews = new Map(previous.reviews.map(row => [row.id, row]));
  for (const review of next.reviews) {
    const before = reviews.get(review.id);
    if (!before || !generating.has(before.state)) continue;
    if (review.state === 'ready') events.push({kind: 'summary_ready', key: `review:${review.id}`, reviewId: review.id, taskId: review.taskId});
    if (review.state === 'failed') events.push({kind: 'summary_failed', key: `review:${review.id}`, reviewId: review.id, taskId: review.taskId});
  }
  return events;
}

/**
 * Decides an idle notification once Factory has had time to receive a completion report.
 * A submitted implementation is followed by a summary notification instead, so the idle one is suppressed.
 * `wait` means the run is still `implementing`: the completion may not have been processed yet.
 */
export function idleDecision(sessionId: string, snapshot: AgentSnapshot): 'notify' | 'suppress' | 'wait' {
  const session = snapshot.sessions.find(row => row.id === sessionId);
  if (!session || session.state !== 'running' || session.activity !== 'idle') return 'suppress';
  if (snapshot.reviews.some(row => row.sessionId === sessionId && generating.has(row.state))) return 'suppress';
  const runs = snapshot.runs.filter(row => row.sessionId === sessionId);
  if (runs.some(row => row.state === 'reviewing')) return 'suppress';
  if (runs.some(row => row.state === 'implementing')) return 'wait';
  return 'notify';
}

export function notificationBody(kind: AgentEvent['kind']): string {
  return {idle: 'Agent finished and is waiting for you.', waiting: 'Agent needs your input.', summary_ready: 'Change summary is ready to review.', summary_failed: 'Change summary failed.'}[kind];
}
