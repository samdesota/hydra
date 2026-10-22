import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {git, captureTree} from '../server/change-snapshot.mjs';
import {createMergeService} from '../server/merge.mjs';

async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'factory-merge-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const origin = path.join(root, 'origin.git'), repo = path.join(root, 'repo'), worktree = path.join(root, 'task');
  await mkdir(origin); await git(origin, ['init', '--bare', '--initial-branch=main']);
  await git(root, ['clone', origin, repo]);
  await git(repo, ['config', 'user.name', 'Factory Test']); await git(repo, ['config', 'user.email', 'test@example.com']);
  await writeFile(path.join(repo, 'source.txt'), 'before\n'); await git(repo, ['add', '.']); await git(repo, ['commit', '-m', 'Initial']);
  await git(repo, ['push', 'origin', 'main']);
  await git(repo, ['worktree', 'add', '-b', 'task-branch', worktree]);
  await writeFile(path.join(worktree, 'source.txt'), 'after\n');
  const id = crypto.randomUUID();
  const item = {cwd: worktree, tree: await captureTree(worktree), source: worktree, title: 'Update source', branch: 'task-branch', ready: true, active: false};
  const saves = [], generations = [];
  const deps = {load: async actual => {assert.equal(actual, id); return item;}, save: async (actual, result) => {assert.equal(actual, id); item.merge = result; saves.push(result);},
    generate: async input => {generations.push(input); return 'Update source content';}, ...options};
  return {root, origin, repo, worktree, id, item, saves, generations, service: createMergeService(deps), deps};
}
const head = async (repo, ref = 'HEAD') => (await git(repo, ['rev-parse', ref])).trim();

test('dirty worktree gets a preview, edited commit message, real merge and push; main checkout remains untouched', async t => {
  const f = await fixture(t), original = await head(f.repo);
  await writeFile(path.join(f.repo, 'source.txt'), 'unrelated local work\n'); await git(f.repo, ['add', '.']);
  const index = await git(f.repo, ['diff', '--cached']);
  const draft = await f.service.prepare(f.id);
  assert.equal(draft.dirty, true); assert.equal(draft.message, 'Update source content'); assert.match(draft.patch, /\+after/);
  assert.equal(await head(f.worktree), original); assert.equal(await head(f.origin, 'main'), original);
  const result = await f.service.merge(f.id, {token: draft.token, message: 'Improve source\n\nReviewed by user.'});
  assert.equal(result.state, 'pushed'); assert.equal(await head(f.origin, 'main'), result.commit);
  assert.equal((await git(f.worktree, ['log', '-1', '--format=%B'])).trim(), 'Improve source\n\nReviewed by user.');
  assert.equal((await git(f.origin, ['rev-list', '--parents', '-n', '1', 'main'])).trim().split(' ').length, 3);
  assert.equal(await head(f.repo), original); assert.equal(await git(f.repo, ['diff', '--cached']), index);
  assert.equal(await readFile(path.join(f.repo, 'source.txt'), 'utf8'), 'unrelated local work\n');
  assert.equal((await f.service.merge(f.id, {token: draft.token})).commit, result.commit);
});
test('clean worktree merges existing commits without generating or creating another source commit', async t => {
  const f = await fixture(t); await git(f.worktree, ['add', '.']); await git(f.worktree, ['commit', '-m', 'Existing implementation']);
  const source = await head(f.worktree), draft = await f.service.prepare(f.id);
  assert.equal(draft.dirty, false); assert.equal(f.generations.length, 0);
  await f.service.merge(f.id, {token: draft.token}); assert.equal(await head(f.worktree), source);
});
test('superseded and active reviews cannot merge; edits after preview are rejected', async t => {
  const f = await fixture(t), original = await head(f.origin, 'main');
  f.item.ready = false; await assert.rejects(f.service.prepare(f.id), /latest/); f.item.ready = true;
  f.item.active = true; await assert.rejects(f.service.prepare(f.id), /idle/); f.item.active = false;
  const draft = await f.service.prepare(f.id);
  await writeFile(path.join(f.worktree, 'source.txt'), 'changed again\n');
  await assert.rejects(f.service.merge(f.id, {token: draft.token, message: 'Unapproved'}), /task branch changed/);
  assert.equal(await head(f.origin, 'main'), original); assert.equal(await head(f.worktree), original);
});
test('remote changes after preview require a new confirmation; divergent main changes are merged', async t => {
  const f = await fixture(t), draft = await f.service.prepare(f.id);
  await writeFile(path.join(f.repo, 'other.txt'), 'remote change\n'); await git(f.repo, ['add', '.']); await git(f.repo, ['commit', '-m', 'Other work']); await git(f.repo, ['push', 'origin', 'main']);
  await assert.rejects(f.service.merge(f.id, {token: draft.token, message: draft.message}), /origin\/main changed/);
  const fresh = await f.service.prepare(f.id); await f.service.merge(f.id, {token: fresh.token, message: fresh.message});
  assert.equal(await git(f.origin, ['show', 'main:other.txt']), 'remote change\n'); assert.equal(await git(f.origin, ['show', 'main:source.txt']), 'after\n');
});
test('conflicts do not push or damage either checkout and explain recovery', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.repo, 'source.txt'), 'conflicting\n'); await git(f.repo, ['add', '.']); await git(f.repo, ['commit', '-m', 'Conflicting change']); await git(f.repo, ['push', 'origin', 'main']);
  const before = await head(f.origin, 'main'), draft = await f.service.prepare(f.id);
  await assert.rejects(f.service.merge(f.id, {token: draft.token, message: draft.message}), /Resolve conflicts/);
  assert.equal(await head(f.origin, 'main'), before); assert.equal(f.saves.length, 0);
  assert.equal((await git(f.worktree, ['status', '--porcelain'])).trim(), '');
  assert.doesNotMatch(await git(f.repo, ['worktree', 'list']), /factory-merge-.*\/main/);
});
test('failed push retains merge for retry after restart without duplicating the source commit', async t => {
  const f = await fixture(t), hook = path.join(f.origin, 'hooks/pre-receive');
  await writeFile(hook, '#!/bin/sh\nexit 1\n', {mode: 0o755});
  const draft = await f.service.prepare(f.id);
  await assert.rejects(f.service.merge(f.id, {token: draft.token, message: draft.message}), /push to origin\/main failed/);
  assert.equal(f.item.merge.state, 'pending'); const commit = f.item.merge.commit, source = await head(f.worktree);
  await rm(hook);
  const restarted = createMergeService(f.deps), retry = await restarted.prepare(f.id);
  assert.equal(retry.retry, true); assert.equal(retry.dirty, false);
  await restarted.merge(f.id, {token: retry.token});
  assert.equal(await head(f.origin, 'main'), commit); assert.equal(await head(f.worktree), source);
});
test('message generation fallback is editable and concurrent preparation is rejected', async t => {
  const f = await fixture(t, {generate: async () => {throw new Error('offline');}}), draft = await f.service.prepare(f.id);
  assert.match(draft.warning, /unavailable/); assert.equal(draft.message, 'Implement Update source');
  await assert.rejects(f.service.merge(f.id, {token: draft.token, message: ' '}), /Enter a commit message/);
  const waiting = f.service.prepare(f.id);
  await assert.rejects(f.service.prepare(f.id), /Another merge/); await waiting;
});

test('preview discloses inherited changes; staged, new and deleted files are committed together', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.worktree, 'inherited.txt'), 'inherited work\n'); f.item.baseline = await captureTree(f.worktree);
  await rm(path.join(f.worktree, 'source.txt')); await git(f.worktree, ['add', '-A']);
  await writeFile(path.join(f.worktree, 'new.txt'), 'new work\n'); f.item.tree = await captureTree(f.worktree);
  const draft = await f.service.prepare(f.id);
  assert.equal(draft.includesEarlierChanges, true); assert.deepEqual(draft.files, ['inherited.txt', 'new.txt', 'source.txt']);
  await f.service.merge(f.id, {token: draft.token, message: draft.message});
  assert.equal(await git(f.origin, ['show', 'main:new.txt']), 'new work\n');
  assert.equal(await git(f.origin, ['show', 'main:inherited.txt']), 'inherited work\n');
  await assert.rejects(git(f.origin, ['show', 'main:source.txt']));
});
test('non-fast-forward retry cannot overwrite remote main after a failed push', async t => {
  const f = await fixture(t), hook = path.join(f.origin, 'hooks/pre-receive');
  await writeFile(hook, '#!/bin/sh\nexit 1\n', {mode: 0o755});
  const draft = await f.service.prepare(f.id);
  await assert.rejects(f.service.merge(f.id, {token: draft.token, message: draft.message}), /push.*failed/);
  await rm(hook); await writeFile(path.join(f.repo, 'later.txt'), 'remote advanced\n');
  await git(f.repo, ['add', '.']); await git(f.repo, ['commit', '-m', 'New remote change']); await git(f.repo, ['push', 'origin', 'main']);
  const remoteHead = await head(f.origin, 'main');
  await assert.rejects(f.service.prepare(f.id), /advanced after the failed push/);
  assert.equal(await head(f.origin, 'main'), remoteHead);
});


test('merge preview reuses the saved walkthrough commit message without another generation', async t => {
  const f = await fixture(t);
  f.item.commitMessage = 'Describe the reviewed change\n\nPrepared with the walkthrough.';
  const first = await f.service.prepare(f.id), reopened = await createMergeService(f.deps).prepare(f.id);
  assert.equal(first.message, f.item.commitMessage); assert.equal(reopened.message, first.message);
  assert.equal(f.generations.length, 0);
  await f.service.merge(f.id, {token: first.token, message: 'User-edited message'});
  assert.equal((await git(f.worktree, ['log', '-1', '--format=%s'])).trim(), 'User-edited message');
});

test('outdated walkthrough warns and merges current changes with a freshly generated commit message', async t => {
  const f = await fixture(t);
  f.item.commitMessage = 'Old walkthrough message'; f.item.stale = true;
  await writeFile(path.join(f.worktree, 'source.txt'), 'new revision\n');
  await writeFile(path.join(f.worktree, 'new.txt'), 'new file\n');
  const draft = await f.service.prepare(f.id);
  assert.equal(draft.summaryOutdated, true);
  assert.match(draft.patch, /new revision/); assert.ok(draft.files.includes('new.txt'));
  assert.equal(f.generations.length, 1); assert.notEqual(draft.message, f.item.commitMessage);
  await f.service.merge(f.id, {token: draft.token, message: draft.message});
  assert.equal(await git(f.origin, ['show', 'main:source.txt']), 'new revision\n');
  assert.equal(await git(f.origin, ['show', 'main:new.txt']), 'new file\n');
});
