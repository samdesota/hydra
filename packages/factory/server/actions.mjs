import {readFile, realpath} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {z} from 'zod';
import {runQuery, sessionQuery} from '../src/model.ts';
import {repoRoot} from './paths.mjs';
import {cleanedMessage} from './cleanup.mjs';
const configSchema = z.object({actions: z.array(z.object({id: z.string().regex(/^[a-z0-9-]+$/), label: z.string().min(1).max(80), command: z.array(z.string().min(1)).min(1).max(100), cwd: z.string().default('.')})).max(30).default([])});
export function createActionService(store, {repository = repoRoot, outputGraceMs = 1000} = {}) {
  const jobs = new Map(), starting = new Set(); let closed = false;
  async function config() {
    let raw;
    try {raw = await readFile(path.join(repository, 'factory.json'), 'utf8');} catch (e) {if (e.code === 'ENOENT') return []; throw e;}
    if (raw.length > 65536) throw new Error('Action configuration is too large.');
    const {actions} = configSchema.parse(JSON.parse(raw));
    if (new Set(actions.map(a => a.id)).size !== actions.length) throw new Error('Action IDs must be unique.');
    return actions;
  }
  async function context(id) {
    z.uuid().parse(id);
    const all = await store.database.fetch(runQuery), run = all.find(r => r.id === id);
    if (!run || all.filter(r => r.taskId === run.taskId).at(-1)?.id !== id) throw new Error('Open the latest change to run an action.');
    const session = (await store.database.fetch(sessionQuery)).find(s => s.id === run.sessionId);
    if (!session?.snapshot.worktree) throw new Error('The task has no worktree.');
    if (session.snapshot.cleanedAt) throw new Error(cleanedMessage);
    return {key: session.id, worktree: await realpath(session.snapshot.worktree)};
  }
  const view = job => job ? {state: job.state, output: job.output, exitCode: job.exitCode, startedAt: job.startedAt} : {state: 'idle', output: '', exitCode: null};
  function signal(job, name) {if (!job.child.pid) return; try {process.kill(-job.child.pid, name);} catch (e) {if (e.code !== 'ESRCH') throw e;}}
  async function stopJob(job) {
    if (!job || job.state !== 'running') return;
    if (job.stopping) return job.stopping;
    job.stopping = (async () => {
      signal(job, 'SIGTERM');
      const timer = setTimeout(() => signal(job, 'SIGKILL'), 2000);
      try {await job.done;} finally {clearTimeout(timer);}
    })();
    try {await job.stopping;} finally {job.stopping = undefined;}
  }
  return {
    async list(id) {
      const ctx = await context(id), actions = await config();
      const entries = actions.map(a => ({id: a.id, label: a.label, command: a.command, ...view(jobs.get(`${ctx.key}:${a.id}`))}));
      // Keep running/finished output accessible even if its config entry was removed.
      for (const [key, job] of jobs) if (key.startsWith(ctx.key + ':') && !actions.some(a => a.id === job.id)) entries.push({id: job.id, label: job.label, command: job.command, ...view(job)});
      return entries;
    },
    async start(id, actionId) {
      if (closed) throw new Error('Factory is shutting down.');
      const ctx = await context(id), key = `${ctx.key}:${actionId}`;
      if (starting.has(key) || jobs.get(key)?.state === 'running') throw new Error('This action is already running.');
      starting.add(key);
      try {
        const action = (await config()).find(a => a.id === actionId);
        if (!action) throw new Error('Action not configured.');
        const cwd = await realpath(path.resolve(ctx.worktree, action.cwd));
        if (cwd !== ctx.worktree && !cwd.startsWith(ctx.worktree + path.sep)) throw new Error('Action directory must stay inside the task worktree.');
        const command = action.command.map(arg => arg.replaceAll('{repo}', repository).replaceAll('{worktree}', ctx.worktree));
        if (closed) throw new Error('Factory is shutting down.');
        const child = spawn(command[0], command.slice(1), {cwd, detached: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, FACTORY_REPO_ROOT: repository, FACTORY_WORKTREE: ctx.worktree}});
        const job = {...action, command, child, state: 'running', output: '', exitCode: null, startedAt: new Date().toISOString()};
        const append = data => {job.output = (job.output + data.toString()).slice(-200000);};
        child.stdout.on('data', append); child.stderr.on('data', append);
        child.on('error', e => append(`\n${e.message}\n`));
        // Settle on exit, not 'close': detached descendants (e.g. Chromium's crashpad handler) can
        // inherit stdout/stderr and keep the pipes open long after the action itself has exited.
        job.done = new Promise(resolve => {
          const settle = (code, sig) => {
            if (job.state !== 'running') return;
            job.exitCode = code; job.state = code === 0 ? 'finished' : sig || job.stopping ? 'stopped' : 'failed'; resolve();
            const drain = setTimeout(() => {child.stdout.destroy(); child.stderr.destroy();}, outputGraceMs);
            drain.unref(); child.once('close', () => clearTimeout(drain));
          };
          child.once('exit', settle); child.once('close', settle);
        });
        jobs.set(key, job); return view(job);
      } finally {starting.delete(key);}
    },
    running(sessionId) {return [...jobs].some(([key, job]) => key.startsWith(sessionId + ':') && job.state === 'running');},
    async stop(id, actionId) {const ctx = await context(id); await stopJob(jobs.get(`${ctx.key}:${actionId}`)); return {};},
    async close() {closed = true; await Promise.all([...jobs.values()].map(stopJob));},
  };
}
export async function actionRequest(req, res, service, token, pathname) {
  const match = pathname.match(/^\/api\/changes\/([0-9a-f-]{36})\/actions(?:\/([a-z0-9-]+)\/(start|stop))?$/);
  if (!match) return false;
  res.setHeader('Content-Type', 'application/json');
  if (req.headers['x-factory-token'] !== token) {res.writeHead(401).end(JSON.stringify({error: 'Refresh Factory to reconnect.'})); return true;}
  try {
    const [, id, action, operation] = match;
    if (req.method === 'GET' && !operation) res.end(JSON.stringify(await service.list(id)));
    else if (req.method === 'POST' && operation) res.end(JSON.stringify(await service[operation](id, action)));
    else res.writeHead(405).end('{}');
  } catch (e) {res.writeHead(400).end(JSON.stringify({error: e.message}));}
  return true;
}
