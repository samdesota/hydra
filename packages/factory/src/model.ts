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
  state: text().notNull(), snapshot: json<{title: string; description: string; revision: number; worktree?: string; branch?: string; baseCommit?: string}>().notNull(),
  createdAt: text().notNull(), updatedAt: text().notNull(), endedAt: text().notNull(),
  exitCode: integer().notNull(), error: text().notNull(),
});
export type Session = InferRow<typeof sessions>;
export const sessionQuery = hydb.query(sessions).orderBy(row => row.createdAt.asc()).many();
export const schema = hydb.schema({tasks, counters, sessions});
export const taskQuery = hydb.query(tasks).orderBy(row => row.number.desc()).many();
export const reads = hyapp.gatewayReadRegistry({tasks: taskQuery, sessions: sessionQuery});
export type Task = InferRow<typeof tasks>;
export const taskFields = z.object({
  title: z.string().trim().min(1, 'A title is required').max(200),
  description: z.string().max(20000), criteria: z.string().max(20000), verification: z.string().max(10000),
  repository: z.string().trim().max(2000), status: z.enum(statuses), priority: z.enum(priorities),
  labels: z.array(z.string().trim().min(1).max(40)).max(12),
});
export type TaskFields = z.infer<typeof taskFields>;
export const inputs = {
  createTask: taskFields.extend({id: z.uuid()}),
  updateTask: taskFields.extend({id: z.uuid(), revision: z.number().int().positive()}),
  moveTask: z.object({id: z.uuid(), revision: z.number().int().positive(), status: z.enum(statuses)}),
  archiveTask: z.object({id: z.uuid(), revision: z.number().int().positive(), archived: z.boolean()}),
};
const clientFactory = createClientCommandFactory();
export const clientCommands = hyapp.commandRegistry({
  createTask: clientFactory.define({contract: createCommandContract({input: inputs.createTask})}),
  updateTask: clientFactory.define({contract: createCommandContract({input: inputs.updateTask})}),
  moveTask: clientFactory.define({contract: createCommandContract({input: inputs.moveTask})}),
  archiveTask: clientFactory.define({contract: createCommandContract({input: inputs.archiveTask})}),
});
