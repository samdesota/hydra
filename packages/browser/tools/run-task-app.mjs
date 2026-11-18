// Build the task's UI, using a shared native build and an isolated runtime and an isolated task profile.
import {spawn} from 'node:child_process';
import path from 'node:path';
import {validateDevResources} from './dev-resource-limits.mjs';
import {portTime, seedTaskApp} from './seed-task-app.mjs';
const worktree = process.env.FACTORY_WORKTREE, repository = process.env.FACTORY_REPO_ROOT;
if (!worktree || !repository) throw new Error('Run this action from Factory.');
function run(command, args) {
  const child = spawn(command, args, {cwd: worktree, stdio: 'inherit'});
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${command} exited with ${signal || code}`)));
  });
  return {done, alive: () => child.exitCode === null && child.signalCode === null};
}
await run(process.execPath, [path.join(worktree, 'packages/browser/tools/ui.mjs')]).done;
await validateDevResources(path.join(worktree, '.local/ui-dev'));
// Must match the profile task_build.py launches with.
const profile = path.join(worktree, '.local/factory-app-profile'), since = await portTime(profile);
const app = run('python3', [path.join(repository, 'packages/browser/tools/task_build.py'),
  '--repository', repository, '--worktree', worktree, '--launch',
  ...(process.argv.includes('--allow-large-build') ? ['--allow-large-build'] : [])]);
// A fresh task profile gets sample sidebar tabs; seeding problems never stop the app.
seedTaskApp(profile, since, app.alive).catch(error => {if (app.alive()) console.warn('Sample tabs skipped:', error.message);});
await app.done;
