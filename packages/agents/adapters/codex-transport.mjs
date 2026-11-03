import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);

// A private app-server can span turns. The session owner controls its lifetime.
export function codexTransport({signal, config = {}}) {
  const command = process.env.HYDRA_CODEX_BIN || process.execPath;
  const args = process.env.HYDRA_CODEX_BIN ? [] : [require.resolve('@openai/codex/bin/codex.js')];
  for (const [key, value] of Object.entries(config)) args.push('-c', `${key}=${JSON.stringify(value)}`);
  const child = spawn(command, [...args, 'app-server'], {stdio: ['pipe', 'pipe', 'pipe']});
  const lines = createInterface({input: child.stdout}), pending = new Map(), queue = [];
  let next = 0, wake, failure, closed = false, stderr = '';
  const fail = error => {
    failure ||= error;
    for (const entry of pending.values()) {clearTimeout(entry.timer); entry.reject(failure);}
    pending.clear(); wake?.();
  };
  const send = message => {if (failure) throw failure; child.stdin.write(JSON.stringify(message) + '\n');};
  const stop = () => {fail(signal.reason || new Error('Stopped.')); child.kill();};
  child.stderr.on('data', chunk => {stderr = (stderr + chunk).slice(-4000);});
  child.on('error', fail); child.stdin.on('error', fail);
  child.on('exit', () => fail(new Error(`Codex app-server stopped. Update Codex and retry.${stderr ? '\n' + stderr : ''}`)));
  lines.on('line', line => {
    let message;
    try {message = JSON.parse(line);} catch {fail(new Error('Invalid Codex app-server response. Update Codex and retry.')); return;}
    if (message.method) {queue.push(message); wake?.(); return;}
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result);
  });
  signal.addEventListener('abort', stop, {once: true});
  if (signal.aborted) stop();
  return {
    get healthy() {return !closed && !failure;},
    request(method, params) {
      return new Promise((resolve, reject) => {
        const id = ++next;
        const timer = setTimeout(() => {pending.delete(id); reject(new Error(`Codex ${method} timed out. Update Codex and retry.`));}, 30000);
        pending.set(id, {resolve, reject, timer});
        try {send({id, method, params});} catch (error) {clearTimeout(timer); pending.delete(id); reject(error);}
      });
    },
    notify: (method, params) => send({method, params}),
    respond: (id, result) => send({id, result}),
    async *messages() {
      while (!closed) {
        if (queue.length) yield queue.shift();
        else if (failure) throw failure;
        else await new Promise(resolve => {wake = resolve;});
      }
    },
    close() {
      if (closed) return;
      closed = true; signal.removeEventListener('abort', stop); lines.close();
      fail(new Error('Codex connection closed.')); child.stdin.destroy(); child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 1000); timer.unref();
      child.once('exit', () => clearTimeout(timer));
    },
  };
}
