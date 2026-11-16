import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineApp, implementFunctions, type AppPrincipal} from '@hydra/app-kit/server';
import {commands, functions, reads, schema, type AttachChunk, type TerminalSummary} from './model.ts';
import {createHostClient, hostAddress, launchHost, type HostConnection} from './host-client.ts';
import {runHost} from './host.ts';

// This bundle is also the terminal host's entry point: Hydra's worker imports it
// as the app's server, and `launchHost` runs it as a detached Node process.
const entry = fileURLToPath(import.meta.url);
if (process.argv[2] === '--hydra-terminal-host' && process.argv[1] && path.resolve(process.argv[1]) === entry) {
  process.umask(0o077);
  await runHost(process.argv[3]!, {onShutdown: () => process.exit(0)});
}

// One host client and one shared control connection per installation.
const clients = new Map<string, ReturnType<typeof createHostClient>>();
const controls = new Map<string, Promise<HostConnection>>();
const client = (principal: AppPrincipal) => {
  let value = clients.get(principal.installationId);
  if (!value) {value = createHostClient(hostAddress(principal.installationId), address => launchHost(entry, address)); clients.set(principal.installationId, value);}
  return value;
};
async function control(principal: AppPrincipal) {
  let connection = controls.get(principal.installationId);
  if (connection) {
    const current = await connection.catch(() => undefined);
    if (current && !current.closed) return current;
  }
  connection = client(principal).open();
  controls.set(principal.installationId, connection);
  connection.catch(() => controls.delete(principal.installationId));
  return connection;
}
const request = async <T>(principal: AppPrincipal, method: string, params: unknown) => (await control(principal)).request<T>(method, params);

export default defineApp({
  schema, migrations: [], reads, readPolicies: [], commands,
  functions: implementFunctions(functions, {
    list: ({principal}) => request<TerminalSummary[]>(principal, 'list', {}),
    open: ({principal}, input) => request<TerminalSummary>(principal, 'open', input),
    input: async ({principal}, input) => {await request(principal, 'input', input); return null;},
    resize: async ({principal}, input) => {await request(principal, 'resize', input); return null;},
    kill: async ({principal}, input) => {await request(principal, 'kill', input); return null;},
    // A dedicated host connection per view. Ends when the view goes away (the
    // signal aborts), the host closes the terminal, or the connection drops.
    async *attach({principal, signal}, {id, offset}) {
      const connection = await client(principal).open();
      const queue: AttachChunk[] = [];
      let wake: (() => void) | undefined, ended = false;
      const push = () => {const resume = wake; wake = undefined; resume?.();};
      connection.onEvent(event => {
        if (event.event === 'snapshot') queue.push({type: 'snapshot', data: event.data, next: event.next, cols: event.cols, rows: event.rows});
        else if (event.event === 'output') queue.push({type: 'output', data: event.data, offset: event.offset, next: event.next});
        else if (event.event === 'exit') queue.push({type: 'exit', exitCode: event.exitCode ?? null});
        else if (event.event === 'closed') queue.push({type: 'closed'});
        push();
      });
      connection.onClose(() => {ended = true; push();});
      const abort = () => connection.close();
      signal.addEventListener('abort', abort, {once: true});
      try {
        await connection.request('watch', {id, offset});
        for (;;) {
          while (queue.length) {
            // Coalesce consecutive output so a busy terminal sends fewer chunks.
            let chunk = queue.shift()!;
            while (chunk.type === 'output' && queue[0]?.type === 'output' && queue[0].offset === chunk.next && chunk.data.length < 64 * 1024) {
              const following = queue.shift() as Extract<AttachChunk, {type: 'output'}>;
              chunk = {...chunk, data: chunk.data + following.data, next: following.next};
            }
            yield chunk;
            if (chunk.type === 'closed') return null;
          }
          if (ended || signal.aborted) return null;
          await new Promise<void>(resolve => {wake = resolve;});
        }
      } finally {signal.removeEventListener('abort', abort); connection.close();}
    },
  }),
  assets: {authorize: () => false},
  // Removing the module ends its terminals and stops the host.
  async uninstall({principal}) {
    (await controls.get(principal.installationId)?.catch(() => undefined))?.close();
    controls.delete(principal.installationId);
    await client(principal).shutdown();
  },
});
