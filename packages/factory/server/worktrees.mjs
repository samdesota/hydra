import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir, cp} from 'node:fs/promises';
import path from 'node:path';
const exec = promisify(execFile);
const git = (repository, args) => exec('git', ['-C', repository, ...args], {maxBuffer: 32 * 1024 * 1024});

export async function prepareWorktree(repository, directory, sessionId, taskNumber) {
  const worktree = path.resolve(directory, 'worktrees', sessionId);
  const branch = `codex/factory-${taskNumber}-${sessionId}`;
  const {stdout: head} = await git(repository, ['rev-parse', 'HEAD']);
  const baseCommit = head.trim();
  // Capture the current checkout, including uncommitted source, without changing its index.
  const {stdout: patch} = await git(repository, ['diff', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD', '--']);
  const {stdout: untracked} = await git(repository, ['ls-files', '--others', '--exclude-standard', '-z']);
  await mkdir(path.dirname(worktree), {recursive: true});
  await git(repository, ['worktree', 'add', '-b', branch, worktree, baseCommit]);
  if (patch) await new Promise((resolve, reject) => {
    const child = execFile('git', ['-C', worktree, 'apply', '--binary', '-'], {maxBuffer: 32 * 1024 * 1024}, error => error ? reject(error) : resolve());
    child.stdin.on('error', () => {}); child.stdin.end(patch);
  });
  for (const file of untracked.split('\0').filter(Boolean)) {
    const target = path.join(worktree, file);
    await mkdir(path.dirname(target), {recursive: true});
    await cp(path.join(repository, file), target, {dereference: false, verbatimSymlinks: true});
  }
  return {worktree, branch, baseCommit};
}
