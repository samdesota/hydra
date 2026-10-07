import {codexExecutable} from './codex-executable.mjs';
import {captureTree, pinTree} from './change-snapshot.mjs';
import {createAgentRuntime} from './agent-runtime.mjs';
import {spawn} from 'node-pty';
import {mkdir, readFile, appendFile, stat} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {sessions, sessionQuery, tasks} from '../src/model.ts';
import {prepareWorktree} from './worktrees.mjs';
import {repoRoot, packageRoot} from './paths.mjs';

const startInput = z.object({id: z.uuid(), taskId: z.uuid(), revision: z.number().int().positive()});
const active = state => ['starting', 'running'].includes(state);
const maxLog = 4 * 1024 * 1024;
export async function createSessionService(store, directory, {launch = spawn, repository = repoRoot, startRuntime = createAgentRuntime, reviewService} = {}) {
  const executable = await codexExecutable();
  const folder = path.join(directory, 'sessions');
  await mkdir(folder, {recursive: true});
  const processes = new Map();
  let queue = Promise.resolve(), closing = false;
  const serial = operation => {const next = queue.then(operation); queue = next.catch(() => {}); return next;};
  const rows = () => store.database.fetch(sessionQuery);
  const logFile = id => path.join(folder, z.uuid().parse(id) + '.log');
  async function patch(id, values) {
    await store.transact(tx => tx.update(sessions, [id], {...values, updatedAt: new Date().toISOString()}));
  }
  // PTYs belong to this server lifetime; never report stale processes as live.
  for (const row of await rows()) if (active(row.state)) await patch(row.id, {state: 'stopped', endedAt: new Date().toISOString(), error: 'Factory restarted; start a new planning session to continue.'});
  function publish(entry, message) {for (const listener of entry.listeners) listener(message);}
  async function finish(id, entry, exitCode, error = '') {
    if (entry.finished) return;
    entry.finished = true;
    clearTimeout(entry.killTimer);
    await entry.runtime?.close();
    await reviewService?.interrupted(id);
    await entry.writes;
    await patch(id, {state: error || (exitCode !== 0 && !entry.stopping) ? 'failed' : 'stopped', exitCode, endedAt: new Date().toISOString(), error});
    publish(entry, {type: 'exit', exitCode});
  }
  function launchTerminal(id, entry, args) {
    const pty = entry.pty = launch(executable, args, {name: 'xterm-256color', cols: entry.cols, rows: entry.rows, cwd: entry.snapshot.worktree, env: {...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor'}});
    entry.pty.onData(data => {
      if (entry.pty !== pty) return;
      if (entry.bytes < maxLog) {
        const chunk = Buffer.from(data).subarray(0, maxLog - entry.bytes).toString();
        entry.bytes += Buffer.byteLength(chunk); entry.log += chunk;
        entry.writes = entry.writes.then(() => appendFile(logFile(id), chunk)).catch(error => {entry.logError = error.message;});
      }
      publish(entry, {type: 'output', data});
    });
    pty.onExit(({exitCode}) => {if (entry.pty !== pty) return; void serial(() => finish(id, entry, exitCode, entry.logError || '')).catch(console.error);});
  }
  async function runtimeFor(id, entry) {
    return startRuntime(executable, entry.snapshot.worktree, (activity, threadId) => {
      void serial(async () => {
        if (entry.finished || (entry.activity === activity && (!threadId || entry.snapshot.threadId === threadId))) return;
        entry.activity = activity;
        if (threadId) entry.snapshot.threadId = threadId;
        await patch(id, {activity, snapshot: entry.snapshot});
      }).catch(console.error);
    }, requestId => {
      if (closing || entry.finished) return;
      void service.implement(id, requestId).catch(error => {
        publish(entry, {type: 'output', data: `\r\nFactory could not start implementation: ${error.message}\r\n`});
        void serial(() => patch(id, {error: error.message})).catch(console.error);
      });
    }, turnId => {
      void serial(async () => {
        if (entry.finished || closing) return;
        const session = (await rows()).find(row => row.id === id);
        if (session && session.completedTurn !== turnId) await patch(id, {completedTurn: turnId});
      }).catch(console.error);
    });
  }
  const service = {
    start(input) {
      const value = startInput.parse(input);
      return serial(async () => {
        if (closing) throw new Error('Factory is shutting down.');
        const existing = (await rows()).find(row => row.id === value.id);
        if (existing) {if (existing.taskId !== value.taskId) throw new Error('Session belongs to another task.'); return existing;}
        if ([...processes.values()].filter(entry => !entry.finished).length >= 4) throw new Error('Stop a session before starting another (maximum four running).');
        let task;
        await store.transact(async tx => {
          task = await tx.get(tasks, [value.taskId]);
          if (!task || task.archived) throw new Error('Open an active task to start a session.');
          if (task.revision !== value.revision) throw new Error('Task changed. Reopen it before starting a session.');
          const now = new Date().toISOString();
          await tx.insert(sessions, {id: value.id, taskId: task.id, kind: 'plan', state: 'starting', snapshot: {title: task.title, description: task.description, revision: task.revision}, createdAt: now, updatedAt: now, endedAt: '', exitCode: -1, error: ''});
        });
        const entry = {listeners: new Set(), log: '', bytes: 0, writes: Promise.resolve(), finished: false, stopping: false, cols: 100, rows: 30};
        processes.set(value.id, entry);
        try {
          const checkout = await prepareWorktree(repository, directory, value.id, task.number);
          const baselineTree = await captureTree(checkout.worktree);
          await pinTree(checkout.worktree, baselineTree, `refs/factory/baselines/${value.id}`);
          entry.snapshot = {title: task.title, description: task.description, revision: task.revision, ...checkout, baselineTree};
          await patch(value.id, {snapshot: entry.snapshot});
          const skill = path.join(packageRoot, 'skills/factory-plan/SKILL.md');
          const prompt = `Use the factory-plan skill at ${skill}. Read it first. Investigate this task and immediately produce a succinct plan, then wait for feedback. Do not implement.\n\nTask FAC-${task.number}: ${task.title}\n\n${task.description}`;
          const images = [...new Set([...task.description.matchAll(/\/api\/screenshots\/([0-9a-f-]{36})/g)].map(match => match[1]))];
          entry.runtime = await runtimeFor(value.id, entry);
          const args = [...entry.runtime.args, '--cd', checkout.worktree, '--sandbox', 'read-only', '--ask-for-approval', 'never', '--no-alt-screen'];
          for (const id of images) {
            const file = path.join(directory, 'screenshots', z.uuid().parse(id) + '.png');
            if (await stat(file).catch(() => null)) args.push('--image', file);
          }
          args.push('--', prompt);
          launchTerminal(value.id, entry, args);
          await store.transact(async tx => {
            await tx.update(sessions, [value.id], {state: 'running', updatedAt: new Date().toISOString()});
            const current = await tx.get(tasks, [task.id]);
            if (current.status === 'todo') await tx.update(tasks, [task.id], {status: 'planning', revision: current.revision + 1, updatedAt: new Date().toISOString()});
          });
        } catch (error) {
          entry.pty?.kill();
          await finish(value.id, entry, -1, `Could not start Codex: ${error.message}`);
        }
        return (await rows()).find(row => row.id === value.id);
      });
    },
    implement(id, requestId) {return serial(async () => {
      if (!reviewService) throw new Error('Implementation service is unavailable.');
      z.uuid().parse(id); z.uuid().parse(requestId);
      if (closing) throw new Error('Factory is shutting down.');
      const existingRun = await reviewService.existing(id, requestId);
      if (existingRun) return existingRun;
      const session = (await rows()).find(row => row.id === id);
      if (!session?.snapshot.worktree) throw new Error('This session has no worktree.');
      let entry = processes.get(id), revived = false;
      if (!entry || entry.finished) {
        if ([...processes.values()].filter(entry => !entry.finished).length >= 4) throw new Error('Stop a session before resuming another.');
        revived = true;
        entry = {listeners: entry?.listeners || new Set(), log: await readFile(logFile(id), 'utf8').catch(() => ''), bytes: 0, writes: Promise.resolve(), finished: false, stopping: false, cols: 100, rows: 30, snapshot: {...session.snapshot}};
        entry.bytes = Buffer.byteLength(entry.log);
        processes.set(id, entry);
        entry.runtime = await runtimeFor(id, entry);
      }
      let planning, result;
      try {
        planning = await entry.runtime.planningContext(entry.snapshot.threadId);
        result = await reviewService.begin(session, planning, requestId);
      } catch (error) {
        if (revived) {entry.finished = true; await entry.runtime.close();}
        throw error;
      }
      if (result.existing) return result.run;
      try {
        const previous = entry.pty; entry.pty = undefined; previous?.kill('SIGTERM');
        await entry.runtime.close();
        entry.runtime = await runtimeFor(id, entry);
        entry.snapshot.threadId = planning.threadId;
        entry.activity = 'starting';
        await patch(id, {kind: 'implement', state: 'starting', activity: 'starting', endedAt: '', error: '', snapshot: entry.snapshot});
        publish(entry, {type: 'output', data: '\r\nStarting implementation in the task worktree…\r\n'});
        const args = ['resume', ...entry.runtime.args, '--cd', entry.snapshot.worktree, '--sandbox', 'workspace-write', '--ask-for-approval', 'on-request', '--add-dir', result.inbox, '--no-alt-screen', planning.threadId, result.prompt];
        launchTerminal(id, entry, args);
        await patch(id, {state: 'running'});
        return result.run;
      } catch (error) {
        await reviewService.failed(result.run.id, error.message);
        await finish(id, entry, -1, `Could not start implementation: ${error.message}`);
        throw error;
      }
    });},
    async attach(id, listener) {
      z.uuid().parse(id);
      if (!(await rows()).some(row => row.id === id)) throw new Error('Session not found.');
      const entry = processes.get(id);
      if (entry) {
        listener({type: 'history', data: entry.log, cols: entry.cols, rows: entry.rows, truncated: entry.bytes >= maxLog});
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
      entry.stopping = true; entry.pty.kill('SIGTERM');
      entry.killTimer = setTimeout(() => {if (!entry.finished) entry.pty.kill('SIGKILL');}, 2000);
    });},
    async close() {
      closing = true;
      await serial(async () => {
        for (const [id, entry] of processes) if (!entry.finished) {
          entry.stopping = true; entry.pty?.kill('SIGKILL'); await finish(id, entry, -1);
        }
      });
      await queue;
    },
  };
  return service;
}
