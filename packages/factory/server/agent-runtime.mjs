import {spawn} from 'node:child_process';
import {WebSocket} from 'ws';
import path from 'node:path';
import {packageRoot} from './paths.mjs';
import {implementationRequest} from './implementation-request.mjs';
import {codexPermissions} from './providers.mjs';
import {taskToolPath} from './task-request.mjs';

export function completedTurn(thread) {
  const turn = thread.turns?.at(-1);
  return turn?.status === 'completed' && turn.id ? `${thread.id}:${turn.id}` : undefined;
}

export function agentActivity(status) {
  if (status?.type === 'active') return status.activeFlags?.length ? 'waiting' : 'working';
  if (status?.type === 'idle') return 'idle';
  if (status?.type === 'systemError') return 'failed';
  return 'unknown';
}

// Factory creates every task worktree itself, so trust it for this app-server only.
// Trust is decided by the app-server (not the --remote TUI); a whole-table override
// avoids Codex splitting dotted paths and is never written to ~/.codex/config.toml.
export const trustArgs = cwd => ['-c', `projects={${JSON.stringify(cwd)}={trust_level="trusted"}}`];
// The --remote TUI cannot take --add-dir, so extra writable roots (the run inbox) are server config.
export const writableRootArgs = roots => roots.length ? ['-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`] : [];
// Factory's task tool, auto-approved so read-only planning (approval: never) can use it.
// MCP servers run outside the command sandbox. JSON strings are valid TOML strings.
export const taskToolArgs = inbox => inbox ? ['-c', `mcp_servers.factory={command=${JSON.stringify(process.execPath)}, args=${JSON.stringify([taskToolPath, inbox])}, default_tools_approval_mode="approve"}`] : [];

// Each terminal and its observer share a private Codex app-server. Reading another
// app-server's persisted threads cannot tell us whether those agents are working.
export async function createAgentRuntime(executable, cwd, onActivity, onImplement = () => {}, onCompleted = () => {}, {writableRoots = [], resume, taskInbox} = {}) {
  const child = spawn(executable, ['app-server', ...trustArgs(cwd), ...writableRootArgs(writableRoots), ...taskToolArgs(taskInbox), '--listen', 'ws://127.0.0.1:0'], {cwd, stdio: ['ignore', 'pipe', 'pipe']});
  let socket, timer, inspectedIdle, closed = false, sequence = 0, polling = false;
  const pending = new Map();
  function unavailable() {if (!closed) onActivity('unknown');}
  function rejectPending() {
    for (const request of pending.values()) {clearTimeout(request.timer); request.reject(new Error('Codex activity connection closed.'));}
    pending.clear();
  }
  async function close() {
    if (closed) return;
    closed = true; clearInterval(timer); rejectPending(); socket?.terminate();
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => {
        const force = setTimeout(() => child.kill('SIGKILL'), 2000);
        child.once('exit', () => {clearTimeout(force); resolve();});
        child.kill('SIGTERM');
      });
    }
  }
  child.on('exit', unavailable);
  child.on('error', unavailable);
  try {
    const address = await new Promise((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => done(new Error('Codex activity server did not start.')), 10000);
      function done(error, address) {
        clearTimeout(timeout); child.stdout.off('data', data); child.stderr.off('data', data); child.off('exit', exited); child.off('error', failed);
        error ? reject(error) : resolve(address);
      }
      function data(chunk) {
        output = (output + chunk).slice(-8192);
        const match = output.match(/listening on: (ws:\/\/127\.0\.0\.1:\d+)/);
        if (match) done(null, match[1]);
      }
      const exited = () => done(new Error('Codex activity server exited before starting.'));
      const failed = error => done(error);
      child.stdout.on('data', data); child.stderr.on('data', data); child.once('exit', exited); child.once('error', failed);
    });
    // Continue draining logs without retaining potentially sensitive prompts.
    child.stdout.resume(); child.stderr.resume();
    socket = new WebSocket(address, {handshakeTimeout: 3000});
    socket.on('error', unavailable);
    socket.on('close', () => {rejectPending(); unavailable();});
    socket.on('message', raw => {
      let message; try {message = JSON.parse(raw);} catch {return;}
      if (message.method === 'turn/completed' || message.method === 'thread/status/changed') inspectedIdle = undefined;
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id); clearTimeout(request.timer);
      message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
    });
    await new Promise((resolve, reject) => {socket.once('open', resolve); socket.once('error', reject);});
    function call(method, params, timeout = 3000) {
      return new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) return reject(new Error('Codex activity connection unavailable.'));
        const id = ++sequence;
        const timer = setTimeout(() => {pending.delete(id); reject(new Error('Codex activity request timed out.'));}, timeout);
        pending.set(id, {resolve, reject, timer});
        socket.send(JSON.stringify({id, method, params}));
      });
    }
    await call('initialize', {clientInfo: {name: 'hydra_factory', title: 'Factory activity', version: '1'}, capabilities: {experimentalApi: true}});
    socket.send(JSON.stringify({method: 'initialized'}));
    await call('skills/extraRoots/set', {extraRoots: [path.join(packageRoot, 'skills')]});
    const skills = await call('skills/list', {cwds: [cwd], forceReload: true});
    if (!skills.data.some(entry => entry.skills.some(skill => skill.name === 'implement' && skill.enabled))) {
      throw new Error('Codex could not load the Factory implement skill.');
    }
    // Load the retained thread with this session kind's permissions. The resuming
    // TUI attaches to the loaded thread and inherits them, since `--remote` resumes
    // reject permission flags and the thread otherwise keeps its earlier approval policy.
    if (resume?.threadId) await call('thread/resume', {threadId: resume.threadId, excludeTurns: true, ...codexPermissions(resume.kind)}, 30000);
    async function poll() {
      if (closed || polling) return;
      polling = true;
      try {
        const {data} = await call('thread/list', {cwd, limit: 100, useStateDbOnly: true});
        const roots = data.filter(thread => !thread.parentThreadId && thread.status.type !== 'notLoaded');
        const states = roots.map(thread => agentActivity(thread.status));
        const activity = ['working', 'waiting', 'failed', 'idle'].find(state => states.includes(state)) || 'unknown';
        if (!closed) onActivity(activity, roots[0]?.id);
        const root = roots[0];
        const idleKey = root && `${root.id}:${root.updatedAt}`;
        if (activity !== 'idle') inspectedIdle = undefined;
        else if (root && inspectedIdle !== idleKey) {
          const {thread} = await call('thread/read', {threadId: root.id, includeTurns: true});
          if (thread.status.type === 'idle') {
            inspectedIdle = idleKey;
            const completion = completedTurn(thread);
            if (completion && !closed) onCompleted(completion);
            const request = implementationRequest(thread);
            if (request && !closed) onImplement(request);
          }
        }
      } catch {unavailable();} finally {polling = false;}
    }
    timer = setInterval(() => void poll(), 750);
    return {args: ['--remote', address], close, async planningContext(threadId) {
      if (!threadId) {
        const {data} = await call('thread/list', {cwd, limit: 100, useStateDbOnly: true});
        threadId = data.find(thread => !thread.parentThreadId)?.id;
      }
      if (!threadId) throw new Error('Wait for Codex to finish its first plan before implementing.');
      const {thread} = await call('thread/read', {threadId, includeTurns: true});
      if (thread.status.type === 'active') throw new Error('Wait for the current turn to finish before implementing.');
      const text = thread.turns.flatMap(turn => turn.items).filter(item => ['agentMessage', 'userMessage', 'plan'].includes(item.type))
        .map(item => `${item.type}: ${item.text || item.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') || ''}`).join('\n\n');
      return {threadId, text};
    }};
  } catch (error) {await close(); throw error;}
}
