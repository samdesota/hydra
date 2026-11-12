import {z} from 'zod';
import {CHUNK_SIZE} from '../src/bridge.ts';

// Expired transfers are discarded, never partially applied to the database.
// Bound abandoned uploads rather than allowing a renderer to exhaust the worker.
const MAX_TRANSFER = 160 * 1024 * 1024, MAX_BUFFERED = 320 * 1024 * 1024;
const requestSchema = z.object({id: z.uuid(), offset: z.number().int().nonnegative().optional(), data: z.string().max(CHUNK_SIZE).optional()});
export function createBoardBridge(call: (input: unknown) => Promise<unknown>, prefix = '/whiteboards') {
  const transfers = new Map<string, {data: string; output: boolean; touched: number}>();
  function page(id: string, offset: number) {
    const entry = transfers.get(id);
    if (!entry?.output || offset > entry.data.length) throw new Error('Whiteboard transfer expired. Please retry.');
    entry.touched = Date.now();
    const next = Math.min(offset + CHUNK_SIZE, entry.data.length);
    return {data: entry.data.slice(offset, next), next, done: next === entry.data.length};
  }
  return async ({path, body}: {path: string; body?: unknown}) => {
    const {id, offset, data} = requestSchema.parse(body);
    for (const [key, entry] of transfers) if (Date.now() - entry.touched > 120_000) transfers.delete(key);
    if (path === `${prefix}/release`) {transfers.delete(id); return null;}
    if (path === `${prefix}/upload`) {
      if (offset === undefined || data === undefined) throw new Error('Invalid whiteboard upload.');
      const entry = transfers.get(id) || {data: '', output: false, touched: Date.now()};
      if (entry.output || offset !== entry.data.length) throw new Error('Invalid whiteboard upload offset.');
      const total = [...transfers.values()].reduce((sum, value) => sum + value.data.length, 0) + data.length;
      if (entry.data.length + data.length > MAX_TRANSFER || total > MAX_BUFFERED || (!transfers.has(id) && transfers.size >= 32))
        throw new Error('Whiteboard transfer is too large. Original data has been preserved.');
      entry.data += data; entry.touched = Date.now(); transfers.set(id, entry); return null;
    }
    if (path === `${prefix}/call`) {
      const entry = transfers.get(id);
      if (!entry || entry.output) throw new Error('Whiteboard transfer expired. Please retry.');
      const input = JSON.parse(entry.data);
      transfers.delete(id);
      const output = JSON.stringify(await call(input));
      if (output.length > MAX_TRANSFER) throw new Error('Whiteboard response is too large. Original data has been preserved.');
      transfers.set(id, {data: output, output: true, touched: Date.now()});
      return page(id, 0);
    }
    if (path === `${prefix}/download` && offset !== undefined) return page(id, offset);
    throw new Error('Unknown whiteboard request.');
  };
}
