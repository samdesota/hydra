import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
const exec = promisify(execFile);
const git = (repository, args) => exec('git', ['-C', repository, ...args], {maxBuffer: 32 * 1024 * 1024});

export async function prepareWorktree(repository, directory, sessionId, taskNumber) {
  const worktree = path.resolve(directory, 'worktrees', sessionId);
  const branch = `codex/factory-${taskNumber}-${sessionId}`;
  // Fetch explicitly: never fall back to stale refs or the local checkout.
  await git(repository, ['fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  const {stdout: head} = await git(repository, ['rev-parse', 'refs/remotes/origin/main^{commit}']);
  const baseCommit = head.trim();
  await mkdir(path.dirname(worktree), {recursive: true});
  await git(repository, ['worktree', 'add', '-b', branch, worktree, baseCommit]);
  return {worktree, branch, baseCommit};
}
