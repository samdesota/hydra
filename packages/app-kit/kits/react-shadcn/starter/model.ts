import {hydb, id, text} from '@438d/hydb';
import {hyapp, createClientCommandFactory, createCommandContract} from '@438d/hyapp';
import {z} from 'zod';
import {defineFunctions} from '@hydra/app-kit';

export const notes = hydb.table('notes', {id: id().primaryKey(), title: text().notNull(), body: text().notNull()});
export const schema = hydb.schema({notes});
export const noteQuery = hydb.query(notes).orderBy(row => row.title.asc()).many();
export const reads = hyapp.gatewayReadRegistry({notes: noteQuery});
export const saveInput = z.object({id: z.uuid(), title: z.string().trim().min(1).max(120), body: z.string().max(20000)}).strict();
export const deleteInput = z.object({id: z.uuid()}).strict();
export const commands = hyapp.commandRegistry({
  saveNote: createClientCommandFactory().define({contract: createCommandContract({input: saveInput})}),
  deleteNote: createClientCommandFactory().define({contract: createCommandContract({input: deleteInput})}),
});
// Server functions: backend work that is not a single database transaction,
// such as calling third-party APIs with secrets. Implemented in server.ts.
export const functions = defineFunctions({
  noteStats: {input: z.object({}).strict(), output: z.object({notes: z.number().int(), words: z.number().int()})},
});
