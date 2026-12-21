import net from 'node:net';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

// A session may retain its private socket, but calls require an active turn.
// Deactivating revokes access until the next turn supplies a fresh context.
export async function openWhiteboardMcp(context, {idleMs = 60000} = {}) {
  let active = context;
  const tools = context.tools.map(({requiresApproval: _requiresApproval, ...tool}) => tool);
  const directory = await mkdtemp(path.join(tmpdir(), 'hydra-wb-'));
  const socketPath = path.join(directory, 'rpc'), token = randomUUID(), connections = new Set();
  const server = net.createServer(socket => {
    connections.add(socket); socket.on('close', () => connections.delete(socket));
    socket.on('error', () => {}); socket.setTimeout(idleMs, () => socket.destroy());
    let buffer = '', handled = false;
    socket.setEncoding('utf8');
    socket.on('data', async chunk => {
      if (handled) return;
      buffer += chunk;
      if (buffer.length > 9_000_000) {socket.destroy(); return;}
      if (!buffer.includes('\n')) return;
      handled = true;
      // A call may wait for the user's approval. The turn bounds it instead:
      // ending the turn rejects the call, and close() destroys its socket.
      socket.setTimeout(0);
      try {
        const input = JSON.parse(buffer.slice(0, buffer.indexOf('\n')));
        if (input.token !== token) throw new Error('Invalid whiteboard capability.');
        const current = active;
        if (input.method !== 'list' && !current) throw new Error('No active whiteboard turn.');
        const result = input.method === 'list' ? tools : await current.call(input.name, input.arguments);
        socket.end(JSON.stringify({result}) + '\n');
      } catch (error) {socket.end(JSON.stringify({error: error.message}) + '\n');}
    });
  });
  try {await new Promise((resolve, reject) => {server.once('error', reject); server.listen(socketPath, resolve);});}
  catch (error) {await rm(directory, {recursive: true, force: true}); throw error;}
  return {config: {command: process.execPath, args: [fileURLToPath(new URL('./whiteboard-mcp-bridge.mjs', import.meta.url)), socketPath, token, String(idleMs)]},
    activate(value) {active = value;}, deactivate() {active = undefined;},
    async close() {active = undefined;for (const socket of connections) socket.destroy(); await new Promise(resolve => server.close(resolve)); await rm(directory, {recursive: true, force: true});}};
}
