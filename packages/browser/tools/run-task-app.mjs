// Build the task's UI, using a shared native build and an isolated runtime and an isolated task profile.
import {spawn} from 'node:child_process';
import path from 'node:path';
import {validateDevResources} from './dev-resource-limits.mjs';
const worktree = process.env.FACTORY_WORKTREE, repository = process.env.FACTORY_REPO_ROOT;
if (!worktree || !repository) throw new Error('Run this action from Factory.');
async function run(command, args) {
  const child = spawn(command, args, {cwd: worktree, stdio: 'inherit'});
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${command} exited with ${signal || code}`)));
  });
}
await run(process.execPath, [path.join(worktree, 'packages/browser/tools/ui.mjs')]);
await validateDevResources(path.join(worktree, '.local/ui-dev'));
await run('python3', [path.join(repository, 'packages/browser/tools/task_build.py'),
  '--repository', repository, '--worktree', worktree, '--launch',
  ...(process.argv.includes('--allow-large-build') ? ['--allow-large-build'] : [])]);
