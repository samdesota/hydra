import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {access, readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {runQuery, sessionQuery, sessions, taskQuery} from '../src/model.ts';
import {repoRoot} from './paths.mjs';
const exec = promisify(execFile);
const hookSchema = z.object({cleanup: z.object({command: z.array(z.string().min(1)).min(1).max(100)}).optional()});
export const exists = file => access(file).then(() => true, () => false);
export const cleanedMessage = 'This task’s worktree was cleaned up after it was finished. Start a new session.';

// Finished (done or archived) tasks keep their checkouts for maxAge after their last change.
// Branches, refs/factory/* and saved summaries stay; only checkouts and builds are removed.
export function createCleanupService(store, directory, {repository = repoRoot, maxAge = 24 * 3600_000, interval = 3600_000, delay = 60_000, now = Date.now,
  busy = async () => false, log = console.log} = {}) {
  const worktrees = path.resolve(directory, 'worktrees'), implementations = path.resolve(directory, 'implementations');
  let closed = false, running;
  const inside = (root, file) => path.resolve(file).startsWith(root + path.sep);
  async function remove(root, file) {
    if (!inside(root, file)) return;
    await exec('git', ['-C', repository, 'worktree', 'remove', '--force', file]).catch(() => {});
    await rm(file, {recursive: true, force: true});
  }
  async function hook(cleaned) {
    let raw;
    try {raw = await readFile(path.join(repository, 'factory.json'), 'utf8');} catch (error) {if (error.code === 'ENOENT') return; throw error;}
    const command = hookSchema.parse(JSON.parse(raw)).cleanup?.command.map(arg => arg.replaceAll('{repo}', repository));
    if (!command) return;
    await new Promise((resolve, reject) => {
      const child = spawn(command[0], command.slice(1), {cwd: repository, stdio: ['pipe', 'pipe', 'pipe'], env: {...process.env, FACTORY_REPO_ROOT: repository}});
      let output = '';
      const append = data => {output = (output + data).slice(-20000);};
      child.stdout.on('data', append); child.stderr.on('data', append);
      child.once('error', reject);
      child.once('close', code => {if (output.trim()) log(output.trim()); code === 0 ? resolve() : reject(new Error(`Cleanup hook exited with ${code}`));});
      child.stdin.end(JSON.stringify({worktrees: cleaned}));
    });
  }
  async function sweep() {
    const [tasks, allSessions, runs] = await Promise.all([store.database.fetch(taskQuery), store.database.fetch(sessionQuery), store.database.fetch(runQuery)]);
    const cleaned = [];
    for (const task of tasks) {
      if (closed) return;
      if (!task.archived && task.status !== 'done') continue;
      if (now() - Date.parse(task.updatedAt) < maxAge) continue;
      const taskSessions = allSessions.filter(row => row.taskId === task.id), taskRuns = runs.filter(row => row.taskId === task.id);
      if (taskSessions.some(row => ['starting', 'running'].includes(row.state))) continue;
      if (taskRuns.some(row => ['implementing', 'reviewing'].includes(row.state) || row.evidence.merge?.state === 'pending')) continue;
      if (await busy(task, taskSessions)) continue;
      for (const session of taskSessions) {
        const worktree = session.snapshot.worktree;
        if (!worktree) continue;
        if (!session.snapshot.cleanedAt) {
          // Mark first so resume, implement and actions refuse while the checkout disappears.
          await store.transact(tx => tx.update(sessions, [session.id], {snapshot: {...session.snapshot, cleanedAt: new Date(now()).toISOString()}, updatedAt: new Date().toISOString()}));
        }
        if (await exists(worktree)) {await remove(worktrees, worktree); log(`Factory cleanup: removed worktree ${worktree}`);}
        cleaned.push(worktree);
      }
      for (const run of taskRuns) {
        const source = path.join(implementations, run.id, 'source');
        if (await exists(source)) await remove(implementations, source);
      }
    }
    await exec('git', ['-C', repository, 'worktree', 'prune']).catch(() => {});
    await hook(cleaned);
  }
  function tick() {
    if (closed || running) return running;
    running = sweep().catch(error => console.error('Factory cleanup:', error.message)).finally(() => {running = undefined;});
    return running;
  }
  const first = setTimeout(tick, delay), timer = setInterval(tick, interval);
  first.unref?.(); timer.unref?.();
  return {tick, async close() {closed = true; clearTimeout(first); clearInterval(timer); await running;}};
}
