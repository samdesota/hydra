import {outputChunk} from './terminal-stream.mjs';
import {createTerminalMirror} from './terminal-snapshot.mjs';
import {connectSessionHost} from './session-host-client.mjs';
import {providerExecutable, providerName, sessionArgs} from './providers.mjs';
import {captureTree, pinTree} from './change-snapshot.mjs';
import {createAgentRuntime} from './provider-runtime.mjs';
import {spawn} from 'node-pty';
import {mkdir, readFile, appendFile, writeFile, stat} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {sessions, sessionQuery, runQuery, tasks} from '../src/model.ts';
import {prepareWorktree} from './worktrees.mjs';
import {cleanedMessage} from './cleanup.mjs';
import {repoRoot, packageRoot} from './paths.mjs';
import {taskInboxDirectory} from './task-request.mjs';

const startInput = z.object({id: z.uuid(), taskId: z.uuid(), revision: z.number().int().positive(), provider: z.enum(['codex', 'claude']).default('codex')});
const active = state => ['starting', 'running'].includes(state);
export async function createSessionService(store, directory, {launch = spawn, repository = repoRoot, startRuntime = createAgentRuntime, reviewService, persistent = launch === spawn && startRuntime === createAgentRuntime, connectHost = connectSessionHost} = {}) {
  const folder = path.join(directory, 'sessions');
  await mkdir(folder, {recursive: true});
  const processes = new Map(), terminalListeners = new Map(), terminalMirrors = new Map();
  let queue = Promise.resolve(), closing = false;
  const serial = operation => {const next = queue.then(operation); queue = next.catch(() => {}); return next;};
  const rows = () => store.database.fetch(sessionQuery);
  const logFile = id => path.join(folder, z.uuid().parse(id) + '.log');
  async function patch(id, values) {
    await store.transact(tx => tx.update(sessions, [id], {...values, updatedAt: new Date().toISOString()}));
  }
  const recovering = (await rows()).filter(row => active(row.state));
  function publish(id, entry, message) {
    if (message.type === 'output') {
      entry.log += message.data;
      entry.writes = entry.writes.then(() => appendFile(logFile(id), message.data)).catch(error => {entry.logError = error.message;});
    }
    for (const listener of entry.listeners) listener(message);
    for (const notify of terminalListeners.get(id) || []) notify();
  }
  async function finish(id, entry, exitCode, error = '') {
    if (entry.finished) return;
    entry.finished = true;
    clearTimeout(entry.killTimer);
    await entry.runtime?.close().catch(() => {});
    await entry.host?.shutdown().catch(() => {});
    await reviewService?.interrupted(id);
    await entry.writes;
    await patch(id, {state: entry.merged ? 'merged' : error || (exitCode !== 0 && !entry.stopping) ? 'failed' : 'stopped', exitCode, endedAt: new Date().toISOString(), error});
    publish(id, entry, {type: 'exit', exitCode});
  }
  async function launchTerminal(id, entry, args, attach = false) {
    const launcher = entry.host ? (...values) => entry.host.launch(...values, attach) : launch;
    const pty = entry.pty = await launcher(await providerExecutable(entry.snapshot.provider), args, {name: 'xterm-256color', cols: entry.cols, rows: entry.rows, cwd: entry.snapshot.worktree, env: {...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor'}});
    if (pty.cols) entry.cols = pty.cols; if (pty.rows) entry.rows = pty.rows;
    if (pty.history !== undefined) {entry.log = pty.history; await writeFile(logFile(id), entry.log);}
    entry.pty.onData(data => {
      if (entry.pty !== pty) return;
      publish(id, entry, {type: 'output', data});
    });
    pty.onExit(({exitCode}) => {if (entry.pty !== pty) return; void serial(() => finish(id, entry, exitCode, entry.logError || '')).catch(console.error);});
  }
  async function runtimeFor(id, entry, resume) {
    if (persistent && !entry.host) entry.host = await connectHost(path.join(folder, id));
    const runtime = entry.host ? entry.host.runtime : startRuntime;
    return runtime(await providerExecutable(entry.snapshot.provider), entry.snapshot.worktree, (activity, threadId) => {
      void serial(async () => {
        if (entry.finished || (entry.activity === activity && (!threadId || entry.snapshot.threadId === threadId))) return;
        entry.activity = activity;
        if (threadId) entry.snapshot.threadId = threadId;
        await patch(id, {activity, snapshot: entry.snapshot});
      }).catch(console.error);
    }, request => {
      if (closing || entry.finished) return;
      const {requestId, instructions} = typeof request === 'string' ? {requestId: request} : request;
      void service.implement(id, requestId, instructions).catch(error => {
        const data = `\r\nFactory could not start implementation: ${error.message}\r\n`;
        publish(id, entry, {type: 'output', data});
        void serial(() => patch(id, {error: error.message})).catch(console.error);
      });
    }, turnId => {
      void serial(async () => {
        if (entry.finished || closing) return;
        const session = (await rows()).find(row => row.id === id);
        if (session && session.completedTurn !== turnId) await patch(id, {completedTurn: turnId});
      }).catch(console.error);
    }, {provider: entry.snapshot.provider || 'codex', directory: path.join(folder, id + '.claude'), threadId: entry.snapshot.threadId || id, taskInbox: taskInboxDirectory(directory, id), writableRoots: entry.inbox ? [entry.inbox] : [], ...(resume ? {resume} : {})});
  }
  const service = {
    start(input) {
      const value = startInput.parse(input);
      return serial(async () => {
        if (closing) throw new Error('Factory is shutting down.');
        const existing = (await rows()).find(row => row.id === value.id);
        if (existing) {if (existing.taskId !== value.taskId) throw new Error('Session belongs to another task.'); if ((existing.snapshot.provider || 'codex') !== value.provider) throw new Error('Session belongs to another provider.'); return existing;}
        let task;
        await store.transact(async tx => {
          task = await tx.get(tasks, [value.taskId]);
          if (!task || task.archived) throw new Error('Open an active task to start a session.');
          if (task.revision !== value.revision) throw new Error('Task changed. Reopen it before starting a session.');
          const now = new Date().toISOString();
          await tx.insert(sessions, {id: value.id, taskId: task.id, kind: 'plan', state: 'starting', snapshot: {provider: value.provider, title: task.title, description: task.description, revision: task.revision}, createdAt: now, updatedAt: now, endedAt: '', exitCode: -1, error: ''});
        });
        const entry = {listeners: new Set(), log: '', writes: Promise.resolve(), finished: false, stopping: false, cols: 100, rows: 30};
        processes.set(value.id, entry);
        try {
          const checkout = await prepareWorktree(repository, directory, value.id, task.number);
          const baselineTree = await captureTree(checkout.worktree);
          await pinTree(checkout.worktree, baselineTree, `refs/factory/baselines/${value.id}`);
          entry.snapshot = {provider: value.provider, title: task.title, description: task.description, revision: task.revision, ...checkout, baselineTree};
          await patch(value.id, {snapshot: entry.snapshot});
          const skill = path.join(packageRoot, 'skills/factory-plan/SKILL.md');
          const prompt = `Use the factory-plan skill at ${skill}. Read it first. Investigate this task and immediately produce a succinct plan, then wait for feedback. Do not implement.\n\nTask FAC-${task.number}: ${task.title}\n\n${task.description}`;
          const images = [...new Set([...task.description.matchAll(/\/api\/screenshots\/([0-9a-f-]{36})/g)].map(match => match[1]))];
          entry.runtime = await runtimeFor(value.id, entry);
          const attachments = [];
          for (const id of images) {
            const file = path.join(directory, 'screenshots', z.uuid().parse(id) + '.png');
            if (await stat(file).catch(() => null)) attachments.push(file);
          }
          const args = sessionArgs({provider: value.provider, runtimeArgs: entry.runtime.args, cwd: checkout.worktree, sessionId: value.id, images: attachments, prompt});
          await launchTerminal(value.id, entry, args);
          await store.transact(async tx => {
            await tx.update(sessions, [value.id], {state: 'running', updatedAt: new Date().toISOString()});
            const current = await tx.get(tasks, [task.id]);
            if (current.status === 'todo') await tx.update(tasks, [task.id], {status: 'planning', revision: current.revision + 1, updatedAt: new Date().toISOString()});
          });
        } catch (error) {
          entry.pty?.kill();
          await finish(value.id, entry, -1, `Could not start ${providerName(value.provider)}: ${error.message}`);
        }
        return (await rows()).find(row => row.id === value.id);
      });
    },
    implement(id, requestId, instructions = '') {return serial(async () => {
      if (!reviewService) throw new Error('Implementation service is unavailable.');
      z.uuid().parse(id); z.uuid().parse(requestId); z.string().max(32000).parse(instructions);
      if (closing) throw new Error('Factory is shutting down.');
      const existingRun = await reviewService.existing(id, requestId);
      if (existingRun) return existingRun;
      const session = (await rows()).find(row => row.id === id);
      if (!session?.snapshot.worktree) throw new Error('This session has no worktree.');
      if (session.state === 'merged') throw new Error('This task has already been merged.');
      if (session.snapshot.cleanedAt) throw new Error(cleanedMessage);
      let entry = processes.get(id), revived = false;
      if (!entry || entry.finished) {
        revived = true;
        entry = {listeners: entry?.listeners || new Set(), log: await readFile(logFile(id), 'utf8').catch(() => ''), writes: Promise.resolve(), finished: false, stopping: false, cols: 100, rows: 30, snapshot: {...session.snapshot}};
        processes.set(id, entry);
        entry.runtime = await runtimeFor(id, entry);
      }
      let planning, result;
      try {
        planning = await entry.runtime.planningContext(entry.snapshot.threadId);
        result = await reviewService.begin(session, planning, requestId, instructions);
      } catch (error) {
        if (revived) {entry.finished = true; await entry.runtime.close(); await entry.host?.shutdown();}
        throw error;
      }
      if (result.existing) return result.run;
      try {
        const previous = entry.pty; entry.pty = undefined; await previous?.kill('SIGTERM');
        await entry.runtime.close();
        entry.inbox = result.inbox;
        entry.runtime = await runtimeFor(id, entry, {threadId: planning.threadId, kind: 'implement'});
        entry.snapshot.threadId = planning.threadId;
        entry.activity = 'starting';
        await patch(id, {kind: 'implement', state: 'starting', activity: 'starting', endedAt: '', error: '', snapshot: entry.snapshot});
        publish(id, entry, {type: 'output', data: '\r\nStarting implementation in the task worktree…\r\n'});
        const args = sessionArgs({provider: entry.snapshot.provider, runtimeArgs: entry.runtime.args, cwd: entry.snapshot.worktree, kind: 'implement', inbox: result.inbox, threadId: planning.threadId, prompt: result.prompt});
        await launchTerminal(id, entry, args);
        await patch(id, {state: 'running'});
        return result.run;
      } catch (error) {
        await reviewService.failed(result.run.id, error.message);
        await finish(id, entry, -1, `Could not start implementation: ${error.message}`);
        throw error;
      }
    });},
    resume(id) {return serial(async () => {
      z.uuid().parse(id);
      if (closing) throw new Error('Factory is shutting down.');
      const session = (await rows()).find(row => row.id === id);
      if (session?.snapshot.cleanedAt) throw new Error(cleanedMessage);
      if (!session?.snapshot.threadId || !session.snapshot.worktree) throw new Error('No saved conversation to resume.');
      if (session.state === 'merged') throw new Error('This task has already been merged.');
      if (processes.get(id) && !processes.get(id).finished) return session;
      const entry = {listeners: processes.get(id)?.listeners || new Set(), log: await readFile(logFile(id), 'utf8').catch(() => ''), writes: Promise.resolve(), finished: false, stopping: false, cols: 100, rows: 30, snapshot: {...session.snapshot}};
      processes.set(id, entry);
      try {
        entry.activity = 'starting';
        await patch(id, {state: 'starting', activity: 'starting', endedAt: '', error: ''});
        const context = await reviewService?.revisionContext(id);
        entry.inbox = context?.inbox;
        entry.runtime = await runtimeFor(id, entry, {threadId: entry.snapshot.threadId, kind: session.kind});
        const args = sessionArgs({provider: entry.snapshot.provider, runtimeArgs: entry.runtime.args, cwd: entry.snapshot.worktree, kind: session.kind, inbox: context?.inbox, threadId: entry.snapshot.threadId, prompt: context?.prompt});
        await launchTerminal(id, entry, args);
        await patch(id, {state: 'running'});
      } catch (error) {await finish(id, entry, -1, error.message); throw error;}
      return (await rows()).find(row => row.id === id);
    });},
    merged(taskId) {return serial(async () => {
      for (const session of (await rows()).filter(row => row.taskId === taskId)) {
        const entry = processes.get(session.id);
        if (entry && !entry.finished) {entry.merged = true; entry.stopping = true; await entry.pty?.kill('SIGTERM'); await finish(session.id, entry, 0);}
        else await patch(session.id, {state: 'merged', endedAt: new Date().toISOString(), error: ''});
      }
    });},
    async openTerminal(id, notify) {
      z.uuid().parse(id);
      if (!(await rows()).some(row => row.id === id)) throw new Error('Session not found.');
      const initial = processes.get(id);
      const saved = initial ? '' : await readFile(logFile(id), 'utf8').catch(() => '');
      const current = () => processes.get(id) || {log: saved, cols: 100, rows: 30, finished: true};
      const listeners = terminalListeners.get(id) || new Set();
      terminalListeners.set(id, listeners); listeners.add(notify);
      // The mirror lives only while a terminal is attached.
      const mirror = terminalMirrors.get(id) || createTerminalMirror();
      terminalMirrors.set(id, mirror);
      return {
        state: () => {const entry = current(); return {length: entry.log.length, cols: entry.cols, rows: entry.rows, finished: entry.finished};},
        read: offset => outputChunk(current().log, offset),
        snapshot: () => mirror.snapshot(current()),
        close: () => {listeners.delete(notify); if (!listeners.size) {terminalListeners.delete(id); terminalMirrors.get(id)?.dispose(); terminalMirrors.delete(id);}},
      };
    },
    async attach(id, listener) {
      z.uuid().parse(id);
      if (!(await rows()).some(row => row.id === id)) throw new Error('Session not found.');
      const entry = processes.get(id);
      if (entry) {
        listener({type: 'history', data: entry.log, cols: entry.cols, rows: entry.rows});
        entry.listeners.add(listener);
        if (entry.finished) listener({type: 'exit'});
        return () => entry.listeners.delete(listener);
      }
      listener({type: 'history', data: await readFile(logFile(id), 'utf8').catch(() => ''), cols: 100, rows: 30});
      listener({type: 'exit'});
      return () => {};
    },
    input(id, data) {const entry = processes.get(id); if (entry && !entry.finished) entry.pty?.write(z.string().max(65536).parse(data));},
    resize(id, cols, rows) {
      z.number().int().min(10).max(500).parse(cols); z.number().int().min(2).max(200).parse(rows);
      const entry = processes.get(id);
      if (entry && !entry.finished) {entry.cols = cols; entry.rows = rows; entry.pty?.resize(cols, rows);}
    },
    stop(id) {return serial(async () => {
      z.uuid().parse(id);
      const entry = processes.get(id);
      if (!entry || entry.finished || entry.stopping) return;
      entry.stopping = true; await entry.pty.kill('SIGTERM');
      entry.killTimer = setTimeout(() => {if (!entry.finished) entry.pty.kill('SIGKILL');}, 2000);
    });},
    async close() {
      closing = true;
      await serial(async () => {
        for (const [id, entry] of processes) if (!entry.finished) {
          if (entry.host) {await entry.writes; entry.host.detach(); entry.finished = true;}
          else {entry.stopping = true; entry.pty?.kill('SIGKILL'); await finish(id, entry, -1);}
        }
      });
      await queue;
    },
  };
  for (const session of recovering) {
    const entry = {listeners: new Set(), log: '', writes: Promise.resolve(), finished: false, stopping: false, cols: 100, rows: 30, snapshot: {...session.snapshot}};
    try {
      if (!persistent) throw new Error('Session host unavailable.');
      entry.host = await connectHost(path.join(folder, session.id), {create: false});
      const state = await entry.host.status();
      if (!state.running) {await entry.host.shutdown(); throw new Error('Session process has exited.');}
      processes.set(session.id, entry);
      entry.runtime = await runtimeFor(session.id, entry);
      await launchTerminal(session.id, entry, [], true);
    } catch {
      entry.host?.detach(); processes.delete(session.id);
      await patch(session.id, {state: 'stopped', endedAt: new Date().toISOString(), error: 'Session host is unavailable. Resume this conversation to continue.'});
      await reviewService?.interrupted(session.id);
    }
  }
  await queue;
  for (const run of await store.database.fetch(runQuery)) if (run.evidence.merge?.state === 'pushed') await service.merged(run.taskId);
  return service;
}
