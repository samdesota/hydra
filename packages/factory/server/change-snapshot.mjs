import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, mkdir, rm, writeFile, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const exec = promisify(execFile);
export const git = async (cwd, args, options = {}) => (await exec('git', ['-C', cwd, ...args], {maxBuffer: 48 * 1024 * 1024, ...options})).stdout;

// A temporary index captures tracked + nonignored new files without staging or
// committing anything in the user's index. Git's tree is our revision identity.
export async function captureTree(cwd) {
  const temp = await mkdtemp(path.join(tmpdir(), 'factory-index-'));
  try {
    const env = {...process.env, GIT_INDEX_FILE: path.join(temp, 'index')};
    await git(cwd, ['read-tree', 'HEAD'], {env});
    await git(cwd, ['add', '-A', '--', '.'], {env});
    return (await git(cwd, ['write-tree'], {env})).trim();
  } finally {await rm(temp, {recursive: true, force: true});}
}
export async function pinTree(cwd, tree, ref) {await git(cwd, ['update-ref', ref, tree]);}

export async function snapshotChanges(cwd, baseline, directory, runId, submittedTree) {
  const tree = submittedTree || await captureTree(cwd);
  await pinTree(cwd, tree, `refs/factory/reviews/${runId}`);
  const {raw, files} = await diffChanges(cwd, baseline, tree);
  await mkdir(directory, {recursive: true});
  await writeFile(path.join(directory, 'changes.patch'), raw);
  // A detached source checkout freezes the context the reviewer can read while
  // the implementation worktree remains available for subsequent feedback.
  const commit = (await git(cwd, ['-c', 'user.name=Factory', '-c', 'user.email=factory@localhost', 'commit-tree', tree, '-m', `Factory review ${runId}`])).trim();
  await git(cwd, ['update-ref', `refs/factory/review-commits/${runId}`, commit]);
  const source = path.join(directory, 'source');
  if (await access(source).then(() => true, () => false)) {
    if ((await git(source, ['rev-parse', 'HEAD^{tree}'])).trim() !== tree) throw new Error('Interrupted snapshot differs from the current worktree. Start a new implementation revision.');
  } else await git(cwd, ['worktree', 'add', '--detach', source, commit]);
  if (!submittedTree && await captureTree(cwd) !== tree) throw new Error('Files changed while capturing the review. Start a new implementation revision.');
  const result = {tree, baseline, files, source};
  await writeFile(path.join(directory, 'diff.json'), JSON.stringify(result));
  return result;
}

export async function diffChanges(cwd, baseline, tree) {
  const args = ['--no-ext-diff', '--no-textconv', '--find-renames', baseline, tree];
  const raw = await git(cwd, ['diff', '--binary', '--full-index', ...args]);
  const names = (await git(cwd, ['diff', '--name-status', '-z', ...args])).split('\0');
  const files = [];
  for (let i = 0; names[i];) {
    const status = names[i++], oldPath = names[i++];
    const newPath = /^[RC]/.test(status) ? names[i++] : oldPath;
    const patch = await git(cwd, ['diff', '--binary', '--full-index', ...args, '--', ...new Set([oldPath, newPath])]);
    const lines = async (tree, file) => {
      try {const content = await git(cwd, ['show', `${tree}:${file}`]); return content ? content.split('\n').length - (content.endsWith('\n') ? 1 : 0) : 0;} catch {return 0;}
    };
    files.push({path: newPath, oldPath, status, patch, oldLines: await lines(baseline, oldPath), newLines: await lines(tree, newPath)});
  }
  return {tree, baseline, files, raw};
}
