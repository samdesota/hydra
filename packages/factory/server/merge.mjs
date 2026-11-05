import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {z} from 'zod';
import {git, captureTree} from './change-snapshot.mjs';
import {generateCommitMessage} from './merge-message.mjs';
const messageSchema = z.string().trim().min(1, 'Enter a commit message.').max(10000).refine(value => !value.includes('\0'), 'Invalid commit message.');
const command = (cwd, args) => git(cwd, args, {timeout: 120000, env: {...process.env, GIT_TERMINAL_PROMPT: '0'}});
const sha = async (cwd, ref) => (await command(cwd, ['rev-parse', ref])).trim();
const ancestor = async (cwd, a, b) => {try {await command(cwd, ['merge-base', '--is-ancestor', a, b]); return true;} catch (error) {if (error.code === 1) return false; throw error;}};

// One Factory writer owns the database. Serialize preparation and merge requests
// across tasks as they all share origin/main; Git also rejects racing pushes.
export function createMergeService({load, save, executable, generate = generateCommitMessage}) {
  let busy = false;
  const drafts = new Map();
  async function exclusive(fn) {
    if (busy) throw new Error('Another merge is in progress. Try again shortly.');
    busy = true; try {return await fn();} finally {busy = false;}
  }
  async function state(id) {
    const item = await load(id);
    if (item.merge?.state === 'pushed') return item;
    if (!item.ready) throw new Error('Only the latest completed or failed change summary can be merged.');
    if (item.active) throw new Error('Wait for the task’s agent to become idle before merging.');
    const tree = await captureTree(item.cwd);
    if (item.merge?.state === 'pending' && tree !== await sha(item.cwd, `${item.merge.sourceCommit || item.merge.commit + '^2'}^{tree}`)) throw new Error('The worktree changed after the pending merge. Resolve the pending merge before retrying.');
    const branch = (await command(item.cwd, ['symbolic-ref', '--short', 'HEAD'])).trim();
    if (branch !== item.branch || branch === 'main') throw new Error('The task worktree is no longer on its original task branch.');
    return {...item, summaryOutdated: !!item.stale || tree !== item.tree, tree, head: await sha(item.cwd, 'HEAD')};
  }
  async function remote(cwd) {
    const fetchURL = (await command(cwd, ['remote', 'get-url', 'origin'])).trim();
    const urls = (await command(cwd, ['remote', 'get-url', '--push', '--all', 'origin'])).trim().split('\n');
    if (urls.length !== 1 || urls[0] !== fetchURL) throw new Error('origin must have one matching fetch and push destination.');
    await command(cwd, ['fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    return {remote: fetchURL, main: await sha(cwd, 'refs/remotes/origin/main')};
  }
  async function prepare(id) {return exclusive(async () => {
    const item = await state(id);
    if (item.merge?.state === 'pushed') return {pushed: true, commit: item.merge.commit};
    const target = await remote(item.cwd);
    const pending = item.merge?.commit;
    if (pending && item.merge.remote !== target.remote) throw new Error('origin changed after the merge. Restore its previous destination before retrying.');
    if (pending && !await ancestor(item.cwd, target.main, pending) && !await ancestor(item.cwd, pending, target.main)) throw new Error('origin/main advanced after the failed push. Resolve the pending merge manually before retrying.');
    const dirty = !!(await command(item.cwd, ['status', '--porcelain'])).trim();
    const base = (await command(item.cwd, ['merge-base', target.main, item.head])).trim();
    const patch = await command(item.cwd, ['diff', '--no-ext-diff', '--no-textconv', base, item.tree]);
    const files = (await command(item.cwd, ['diff', '--name-only', '-z', base, item.tree])).split('\0').filter(Boolean);
    let message = '', warning = '';
    if (dirty && !pending) {
      try {
        if (item.commitMessage && !item.summaryOutdated) message = messageSchema.parse(item.commitMessage);
        else {
          // Older summaries have no saved suggestion; keep their existing fallback.
          const uncommitted = await command(item.cwd, ['diff', '--no-ext-diff', '--no-textconv', item.head, item.tree]);
          message = messageSchema.parse(await generate({provider: item.provider, executable, source: item.cwd, title: item.title, patch: uncommitted}));
        }
      }
      catch {message = `Implement ${item.title.replace(/[\r\n]/g, ' ').slice(0, 150)}`; warning = 'Message generation was unavailable. Review or edit this suggested message.';}
    }
    const token = randomUUID();
    drafts.set(token, {id, head: item.head, tree: item.tree, ...target, dirty, pending, expires: Date.now() + 15 * 60000});
    for (const [key, draft] of drafts) if (draft.expires < Date.now()) drafts.delete(key);
    return {summaryOutdated: item.summaryOutdated, token, dirty: dirty && !pending, message, warning, files, patch: patch.slice(0, 200000), truncated: patch.length > 200000, retry: !!pending, branch: item.branch, includesEarlierChanges: !!item.baseline && item.baseline !== await sha(item.cwd, `${base}^{tree}`)};
  });}
  async function merge(id, input) {return exclusive(async () => {
    const item = await state(id);
    if (item.merge?.state === 'pushed') return item.merge;
    const draft = drafts.get(input.token);
    if (!draft || draft.id !== id || draft.expires < Date.now()) throw new Error('Merge preview expired. Close this dialog and prepare the merge again.');
    if (item.head !== draft.head || item.tree !== draft.tree) throw new Error('The task branch changed. Close this dialog and prepare the merge again.');
    const target = await remote(item.cwd);
    if (target.remote !== draft.remote || target.main !== draft.main) throw new Error('origin/main changed. Close this dialog and prepare the merge again.');
    const message = draft.dirty && !draft.pending ? messageSchema.parse(input.message) : '';
    let commit = draft.pending;
    if (!commit) {
      if (draft.dirty) {
        await command(item.cwd, ['add', '-A', '--', '.']);
        if ((await command(item.cwd, ['write-tree'])).trim() !== draft.tree) throw new Error('Files changed while staging. Prepare the merge again.');
        await command(item.cwd, ['commit', '-m', message]);
      }
      const sourceCommit = await sha(item.cwd, 'HEAD');
      if (await sha(item.cwd, 'HEAD^{tree}') !== draft.tree || await captureTree(item.cwd) !== draft.tree) throw new Error('Files changed during the commit. Create a new change summary before merging.');
      const temp = await mkdtemp(path.join(tmpdir(), 'factory-merge-')), worktree = path.join(temp, 'main');
      try {
        await command(item.cwd, ['worktree', 'add', '--detach', worktree, target.main]);
        try {await command(worktree, ['merge', '--no-ff', '-m', `Merge ${item.title.replace(/[\r\n]/g, ' ')}`, sourceCommit]);}
        catch (error) {throw new Error(`Could not merge into origin/main. Resolve conflicts in the task branch and create a new summary. ${error.stderr || error.message}`);}
        commit = await sha(worktree, 'HEAD');
        await command(item.cwd, ['update-ref', `refs/factory/merges/${id}`, commit]);
        await save(id, {state: 'pending', commit, sourceCommit, remote: target.remote, error: ''});
      } finally {
        await command(item.cwd, ['worktree', 'remove', '--force', worktree]).catch(() => {});
        await rm(temp, {recursive: true, force: true});
      }
    }
    try {
      // A regular push cannot overwrite concurrent changes on origin/main.
      if (!await ancestor(item.cwd, commit, target.main)) await command(item.cwd, ['push', 'origin', `${commit}:refs/heads/main`]);
    } catch (error) {
      await save(id, {state: 'pending', commit, sourceCommit: await sha(item.cwd, 'HEAD'), remote: target.remote, error: 'Merge saved locally; push failed. Retry the push.'});
      throw new Error(`Merge saved locally, but push to origin/main failed. You can retry without another commit. ${error.stderr || error.message}`);
    }
    const result = {state: 'pushed', commit, remote: target.remote, pushedAt: new Date().toISOString(), error: ''};
    await save(id, result); drafts.delete(input.token); return result;
  });}
  return {prepare, merge, isBusy: () => busy};
}
