import {outputChunk} from './terminal-stream.mjs';
// A detached, per-session host owns the PTY and Codex runtime, not the web server.
import net from 'node:net';
import {chmod, unlink} from 'node:fs/promises';
import {spawn} from 'node-pty';
import {pathToFileURL} from 'node:url';
import {createAgentRuntime} from './provider-runtime.mjs';
export async function runSessionHost(address, {launch = spawn, startRuntime = createAgentRuntime} = {}) {
  let runtime, pty, running = false, log = '', cols = 100, rows = 30, activity = 'unknown', threadId, completion, request, exitCode;
  const clients = new Set();
  let queue = Promise.resolve();
  const send = (socket, message) => {if (!socket.destroyed) {if (socket.writableLength > 8 * 1024 * 1024) socket.destroy(); else socket.write(JSON.stringify(message) + '\n');}};
  const emit = message => {for (const socket of clients) send(socket, message);};
  const status = () => ({running, length: log.length, cols, rows, activity, threadId, completion, request, exitCode});
  async function action(method, params) {
    if (method === 'read') return {...outputChunk(log, params.offset, params.end ?? log.length), running, exitCode};
    if (method === 'status' || method === 'watch' || method === 'unwatch') return status();
    if (method === 'runtime') {
      if (!runtime) runtime = await startRuntime(params.executable, params.cwd,
        (value, id) => {activity = value; if (id) threadId = id; emit({event: 'activity', activity, threadId});},
        value => {request = value; emit({event: 'request', request});},
        value => {completion = value; emit({event: 'completion', completion});}, params.options);
      return {args: runtime.args};
    }
    if (method === 'planning') return runtime.planningContext(params.threadId);
    if (method === 'closeRuntime') {await runtime?.close(); runtime = undefined; return {};}
    if (method === 'launch') {
      if (running) throw new Error('Session already has a running terminal.');
      const current = pty = launch(params.executable, params.args, params.options); running = true; exitCode = undefined;
      current.onData(data => {if (pty !== current) return; log += data;});
      current.onExit(result => {if (pty !== current) return; running = false; exitCode = result.exitCode;});
      return {};
    }
    if (method === 'input') {if (running) pty.write(params.data); return {};}
    if (method === 'resize') {cols = params.cols; rows = params.rows; if (running) pty.resize(cols, rows); return {};}
    if (method === 'kill') {
      if (running) await new Promise(resolve => {
        const current = pty, force = setTimeout(() => current.kill('SIGKILL'), 2000);
        current.onExit(() => {clearTimeout(force); resolve();}); current.kill(params.signal || 'SIGTERM');
      });
      return {};
    }
    if (method === 'shutdown') {
      const previous = pty; pty = undefined; if (running) previous?.kill('SIGKILL'); running = false;
      await runtime?.close(); runtime = undefined;
      setTimeout(() => {server.close(); for (const socket of clients) socket.destroy(); void unlink(address).catch(() => {});}, 25);
      return {};
    }
    throw new Error('Unknown session host request.');
  }
  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('error', () => {}); socket.on('close', () => clients.delete(socket));
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 2 * 1024 * 1024) {socket.destroy(); return;}
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        queue = queue.then(async () => {
          let message;
          try {
            message = JSON.parse(line);
            if (message.method === 'unwatch') clients.delete(socket);
            const result = await action(message.method, message.params || {});
            send(socket, {id: message.id, result});
            if (message.method === 'watch') clients.add(socket);
          } catch (error) {send(socket, {id: message?.id, error: error.message});}
        });
      }
    });
  });
  await new Promise((resolve, reject) => {server.once('error', reject); server.listen(address, resolve);});
  await chmod(address, 0o600);
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  await runSessionHost(process.argv[2]);
}
