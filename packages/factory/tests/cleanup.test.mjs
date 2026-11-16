import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, rm, mkdir, writeFile, readFile, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../server/store.mjs';
import {createSessionService} from '../server/sessions.mjs';
import {createCleanupService} from '../server/cleanup.mjs';
import {taskQuery, sessionQuery} from '../src/model.ts';
const exec = promisify(execFile);
const exists = file => access(file).then(() => true, () => false);
const fields = {title: 'Finished work', description: '', criteria: '', verification: '', repository: '', status: 'todo', priority: 'none', labels: []};
const day = 24 * 3600_000;
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-cleanup-'));
  const repository = path.join(directory, 'repo'); await mkdir(repository);
  const git = (...args) => exec('git', ['-C', repository, ...args]);
  await exec('git', ['init', repository]); await writeFile(path.join(repository, 'source.txt'), 'original');
  await git('add', '.'); await git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Initial');
  await exec('git', ['init', '--bare', path.join(directory, 'origin.git')]);
  await git('remote', 'add', 'origin', path.join(directory, 'origin.git')); await git('push', 'origin', 'HEAD:refs/heads/main');
  // The hook records what Factory passes on stdin.
  const received = path.join(directory, 'hook.json');
  await writeFile(path.join(repository, 'factory.json'), JSON.stringify({cleanup: {command: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(received)}, require('fs').readFileSync(0))`]}}));
  const store = await openStore(directory);
  const launch = () => ({onData() {}, onExit(fn) {this.exit = fn;}, write() {}, resize() {}, kill() {this.exit({exitCode: 0});}});
  const sessions = await createSessionService(store, directory, {launch, repository, startRuntime: async () => ({args: [], close: async () => {}})});
  let clock = Date.now(), busy = false;
  const cleanup = createCleanupService(store, directory, {repository, now: () => clock, delay: 1e9, interval: 1e9, busy: async () => busy, log() {}});
  t.after(async () => {await cleanup.close(); await sessions.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  async function task(finish) {
    const id = crypto.randomUUID();
    await store.session.dispatch('createTask', {...fields, id});
    const session = await sessions.start({id: crypto.randomUUID(), taskId: id, revision: 1});
    await sessions.stop(session.id);
    const current = (await store.session.fetch(taskQuery)).find(row => row.id === id);
    if (finish === 'done') await store.session.dispatch('moveTask', {id, revision: current.revision, status: 'done'});
    if (finish === 'archived') await store.session.dispatch('archiveTask', {id, revision: current.revision, archived: true});
    return {id, session, worktree: session.snapshot.worktree};
  }
  return {directory, repository, store, sessions, cleanup, task, received, advance: ms => {clock += ms;}, setBusy: value => {busy = value;}};
}
test('removes worktrees of done and archived tasks only after 24 hours, and reports them to the hook', async t => {
  const f = await fixture(t);
  const done = await f.task('done'), archived = await f.task('archived'), active = await f.task();
  assert.ok(await exists(done.worktree));
  await f.cleanup.tick();
  assert.ok(await exists(done.worktree) && await exists(archived.worktree), 'recent tasks keep their worktrees');
  f.advance(day + 1000);
  f.setBusy(true); await f.cleanup.tick();
  assert.ok(await exists(done.worktree), 'busy tasks (for example a running action) are skipped');
  f.setBusy(false); await f.cleanup.tick();
  assert.ok(!await exists(done.worktree) && !await exists(archived.worktree));
  assert.ok(await exists(active.worktree), 'active tasks are untouched');
  assert.deepEqual(JSON.parse(await readFile(f.received, 'utf8')).worktrees.sort(), [done.worktree, archived.worktree].sort());
  const {stdout} = await exec('git', ['-C', f.repository, 'worktree', 'list', '--porcelain']);
  assert.ok(!stdout.includes(done.worktree), 'git no longer tracks the removed worktree');
  const {stdout: branches} = await exec('git', ['-C', f.repository, 'branch', '--list', done.session.snapshot.branch]);
  assert.ok(branches.trim(), 'the task branch is kept');
  const row = (await f.store.database.fetch(sessionQuery)).find(session => session.id === done.session.id);
  assert.ok(row.snapshot.cleanedAt);
  await assert.rejects(f.sessions.resume(done.session.id), /cleaned up/);
});
test('running sessions keep their worktree even when the task is old and finished', async t => {
  const f = await fixture(t);
  const id = crypto.randomUUID();
  await f.store.session.dispatch('createTask', {...fields, id});
  const session = await f.sessions.start({id: crypto.randomUUID(), taskId: id, revision: 1});
  const current = (await f.store.session.fetch(taskQuery)).find(row => row.id === id);
  await f.store.session.dispatch('moveTask', {id, revision: current.revision, status: 'done'});
  f.advance(day + 1000); await f.cleanup.tick();
  assert.ok(await exists(session.snapshot.worktree));
});
