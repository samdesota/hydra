import net from 'node:net';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

// Each active turn owns a private, authenticated Unix socket. The stdio MCP
// child can access only this turn's board, without a TCP listener or file access.
export async function openWhiteboardMcp(context) {
  const directory = await mkdtemp(path.join(tmpdir(), 'hydra-wb-'));
  const socketPath = path.join(directory, 'rpc'), token = randomUUID(), connections = new Set();
  const server = net.createServer(socket => {
    connections.add(socket); socket.on('close', () => connections.delete(socket));
    socket.on('error', () => {}); socket.setTimeout(15000, () => socket.destroy());
    let buffer = '', handled = false;
    socket.setEncoding('utf8');
    socket.on('data', async chunk => {
      if (handled) return;
      buffer += chunk;
      if (buffer.length > 9_000_000) {socket.destroy(); return;}
      if (!buffer.includes('\n')) return;
      handled = true;
      try {
        const input = JSON.parse(buffer.slice(0, buffer.indexOf('\n')));
        if (input.token !== token) throw new Error('Invalid whiteboard capability.');
        const result = input.method === 'list' ? context.tools : await context.call(input.name, input.arguments);
        socket.end(JSON.stringify({result}) + '\n');
      } catch (error) {socket.end(JSON.stringify({error: error.message}) + '\n');}
    });
  });
  try {await new Promise((resolve, reject) => {server.once('error', reject); server.listen(socketPath, resolve);});}
  catch (error) {await rm(directory, {recursive: true, force: true}); throw error;}
  return {config: {command: process.execPath, args: [fileURLToPath(new URL('./whiteboard-mcp-bridge.mjs', import.meta.url)), socketPath, token]},
    async close() {for (const socket of connections) socket.destroy(); await new Promise(resolve => server.close(resolve)); await rm(directory, {recursive: true, force: true});}};
}
