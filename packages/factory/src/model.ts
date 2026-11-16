import {hydb, id, text, integer, boolean, json, type InferRow} from '@438d/hydb';
import {hyapp, createClientCommandFactory, createCommandContract} from '@438d/hyapp';
import {z} from 'zod';

export const statuses = ['todo', 'planning', 'ready_to_build', 'in_review', 'done'] as const;
export type Status = typeof statuses[number];
export const statusNames: Record<Status, string> = {todo: 'To Do', planning: 'Planning', ready_to_build: 'Ready to Build', in_review: 'In Review', done: 'Done'};
export const priorities = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type Priority = typeof priorities[number];
export const priorityNames: Record<Priority, string> = {none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent'};
export const tasks = hydb.table('tasks', {
  id: id().primaryKey(), number: integer().notNull(), title: text().notNull(),
  description: text().notNull(), criteria: text().notNull(), verification: text().notNull(),
  repository: text().notNull(), status: text().notNull(), priority: text().notNull(),
  labels: json<string[]>().notNull(), archived: boolean().notNull(),
  revision: integer().notNull(), createdAt: text().notNull(), updatedAt: text().notNull(),
});
export const counters = hydb.table('counters', {id: id().primaryKey(), value: integer().notNull()});
export const sessions = hydb.table('sessions', {
  id: id().primaryKey(), taskId: text().notNull(), kind: text().notNull(),
  state: text().notNull(), snapshot: json<{provider?: 'codex' | 'claude'; title: string; description: string; revision: number; worktree?: string; branch?: string; baseCommit?: string; baselineTree?: string; threadId?: string; cleanedAt?: string}>().notNull(),
  createdAt: text().notNull(), updatedAt: text().notNull(), endedAt: text().notNull(),
  exitCode: integer().notNull(), error: text().notNull(), activity: text(), completedTurn: text(), readTurn: text(),
});
export type Session = InferRow<typeof sessions>;
export function sessionUnread(session: Session): boolean {return !!session.completedTurn && session.completedTurn !== session.readTurn;}
export function sessionActivity(session: Session): string {
  if (session.state !== 'running') return session.state;
  return session.activity || 'unknown';
}
export const sessionQuery = hydb.query(sessions).orderBy(row => row.createdAt.asc()).many();
export type Check = {id: string; command: string[]; cwd: string; startedAt: string; endedAt: string; exitCode: number; output: string; truncated: boolean};
export type MergeResult = {state: 'pending' | 'pushed'; commit: string; remote: string; sourceCommit?: string; error: string; pushedAt?: string};
export type ScreenshotRound = {id: string; runId: string; submittedAt: string; sourceTree?: string; screenshots: string[]; reason?: string};
export type Evidence = {summary?: string; checks?: Check[]; screenshots?: string[]; screenshotRounds?: ScreenshotRound[]; merge?: MergeResult};
/** Walkthroughs saved before the change overview: diagram plus literate diff sections. */
export type LegacyWalkthrough = {commitMessage?: string; diagram: string; summary: string; sections: {title: string; body: string; references: {path: string; line: number; endLine?: number | null; side: 'old' | 'new'}[]}[]; verification: string; gaps: string[]; fileOrder: string[]};
export type FileReference = {path: string; line: number | null};
export type ChangeOverview = {commitMessage?: string; summary: string;
  components: {change: 'added' | 'changed' | 'removed'; kind: 'component' | 'thread'; name: string; body: string; files: string[]; diagram: string | null}[];
  files: {paths: string[]; label: string | null; summary: string}[];
  platformApis: {name: string; entry: string; kind: 'explicit' | 'implicit'; status: 'new' | 'extended' | 'changed' | 'deprecated' | 'removed'; breaking: boolean; body: string}[];
  weaknesses: {kind: 'defect' | 'risk'; title: string; body: string; references: FileReference[]}[];
  verification: string; fileOrder: string[]};
export type Walkthrough = ChangeOverview | LegacyWalkthrough;
export const isOverview = (value: Walkthrough): value is ChangeOverview => 'components' in value;
export const implementationRuns = hydb.table('implementationRuns', {
  id: id().primaryKey(), taskId: text().notNull(), sessionId: text().notNull(), state: text().notNull(),
  baseline: text().notNull(), context: json<{provider?: 'codex' | 'claude'; title: string; description: string; planning: string; worktree: string; threadId: string; requestId: string; rootRunId?: string}>().notNull(),
  evidence: json<Evidence>().notNull(), error: text().notNull(), createdAt: text().notNull(), updatedAt: text().notNull(),
});
export const reviews = hydb.table('reviews', {
  id: id().primaryKey(), taskId: text().notNull(), sessionId: text().notNull(), state: text().notNull(),
  sourceTree: text().notNull(), content: json<Walkthrough | null>(), threadId: text().notNull(),
  stale: boolean().notNull(), error: text().notNull(), createdAt: text().notNull(), updatedAt: text().notNull(),
});
export type ImplementationRun = InferRow<typeof implementationRuns>;
export type Review = InferRow<typeof reviews>;
export const runQuery = hydb.query(implementationRuns).orderBy(row => row.createdAt.asc()).many();
export const reviewQuery = hydb.query(reviews).orderBy(row => row.createdAt.asc()).many();
export const schema = hydb.schema({tasks, counters, sessions, implementationRuns, reviews});
export const taskQuery = hydb.query(tasks).orderBy(row => row.number.desc()).many();
export const reads = hyapp.gatewayReadRegistry({tasks: taskQuery, sessions: sessionQuery, runs: runQuery, reviews: reviewQuery});
export type Task = InferRow<typeof tasks>;
export const taskFields = z.object({
  title: z.string().trim().min(1, 'A title is required').max(200),
  description: z.string().max(20000), criteria: z.string().max(20000), verification: z.string().max(10000),
  repository: z.string().trim().max(2000), status: z.enum(statuses), priority: z.enum(priorities),
  labels: z.array(z.string().trim().min(1).max(40)).max(12),
});
export type TaskFields = z.infer<typeof taskFields>;
export const inputs = {
  markSessionRead: z.object({id: z.uuid(), turnId: z.string().min(1).max(200)}),
  createTask: taskFields.extend({id: z.uuid()}),
  updateTask: taskFields.extend({id: z.uuid(), revision: z.number().int().positive()}),
  moveTask: z.object({id: z.uuid(), revision: z.number().int().positive(), status: z.enum(statuses)}),
  archiveTask: z.object({id: z.uuid(), revision: z.number().int().positive(), archived: z.boolean()}),
};
const clientFactory = createClientCommandFactory();
export const clientCommands = hyapp.commandRegistry({
  markSessionRead: clientFactory.define({contract: createCommandContract({input: inputs.markSessionRead})}),
  createTask: clientFactory.define({contract: createCommandContract({input: inputs.createTask})}),
  updateTask: clientFactory.define({contract: createCommandContract({input: inputs.updateTask})}),
  moveTask: clientFactory.define({contract: createCommandContract({input: inputs.moveTask})}),
  archiveTask: clientFactory.define({contract: createCommandContract({input: inputs.archiveTask})}),
});
