import {hydb} from '@438d/hydb';
import {hyapp} from '@438d/hyapp';
import {z} from 'zod';
import {defineFunctions} from '@hydra/app-kit';

// Terminals live in a separate host process, not in the app database. Each tab
// or card stores its terminal's id in its route (`/t/<id>`).
export const schema = hydb.schema({});
export const reads = hyapp.gatewayReadRegistry({});
export const commands = hyapp.commandRegistry({});

const id = z.uuid();
const size = {cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(500)};
export const terminalSummary = z.object({
  id, title: z.string(), cwd: z.string(), running: z.boolean(), exitCode: z.number().int().nullable(),
  createdAt: z.number(), viewers: z.number().int(),
}).strict();
export type TerminalSummary = z.infer<typeof terminalSummary>;
export const attachChunk = z.discriminatedUnion('type', [
  // The rendered screen and scrollback, replacing whatever the view showed.
  z.object({type: z.literal('snapshot'), data: z.string(), next: z.number().int(), ...size}).strict(),
  z.object({type: z.literal('output'), data: z.string(), offset: z.number().int(), next: z.number().int()}).strict(),
  z.object({type: z.literal('exit'), exitCode: z.number().int().nullable()}).strict(),
  // The terminal was closed (killed); nothing more will arrive.
  z.object({type: z.literal('closed')}).strict(),
]);
export type AttachChunk = z.infer<typeof attachChunk>;

export const functions = defineFunctions({
  list: {input: z.object({}).strict(), output: z.array(terminalSummary)},
  // Starts the terminal if it does not exist (or has exited and `restart` is set).
  open: {input: z.object({id, ...size, restart: z.boolean().optional()}).strict(), output: terminalSummary},
  input: {input: z.object({id, data: z.string().min(1).max(64 * 1024)}).strict(), output: z.null()},
  resize: {input: z.object({id, ...size}).strict(), output: z.null()},
  kill: {input: z.object({id}).strict(), output: z.null()},
  // Output from `offset` (0 or a stale offset yields a snapshot first). Streams
  // end after a while; reattach from the last `next`.
  attach: {input: z.object({id, offset: z.number().int().min(0)}).strict(), chunk: attachChunk, output: z.null()},
});
