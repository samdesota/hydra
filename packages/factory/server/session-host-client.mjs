import net from 'node:net';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {unlink} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function connectSessionHost(key, {create = true, entrypoint = fileURLToPath(new URL('./session-host.mjs', import.meta.url))} = {}) {
  const address = `/tmp/factory-${process.getuid?.() || 0}-${createHash('sha256').update(key).digest('hex').slice(0, 24)}.sock`;
  const connect = () => new Promise((resolve, reject) => {const socket = net.createConnection(address); socket.once('connect', () => {socket.off('error', reject); resolve(socket);}); socket.once('error', reject);});
  let socket;
  try {socket = await connect();} catch (error) {
    if (!create || !['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
    await unlink(address).catch(error => {if (error.code !== 'ENOENT') throw error;});
    const child = spawn(process.execPath, [entrypoint, address], {detached: true, stdio: 'ignore'});
    let spawnError; child.on('error', error => {spawnError = error;}); child.unref();
    for (let i = 0; i < 100; i++) {if (spawnError) throw spawnError; try {socket = await connect(); break;} catch {await pause(50);}}
    if (!socket) throw new Error('The persistent session host did not start.');
  }
  socket.setEncoding('utf8');
  let pollTimer, generation = 0, hostPosition = 0, needsStatus = false;
  function unavailable() {needsStatus = true; activity?.('unknown');}
  let sequence = 0, buffer = '', activity, implement, completed, output, exit, buffered = [], disconnected = false;
  const pending = new Map();
  function event(message) {
    if (message.event === 'activity') activity?.(message.activity, message.threadId);
    if (message.event === 'request') implement?.(message.request);
    if (message.event === 'completion') completed?.(message.completion);
    if (message.event === 'output') {if (output) output(message.data); else buffered.push(message);}
    if (message.event === 'exit') {if (exit) exit(message); else buffered.push(message);}
  }
  socket.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      if (message.event) {event(message); continue;}
      const request = pending.get(message.id); if (!request) continue;
      pending.delete(message.id); clearTimeout(request.timer);
      message.error ? request.reject(new Error(message.error)) : request.resolve(message.result);
    }
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    clearTimeout(pollTimer); generation++;
    for (const request of pending.values()) {clearTimeout(request.timer); request.reject(new Error('Session host disconnected.'));} pending.clear();
    if (!disconnected) unavailable();
  });
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (socket.destroyed) {reject(new Error('Session host disconnected.')); return;}
      const id = ++sequence, timer = setTimeout(() => {pending.delete(id); reject(new Error(`Session host ${method} timed out.`));}, 20000);
      pending.set(id, {resolve, reject, timer}); socket.write(JSON.stringify({id, method, params}) + '\n');
    });
  }
  function flush(kind) {const ready = buffered.filter(message => message.event === kind); buffered = buffered.filter(message => message.event !== kind); for (const message of ready) event(message);}
  return {
    status: () => call('status'),
    async runtime(executable, cwd, notify, request, completion, options) {
      activity = notify; implement = request; completed = completion;
      const result = await call('runtime', {executable, cwd, options});
      return {args: result.args, close: () => call('closeRuntime'), planningContext: threadId => call('planning', {threadId})};
    },
    async launch(executable, args, options, attach = false) {
      const current = ++generation; clearTimeout(pollTimer);
      output = undefined; exit = undefined; await call('unwatch'); buffered = [];
      if (!attach) await call('launch', {executable, args, options});
      const state = await call('watch');
      activity?.(state.activity, state.threadId); if (state.completion) completed?.(state.completion);
      // Replay native skill handoffs too; request IDs make repeated delivery safe.
      if (state.request) implement?.(state.request);
      // Hosts already running at upgrade still use push output; preserve their history.
      const legacy = typeof state.log === 'string';
      let position = attach ? 0 : hostPosition, history = legacy ? state.log : '';
      while (position < state.length) {
        const chunk = await call('read', {offset: position, end: state.length});
        history += chunk.data; position = chunk.next;
      }
      hostPosition = position;
      // On a new PTY in the same session, append only unseen host output.
      // The service log may also contain Factory notices absent from the PTY log.
      if (!attach && !legacy && history) buffered.push({event: 'output', data: history});
      async function poll() {
        if (current !== generation || socket.destroyed) return;
        try {
          const chunk = await call('read', {offset: position});
          if (current !== generation) return;
          if (needsStatus) {
            const state = await call('status');
            if (current !== generation) return;
            needsStatus = false; activity?.(state.activity, state.threadId);
          }
          hostPosition = position = chunk.next;
          if (chunk.data) event({event: 'output', data: chunk.data});
          // A final empty read establishes that every byte preceding exit was delivered.
          if (!chunk.running && !chunk.data) {event({event: 'exit', exitCode: chunk.exitCode ?? -1}); return;}
          pollTimer = setTimeout(poll, chunk.data ? 0 : 25);
        } catch {
          if (current === generation && !socket.destroyed) {
            unavailable();
            pollTimer = setTimeout(poll, 200);
          }
        }
      }
      return {history: attach || legacy ? history : undefined, cols: state.cols, rows: state.rows,
        onData(fn) {output = fn; flush('output'); if (!legacy) void poll();}, onExit(fn) {exit = fn; flush('exit'); if (legacy && !state.running) fn({exitCode: state.exitCode ?? -1});},
        write(data) {void call('input', {data}).catch(unavailable);}, resize(cols, rows) {void call('resize', {cols, rows}).catch(() => {});},
        kill(signal) {return call('kill', {signal});}};
    },
    async shutdown() {try {await call('shutdown');} finally {disconnected = true; clearTimeout(pollTimer); generation++; socket.destroy();}},
    detach() {disconnected = true; clearTimeout(pollTimer); generation++; socket.destroy();},
  };
}
