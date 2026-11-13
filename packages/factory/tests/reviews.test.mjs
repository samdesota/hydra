import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {openStore} from '../server/store.mjs';
import {createReviewService} from '../server/reviews.mjs';
import {createSessionService} from '../server/sessions.mjs';
import {createFactoryServer} from '../server/http.mjs';
import {captureTree, snapshotChanges, git} from '../server/change-snapshot.mjs';
import {validateWalkthrough} from '../server/walkthrough.mjs';
import {taskQuery, runQuery, reviewQuery, sessionQuery, reviews, sessions} from '../src/model.ts';
import {implementShortcut} from '../src/implement-shortcut.ts';
const exec = promisify(execFile);
const fields = {title: 'Implement a greeting', description: 'Add a greeting and test it.', criteria: '', verification: '', repository: '', status: 'todo', priority: 'none', labels: []};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function eventually(fn) {for (let i = 0; i < 200; i++) {if (await fn()) return; await pause(20);} throw new Error('State did not settle');}
async function repository(directory) {
  const repo = path.join(directory, 'repo'); await mkdir(repo); await git(repo, ['init']);
  await writeFile(path.join(repo, '.gitignore'), 'ignored\n'); await writeFile(path.join(repo, 'source.txt'), 'before\n');
  await git(repo, ['add', '.']); await git(repo, ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'Initial']);
  const origin = path.join(directory, 'origin.git');
  await git(repo, ['init', '--bare', origin]);
  await git(repo, ['remote', 'add', 'origin', origin]);
  await git(repo, ['push', 'origin', 'HEAD:refs/heads/main']);
  return repo;
}
function answer(files) {return {commitMessage: 'Add reviewed greeting', summary: 'Adds a greeting.',
  components: [{change: 'changed', kind: 'thread', name: 'Greeting', body: 'The greeting changes.', files: files.slice(0, 1).map(file => file.path), diagram: 'flowchart LR\n A[Input] --> B[Greeting]'}],
  files: files.map(file => ({paths: [file.path], label: null, summary: 'Changed.'})).reverse(), platformApis: [],
  weaknesses: files.length ? [{kind: 'risk', title: 'Untested greeting', body: 'No test covers it.', references: [{path: files[0].path, line: files[0].newLines ? 1 : null}]}] : [],
  verification: 'See recorded checks.'};}
async function fixture(t, generate, provider = 'codex') {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-review-')), repo = await repository(directory), store = await openStore(path.join(directory, 'db'));
  const calls = [], launches = [], requests = [], runtimes = [];
  const reviewService = await createReviewService(store, directory, {interval: 100000, onMerged: taskId => sessionService.merged(taskId), generateMessage: async () => 'Add greeting', generate: generate || (async input => {
    calls.push(input); await input.onThread('independent-thread'); return answer(JSON.parse(await readFile(path.join(input.directory, 'diff.json'), 'utf8')).files);
  })});
  const threadId = crypto.randomUUID();
  const sessionService = await createSessionService(store, directory, {repository: repo, reviewService,
    startRuntime: async (bin, cwd, activity, request, completed, options) => {
      requests.push(request); runtimes.push(options);
      setTimeout(() => activity('idle', threadId), 0);
      return {args: ['--remote', 'ws://localhost:1234'], close: async () => {}, planningContext: async () => ({threadId, text: 'Agreed plan: add greeting.'})};
    },
    launch(bin, args, options) {
      let exit;
      const pty = {onData() {}, onExit(fn) {exit = fn;}, kill() {exit?.({exitCode: 0});}, write() {}, resize() {}};
      launches.push({bin, args, options, pty}); return pty;
    },
  });
  t.after(async () => {await sessionService.close(); await reviewService.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  const taskId = crypto.randomUUID(); await store.session.dispatch('createTask', {...fields, id: taskId});
  const session = await sessionService.start({id: crypto.randomUUID(), taskId, revision: 1, provider});
  await eventually(async () => (await store.session.fetch(sessionQuery))[0].activity === 'idle');
  return {directory, repo, store, reviewService, sessionService, session, taskId, calls, launches, requests, runtimes};
}
async function complete(f, run, report = {}) {
  const inbox = path.join(f.directory, 'implementations', run.id, 'inbox');
  await writeFile(path.join(inbox, 'completion.json'), JSON.stringify({runId: run.id, outcome: 'complete', summary: 'Added greeting.', screenshots: [], ...report}));
  await eventually(async () => (await f.store.session.fetch(sessionQuery))[0].activity === 'idle');
  await f.reviewService.tick();
}
test('snapshot includes all changes while excluding inherited and ignored files; preserves index and freezes source', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-snapshot-')); t.after(() => rm(directory, {recursive: true, force: true}));
  const repo = await repository(directory);
  await writeFile(path.join(repo, 'inherited.txt'), 'existing dirty work\n');
  await writeFile(path.join(repo, 'source.txt'), 'inherited change\n'); await git(repo, ['add', 'source.txt']);
  const index = await git(repo, ['diff', '--cached']), baseline = await captureTree(repo);
  await writeFile(path.join(repo, 'source.txt'), 'implementation\n'); await writeFile(path.join(repo, 'new.txt'), 'new file\n'); await writeFile(path.join(repo, 'ignored'), 'build output');
  const snapshot = await snapshotChanges(repo, baseline, path.join(directory, 'review'), crypto.randomUUID());
  assert.deepEqual(snapshot.files.map(file => file.path), ['new.txt', 'source.txt']);
  assert.equal(snapshot.files.find(file => file.path === 'source.txt').oldLines, 1);
  assert.equal(snapshot.files.find(file => file.path === 'source.txt').newLines, 1);
  assert.equal(snapshot.files.find(file => file.path === 'new.txt').oldLines, 0);
  assert.equal(await git(repo, ['diff', '--cached']), index);
  assert.match(snapshot.files.find(file => file.path === 'source.txt').patch, /-inherited change/);
  await writeFile(path.join(repo, 'source.txt'), 'later edits\n');
  assert.equal(await readFile(path.join(snapshot.source, 'source.txt'), 'utf8'), 'implementation\n');
});
test('/implement resumes the same thread with write access, updates task status, and deduplicates requests', async t => {
  const f = await fixture(t), request = crypto.randomUUID();
  const run = await f.sessionService.implement(f.session.id, request);
  assert.equal((await f.store.session.fetch(taskQuery))[0].status, 'ready_to_build');
  const resumed = f.launches.at(-1);
  assert.equal(resumed.args[0], 'resume'); assert.ok(resumed.args.includes(run.context.threadId));
  // `codex resume --remote` rejects permission flags; the runtime grants write access to the loaded thread.
  assert.ok(!resumed.args.includes('--sandbox')); assert.ok(!resumed.args.includes('--ask-for-approval'));
  assert.deepEqual(f.runtimes.at(-1).resume, {threadId: run.context.threadId, kind: 'implement'});
  assert.equal(resumed.options.cwd, f.session.snapshot.worktree);
  assert.match(resumed.args.at(-1), /Implement the task as planned/);
  assert.ok(resumed.args.at(-1).length < 1000);
  assert.equal((await f.sessionService.implement(f.session.id, request)).id, run.id);
  assert.equal(f.launches.length, 2);
  await assert.rejects(f.sessionService.implement(f.session.id, crypto.randomUUID()), /already has/);
});
test('native skill handoff uses the same implementation transition and deduplicates its turn', async t => {
  const f = await fixture(t), turnId = crypto.randomUUID();
  f.requests[0]({requestId: turnId, instructions: 'Just confirm write access. Do not edit.'});
  await eventually(async () => f.launches.length === 2);
  assert.equal((await f.store.session.fetch(taskQuery))[0].status, 'ready_to_build');
  assert.equal(f.runtimes.at(-1).resume.kind, 'implement'); assert.ok(!f.launches[1].args.includes('--sandbox'));
  assert.match(f.launches[1].args.at(-1), /User request: Just confirm write access. Do not edit./);
  assert.doesNotMatch(f.launches[1].args.at(-1), /Implement the task as planned|Task:|Completion helper:/);
  f.requests[0]({requestId: turnId, instructions: 'Just confirm write access. Do not edit.'});
  await pause(50);
  assert.equal(f.launches.length, 2);
  assert.equal((await f.store.session.fetch(runQuery)).length, 1);
});
test('completion queues a separate walkthrough, preserves raw patch, updates In Review, and marks new revisions outdated', async t => {
  const f = await fixture(t), run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'greeting\n');
  await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  assert.equal(f.calls.length, 1); assert.notEqual(f.calls[0].source, f.session.snapshot.worktree);
  assert.equal((await f.store.session.fetch(taskQuery))[0].status, 'in_review');
  const review = (await f.store.session.fetch(reviewQuery))[0]; assert.equal(review.threadId, 'independent-thread'); assert.equal(review.content.commitMessage, 'Add reviewed greeting');
  assert.match((await f.reviewService.diff(run.id)).raw, /\+greeting/);
  await f.reviewService.tick(); assert.equal(f.calls.length, 1);
  await f.sessionService.implement(f.session.id, crypto.randomUUID());
  assert.equal((await f.store.session.fetch(reviewQuery))[0].stale, true);
  assert.equal((await f.store.session.fetch(taskQuery))[0].status, 'ready_to_build');
});
test('failed walkthrough can retry its frozen diff; subsequent edits prevent false In Review status', async t => {
  let attempts = 0;
  const f = await fixture(t, async input => {if (++attempts === 1) throw new Error('Temporary SDK failure'); return answer(JSON.parse(await readFile(path.join(input.directory, 'diff.json'), 'utf8')).files);});
  const run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'first result\n'); await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'failed');
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'later result\n');
  await f.reviewService.retry(run.id); await f.reviewService.tick();
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  assert.equal((await f.store.session.fetch(reviewQuery))[0].stale, true);
  assert.match((await f.reviewService.diff(run.id)).raw, /\+first result/);
  assert.equal((await f.store.session.fetch(taskQuery))[0].status, 'ready_to_build');
});
test('blocked implementation and invalid completion identity do not trigger review', async t => {
  const f = await fixture(t), run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await complete(f, run, {outcome: 'blocked', summary: 'Need a native build environment.'});
  assert.equal((await f.store.session.fetch(runQuery))[0].state, 'blocked'); assert.equal(f.calls.length, 0);
  const second = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await complete(f, second, {runId: crypto.randomUUID()});
  assert.equal((await f.store.session.fetch(runQuery))[1].state, 'failed'); assert.equal(f.calls.length, 0);
});
test('overview file table and references cannot omit, invent, duplicate, or point outside changed files', () => {
  const files = [{path: 'a.ts', oldLines: 2, newLines: 3}, {path: 'package-lock.json', oldLines: 4, newLines: 5}];
  assert.deepEqual(validateWalkthrough(answer(files), files).fileOrder, ['package-lock.json', 'a.ts']);
  const rows = paths => paths.map(path => ({paths: [path], label: null, summary: 'Changed.'}));
  for (const order of [['a.ts'], ['a.ts', 'a.ts', 'package-lock.json'], ['a.ts', 'package-lock.json', 'outside']]) assert.throws(() => validateWalkthrough({...answer(files), files: rows(order)}, files), /every changed file|outside the diff/);
  const grouped = {...answer(files), files: [{paths: ['a.ts', 'package-lock.json'], label: 'Everything', summary: 'All of it.'}]};
  assert.deepEqual(validateWalkthrough(grouped, files).fileOrder, ['a.ts', 'package-lock.json']);
  assert.throws(() => validateWalkthrough({...grouped, files: [{...grouped.files[0], label: null}]}, files), /needs a label/);
  const invalid = answer(files); invalid.weaknesses[0].references[0].line = 999;
  assert.throws(() => validateWalkthrough(invalid, files), /Invalid weakness reference/);
  const outside = answer(files); outside.components[0].files = ['missing.ts'];
  assert.throws(() => validateWalkthrough(outside, files), /outside the diff/);
  const linked = answer(files); linked.components[0].diagram = 'flowchart LR\n click A "https://example.com"';
  assert.throws(() => validateWalkthrough(linked, files), /plain Mermaid/);
});
test('terminal shortcut handles typing, backspace, cancellation, and passes other commands through', () => {
  let sent = '', invoked = 0, preview = '';
  const shortcut = implementShortcut(data => {sent += data;}, () => {invoked++;}, value => {preview = value;});
  shortcut.enable(true);
  for (const char of '/implement') shortcut.input(char);
  assert.equal(preview, '/implement'); assert.equal(sent, ''); shortcut.input('\r'); assert.equal(invoked, 1);
  shortcut.input('/impl'); shortcut.input('\x7f'); assert.equal(preview, '/imp'); shortcut.input('\x1b'); assert.equal(preview, '');
  shortcut.input('/model\r'); assert.equal(sent, '/model\r'); assert.equal(invoked, 1);
  shortcut.enable(false); shortcut.input('/implement\r'); assert.equal(invoked, 1); assert.ok(sent.endsWith('/implement\r'));
});
test('verification helper records a real failure and completion helper writes one durable request', async t => {
  const inbox = await mkdtemp(path.join(tmpdir(), 'factory-hook-')); t.after(() => rm(inbox, {recursive: true, force: true}));
  const helper = new URL('../skills/implement/scripts/verify.mjs', import.meta.url).pathname;
  await assert.rejects(exec(process.execPath, [helper, '--inbox', inbox, '--', process.execPath, '-e', 'console.log("test evidence");process.exit(2)']));
  const {readdir} = await import('node:fs/promises');
  const check = JSON.parse(await readFile(path.join(inbox, 'checks', (await readdir(path.join(inbox, 'checks')))[0]), 'utf8'));
  assert.equal(check.exitCode, 2); assert.match(check.output, /test evidence/);
  const id = crypto.randomUUID(), repo = await repository(inbox);
  const send = summary => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL('../skills/implement/scripts/complete.mjs', import.meta.url).pathname, '--run', id, '--inbox', inbox], {cwd: repo, stdio: ['pipe', 'ignore', 'pipe']});
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error('Hook failed'))); child.stdin.end(JSON.stringify({outcome: 'complete', summary}));
  });
  await send('First completion'); await send('Duplicate');
  assert.equal(JSON.parse(await readFile(path.join(inbox, 'completion.json'), 'utf8')).summary, 'First completion');
});
test('review endpoints enforce authentication and reject foreign origins', async t => {
  const f = await fixture(t), server = createFactoryServer(f.store, {sessionService: f.sessionService, reviewService: f.reviewService});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {server.disconnectTerminals(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));});
  const base = `http://127.0.0.1:${server.address().port}`, id = crypto.randomUUID();
  assert.equal((await fetch(`${base}/api/reviews/${id}/diff`)).status, 401);
  assert.equal((await fetch(`${base}/api/reviews/${id}/retry`, {method: 'POST'})).status, 401);
  for (const action of ['prepare-merge', 'merge', 'refresh']) {
    assert.equal((await fetch(`${base}/api/reviews/${id}/${action}`, {method: 'POST'})).status, 401);
    assert.equal((await fetch(`${base}/api/reviews/${id}/${action}`, {method: 'POST', headers: {origin: 'https://example.com'}})).status, 403);
  }
  assert.equal((await fetch(`${base}/api/sessions/${f.session.id}/implement`, {method: 'POST', headers: {origin: 'https://example.com'}})).status, 403);
  const {token} = await (await fetch(`${base}/api/config`)).json();
  const requestId = crypto.randomUUID(), instructions = 'Only confirm write access. ' + 'Keep investigating. '.repeat(250);
  const response = await fetch(`${base}/api/sessions/${f.session.id}/implement`, {
    method: 'POST', headers: {'x-factory-token': token, 'content-type': 'application/json'}, body: JSON.stringify({requestId, instructions}),
  });
  assert.equal(response.status, 200);
  assert.ok(f.launches.at(-1).args.at(-1).endsWith(`User request: ${instructions}`));

});

test('a queued review survives a service restart without restarting implementation', async t => {
  const f = await fixture(t, async ({signal}) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Interrupted')), {once: true})));
  const run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'recoverable result\n');
  await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'generating');
  await f.reviewService.close();
  assert.equal((await f.store.session.fetch(reviewQuery))[0].state, 'queued');
  // A crash can leave the prior SDK attempt persisted as generating.
  await f.store.transact(tx => tx.update(reviews, [run.id], {state: 'generating'}));
  let calls = 0;
  const resumed = await createReviewService(f.store, f.directory, {interval: 100000, generate: async input => {calls++; return answer(JSON.parse(await readFile(path.join(input.directory, 'diff.json'), 'utf8')).files);}});
  try {
    await resumed.tick();
    await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
    assert.equal(calls, 1); assert.equal(f.launches.length, 2);
  } finally {await resumed.close();}
});

test('rename, deletion, binary, and empty diffs retain their actual Git representation', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-diff-edges-')); t.after(() => rm(directory, {recursive: true, force: true}));
  const repo = await repository(directory);
  await writeFile(path.join(repo, 'delete.txt'), 'delete me\n'); await git(repo, ['add', '.']); await git(repo, ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'Fixture']);
  const baseline = await captureTree(repo);
  const {rename} = await import('node:fs/promises');
  await rename(path.join(repo, 'source.txt'), path.join(repo, 'renamed.txt')); await rm(path.join(repo, 'delete.txt'));
  await writeFile(path.join(repo, 'binary.bin'), Buffer.from([0, 1, 2, 3]));
  const result = await snapshotChanges(repo, baseline, path.join(directory, 'result'), crypto.randomUUID());
  assert.ok(result.files.find(file => file.path === 'renamed.txt').status.startsWith('R'));
  assert.equal(result.files.find(file => file.path === 'delete.txt').status, 'D');
  assert.match(result.files.find(file => file.path === 'binary.bin').patch, /GIT binary patch/);
  const empty = await snapshotChanges(repo, result.tree, path.join(directory, 'empty'), crypto.randomUUID());
  assert.deepEqual(empty.files, []);
});


test('review merge endpoints persist successful push and mark task Done', async t => {
  const f = await fixture(t), remote = path.join(f.directory, 'remote.git');
  await mkdir(remote); await git(remote, ['init', '--bare']);
  await git(f.repo, ['config', 'user.name', 'Test']); await git(f.repo, ['config', 'user.email', 'test@localhost']);
  await git(f.repo, ['remote', 'set-url', 'origin', remote]); await git(f.repo, ['push', 'origin', 'HEAD:refs/heads/main']);
  const run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'greeting\n'); await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  const server = createFactoryServer(f.store, {reviewService: f.reviewService});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {server.closeAllConnections(); server.close();});
  const base = `http://127.0.0.1:${server.address().port}`, {token} = await (await fetch(`${base}/api/config`)).json();
  const post = (action, data) => fetch(`${base}/api/reviews/${run.id}/${action}`, {method: 'POST', headers: {'x-factory-token': token, 'content-type': 'application/json'}, body: JSON.stringify(data)});
  const prepared = await post('prepare-merge', {}); assert.equal(prepared.status, 200);
  const draft = await prepared.json(); assert.equal(draft.message, 'Add reviewed greeting');
  assert.equal((await f.store.session.fetch(taskQuery))[0].status, 'in_review');
  const merged = await post('merge', {token: draft.token, message: 'Add reviewed greeting'}); assert.equal(merged.status, 200);
  const result = await merged.json(); assert.equal(result.state, 'pushed');
  assert.equal((await f.store.session.fetch(sessionQuery))[0].state, 'merged');
  await assert.rejects(f.sessionService.resume(f.session.id), /already been merged/);
  assert.equal((await f.store.session.fetch(taskQuery))[0].status, 'done');
  assert.equal((await f.store.session.fetch(runQuery))[0].evidence.merge.commit, (await git(remote, ['rev-parse', 'main'])).trim());
  assert.equal((await post('merge', {token: draft.token})).status, 200);
});

async function submitRevision(f, run, id, summary = 'Revised the greeting.') {
  const helper = new URL('../skills/implement/scripts/complete.mjs', import.meta.url).pathname;
  await new Promise((resolve, reject) => {
    let stderr = '';
    const child = spawn(process.execPath, [helper, '--run', run.id, '--inbox', path.join(f.directory, 'implementations', run.id, 'inbox'), '--revision', id], {cwd: f.session.snapshot.worktree, stdio: ['pipe', 'ignore', 'pipe']});
    child.stderr.on('data', data => {stderr += data;}); child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(stderr)));
    child.stdin.end(JSON.stringify({outcome: 'complete', summary, screenshots: []}));
  });
}
test('explicit revisions keep the same session, regenerate full reviews and commit messages, and deduplicate submissions', async t => {
  const f = await fixture(t), original = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'initial implementation\n'); await complete(f, original);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  assert.equal((await f.store.session.fetch(sessionQuery))[0].state, 'running');
  await writeFile(path.join(f.session.snapshot.worktree, 'extra.txt'), 'revision one\n');
  await f.reviewService.tick(); assert.equal((await f.store.session.fetch(runQuery)).length, 1);
  const revision = crypto.randomUUID();
  await submitRevision(f, original, revision); await submitRevision(f, original, revision, 'Duplicate'); await f.reviewService.tick();
  await eventually(async () => (await f.store.session.fetch(reviewQuery)).find(row => row.id === revision)?.state === 'ready');
  const [first, second] = await f.store.session.fetch(runQuery);
  assert.equal(second.baseline, first.baseline); assert.equal(second.sessionId, first.sessionId);
  assert.equal(second.evidence.summary, 'Revised the greeting.');
  const diff = await f.reviewService.diff(revision);
  assert.deepEqual(diff.files.map(file => file.path), ['extra.txt', 'source.txt']);
  assert.match(diff.raw, /initial implementation/);
  assert.equal((await f.store.session.fetch(reviewQuery))[0].stale, true);
  assert.equal((await f.store.session.fetch(reviewQuery))[1].content.commitMessage, 'Add reviewed greeting');
  assert.equal((await f.store.session.fetch(sessionQuery))[0].state, 'running'); assert.equal(f.launches.length, 2);
  const third = crypto.randomUUID();
  await writeFile(path.join(f.session.snapshot.worktree, 'extra.txt'), 'revision two\n'); await submitRevision(f, original, third); await f.reviewService.tick();
  await eventually(async () => (await f.store.session.fetch(reviewQuery)).find(row => row.id === third)?.state === 'ready');
  assert.equal(f.calls.length, 3); assert.equal(f.launches.length, 2);
  assert.equal((await f.store.session.fetch(taskQuery))[0].status, 'in_review');
});
test('a revision freezes source at the explicit hook, even if later unsubmitted edits arrive before polling', async t => {
  const f = await fixture(t), run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'first\n'); await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  const revision = crypto.randomUUID(); await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'submitted\n');
  await submitRevision(f, run, revision); await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'not submitted\n');
  await f.reviewService.tick();
  await eventually(async () => (await f.store.session.fetch(reviewQuery)).find(row => row.id === revision)?.state === 'ready');
  assert.match((await f.reviewService.diff(revision)).raw, /\+submitted/);
  assert.doesNotMatch((await f.reviewService.diff(revision)).raw, /not submitted/);
  assert.equal((await f.store.session.fetch(reviewQuery)).find(row => row.id === revision).stale, true);
});
test('stopped implementation resumes the same conversation without starting a new implementation revision', async t => {
  const f = await fixture(t), run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'first\n'); await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  await f.sessionService.stop(f.session.id);
  await eventually(async () => (await f.store.session.fetch(sessionQuery))[0].state === 'stopped');
  await f.sessionService.resume(f.session.id);
  assert.equal((await f.store.session.fetch(runQuery)).length, 1);
  assert.equal(f.launches.length, 3); assert.ok(f.launches.at(-1).args.includes(run.context.threadId));
  assert.deepEqual(f.runtimes.at(-1).resume, {threadId: run.context.threadId, kind: 'implement'});
  assert.match(f.launches.at(-1).args.at(-1), /--revision/);
  assert.equal(f.launches.at(-1).options.cwd, f.session.snapshot.worktree);
});

test('failed push leaves the revision session open; successful retry closes it', async t => {
  const f = await fixture(t), remote = path.join(f.directory, 'remote.git');
  await mkdir(remote); await git(remote, ['init', '--bare']);
  await git(f.repo, ['config','user.name','Test']); await git(f.repo, ['config','user.email','test@localhost']);
  await git(f.repo, ['remote','set-url','origin',remote]); await git(f.repo, ['push','origin','HEAD:refs/heads/main']);
  const run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await writeFile(path.join(f.session.snapshot.worktree,'source.txt'),'ready to merge\n'); await complete(f,run);
  await eventually(async ()=>(await f.store.session.fetch(reviewQuery))[0]?.state==='ready');
  const hook=path.join(remote,'hooks/pre-receive'); await writeFile(hook,'#!/bin/sh\nexit 1\n',{mode:0o755});
  const draft=await f.reviewService.prepareMerge(run.id);
  await assert.rejects(f.reviewService.merge(run.id,{token:draft.token,message:draft.message}),/push.*failed/);
  assert.equal((await f.store.session.fetch(sessionQuery))[0].state,'running');
  await rm(hook); const retry=await f.reviewService.prepareMerge(run.id);
  await f.reviewService.merge(run.id,{token:retry.token});
  assert.equal((await f.store.session.fetch(sessionQuery))[0].state,'merged');
});

 test('frozen completions generate reviews while the agent remains active, including revisions', async t => {
  const f = await fixture(t), run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await eventually(async () => (await f.store.session.fetch(sessionQuery))[0].activity === 'idle');
  const cwd = f.session.snapshot.worktree;
  await writeFile(path.join(cwd, 'source.txt'), 'submitted initial\n');
  const tree = await captureTree(cwd);
  await f.store.transact(tx => tx.update(sessions, [f.session.id], {activity: 'working'}));
  await writeFile(path.join(f.directory, 'implementations', run.id, 'inbox/completion.json'), JSON.stringify({runId: run.id, sourceTree: tree, outcome: 'complete', summary: 'Ready', screenshots: []}));
  await writeFile(path.join(cwd, 'source.txt'), 'later edit\n');
  await f.reviewService.tick();
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  assert.match((await f.reviewService.diff(run.id)).raw, /submitted initial/);
  assert.equal((await f.store.session.fetch(reviewQuery))[0].stale, true);
  for (const activity of ['working', 'waiting', 'unknown']) {
    await f.store.transact(tx => tx.update(sessions, [f.session.id], {activity}));
    const id = crypto.randomUUID();
    await submitRevision(f, run, id); await f.reviewService.tick();
    await eventually(async () => (await f.store.session.fetch(reviewQuery)).find(row => row.id === id)?.state === 'ready');
    const session = (await f.store.session.fetch(sessionQuery))[0];
    assert.equal(session.state, 'running'); assert.equal(session.activity, activity);
    assert.equal((await f.store.session.fetch(reviewQuery)).find(row => row.id === id).content.commitMessage, 'Add reviewed greeting');
  }
  assert.equal(f.launches.length, 2);
});

test('manual summary refresh snapshots edits, prevents duplicates, preserves history and leaves the session open', async t => {
  let release, started;
  const startedPromise = new Promise(resolve => {started = resolve;});
  let generation = 0;
  const f = await fixture(t, async input => {
    if (++generation === 2) {started(); await new Promise(resolve => {release = resolve;});}
    return answer(JSON.parse(await readFile(path.join(input.directory, 'diff.json'), 'utf8')).files);
  });
  const run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  const cwd = f.session.snapshot.worktree;
  await writeFile(path.join(cwd, 'source.txt'), 'initial\n'); await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  assert.deepEqual(await f.reviewService.refresh(run.id), {id: run.id});
  await writeFile(path.join(cwd, 'source.txt'), 'manual revision\n');
  // Ordinary edits never create another review automatically.
  await f.reviewService.tick(); assert.equal((await f.store.session.fetch(reviewQuery)).length, 1);
  const server = createFactoryServer(f.store, {reviewService: f.reviewService});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {server.closeAllConnections(); server.close();});
  const base = `http://127.0.0.1:${server.address().port}`, {token} = await (await fetch(`${base}/api/config`)).json();
  const response = await fetch(`${base}/api/reviews/${run.id}/refresh`, {method: 'POST', headers: {'x-factory-token': token}});
  assert.equal(response.status, 200);
  const next = await response.json();
  await assert.rejects(f.reviewService.refresh(run.id), /latest revision/);
  await assert.rejects(f.reviewService.refresh(next.id), /already in progress/);
  await f.reviewService.tick(); await startedPromise;
  try {
    await writeFile(path.join(cwd, 'source.txt'), 'later unsubmitted edit\n');
    assert.match((await f.reviewService.diff(next.id)).raw, /manual revision/);
  } finally {release();}
  await eventually(async () => (await f.store.session.fetch(reviewQuery)).find(row => row.id === next.id)?.state === 'ready');
  const history = await f.store.session.fetch(reviewQuery);
  assert.equal(history.length, 2); assert.ok(history.every(row => row.stale));
  assert.equal(history[1].content.commitMessage, 'Add reviewed greeting');
  const latestRun = (await f.store.session.fetch(runQuery)).at(-1);
  assert.equal(latestRun.baseline, run.baseline); assert.deepEqual(latestRun.evidence.checks, []);
  assert.equal((await f.store.session.fetch(sessionQuery))[0].state, 'running');
  // Explicit agent regeneration still works from its original inbox after a manual update.
  const requested = crypto.randomUUID(); await submitRevision(f, run, requested); await f.reviewService.tick();
  await eventually(async () => (await f.store.session.fetch(reviewQuery)).find(row => row.id === requested)?.state === 'ready');
  assert.equal((await f.store.session.fetch(reviewQuery)).length, 3);
});

test('each new summary fetches main, preserves frozen reviews, and never falls back after fetch failure', async t => {
  const f = await fixture(t), run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  const upstream = path.join(f.directory, 'upstream');
  await git(f.repo, ['clone', '--branch', 'main', path.join(f.directory, 'origin.git'), upstream]);
  async function advance(text) {
    await writeFile(path.join(upstream, 'remote.txt'), text);
    await git(upstream, ['add', '.']);
    await git(upstream, ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'Advance main']);
    await git(upstream, ['push', 'origin', 'main']);
    return (await git(upstream, ['rev-parse', 'HEAD'])).trim();
  }
  const firstMain = await advance('first main\n');
  const cwd = f.session.snapshot.worktree, head = await git(cwd, ['rev-parse', 'HEAD']);
  await writeFile(path.join(cwd, 'source.txt'), 'task edit\n'); await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  const initial = await f.reviewService.diff(run.id);
  assert.equal(initial.mainCommit, firstMain); assert.equal(initial.baseCommit, head.trim());
  assert.deepEqual(initial.files.map(f => f.path), ['source.txt']);
  const secondMain = await advance('second main\n');
  // Unrelated upstream changes do not change the task diff.
  assert.deepEqual(await f.reviewService.refresh(run.id), {id: run.id});
  await writeFile(path.join(cwd, 'source.txt'), 'updated task edit\n');
  const next = await f.reviewService.refresh(run.id); assert.notEqual(next.id, run.id);
  await f.reviewService.tick();
  await eventually(async () => (await f.store.session.fetch(reviewQuery)).find(row => row.id === next.id)?.state === 'ready');
  assert.equal((await f.reviewService.diff(next.id)).mainCommit, secondMain);
  assert.deepEqual((await f.reviewService.diff(next.id)).files.map(f => f.path), ['source.txt']);
  assert.deepEqual(await f.reviewService.diff(run.id), initial);
  const thirdMain = await advance('third main\n'), revision = crypto.randomUUID();
  await submitRevision(f, run, revision); await f.reviewService.tick();
  await eventually(async () => (await f.store.session.fetch(reviewQuery)).find(row => row.id === revision)?.state === 'ready');
  assert.equal((await f.reviewService.diff(revision)).mainCommit, thirdMain);
  assert.equal(await git(cwd, ['rev-parse', 'HEAD']), head);
  assert.equal(await readFile(path.join(cwd, 'source.txt'), 'utf8'), 'updated task edit\n');
  await git(cwd, ['add', '.']);
  await git(cwd, ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'Task change']);
  await git(cwd, ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'merge', '--no-edit', 'origin/main']);
  await writeFile(path.join(cwd, 'untracked.txt'), 'new task file\n');
  const merged = await f.reviewService.refresh(revision);
  await f.reviewService.tick();
  await eventually(async () => (await f.store.session.fetch(reviewQuery)).find(row => row.id === merged.id)?.state === 'ready');
  const mergedDiff = await f.reviewService.diff(merged.id);
  assert.equal(mergedDiff.baseCommit, thirdMain);
  assert.deepEqual(mergedDiff.files.map(f => f.path), ['source.txt', 'untracked.txt']);
  await git(f.repo, ['remote', 'set-url', 'origin', path.join(f.directory, 'missing.git')]);
  await assert.rejects(f.reviewService.refresh(merged.id), /Could not fetch origin\/main/);
  assert.equal((await f.store.session.fetch(reviewQuery)).length, 4);
});

test('live diff follows edits and newly added files without regenerating the walkthrough', async t => {
  const f = await fixture(t), run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  const cwd = f.session.snapshot.worktree;
  await writeFile(path.join(cwd, 'source.txt'), 'reviewed\n'); await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  const saved = await f.reviewService.diff(run.id);
  await writeFile(path.join(cwd, 'source.txt'), 'current\n');
  await writeFile(path.join(cwd, 'added.txt'), 'added\n');
  const live = await f.reviewService.liveDiff(run.id);
  assert.equal(live.stale, true); assert.deepEqual(live.files.map(file => file.path), ['added.txt', 'source.txt']);
  assert.match(live.raw, /current/);
  await rm(path.join(cwd, 'added.txt'));
  assert.deepEqual((await f.reviewService.liveDiff(run.id)).files.map(file => file.path), ['source.txt']);
  assert.deepEqual(await f.reviewService.diff(run.id), saved);
  assert.equal(f.calls.length, 1); assert.equal((await f.store.session.fetch(reviewQuery)).length, 1);
  await f.store.transact(tx => tx.update(reviews, [run.id], {stale: true}));
  const draft = await f.reviewService.prepareMerge(run.id);
  assert.equal(draft.summaryOutdated, true); assert.match(draft.patch, /current/);
});


test('Claude implements in the same conversation and routes its completed review to Claude', async t => {
  const f = await fixture(t, undefined, 'claude');
  const run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  assert.equal(run.context.provider, 'claude');
  const resumed = f.launches.at(-1);
  assert.equal(resumed.bin, process.env.FACTORY_CLAUDE_BIN || 'claude');
  assert.ok(resumed.args.includes('--resume')); assert.ok(resumed.args.includes(run.context.threadId));
  assert.ok(resumed.args.includes('auto')); assert.ok(!resumed.args.includes('--sandbox'));
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'Claude implementation\n');
  await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  assert.equal(f.calls[0].provider, 'claude');
  await f.sessionService.stop(f.session.id);
  await eventually(async () => (await f.store.session.fetch(sessionQuery))[0].state === 'stopped');
  await f.sessionService.resume(f.session.id);
  assert.ok(f.launches.at(-1).args.includes(run.context.threadId));
  assert.equal((await f.store.session.fetch(runQuery)).length, 1);
});

test('Claude merge preview unblocks only after activity recovers to idle', async t => {
  const f = await fixture(t, undefined, 'claude');
  const run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  await writeFile(path.join(f.session.snapshot.worktree, 'source.txt'), 'ready\n'); await complete(f, run);
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  for (const activity of ['unknown', 'working', 'waiting']) {
    await f.store.transact(tx => tx.update(sessions, [f.session.id], {activity}));
    await assert.rejects(f.reviewService.prepareMerge(run.id), /become idle/);
  }
  await f.store.transact(tx => tx.update(sessions, [f.session.id], {activity: 'idle'}));
  assert.ok((await f.reviewService.prepareMerge(run.id)).token);
});

test('screenshot-only iterations preserve summary, freeze images, deduplicate and survive restart', async t => {
  const f = await fixture(t), run = await f.sessionService.implement(f.session.id, crypto.randomUUID());
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const image = path.join(f.session.snapshot.worktree, 'shot.png'); await writeFile(image, png);
  await complete(f, run, {screenshots: [image]});
  await eventually(async () => (await f.store.session.fetch(reviewQuery))[0]?.state === 'ready');
  const before = (await f.store.session.fetch(reviewQuery))[0];
  const inbox = path.join(f.directory, 'implementations', run.id, 'inbox');
  const helper = new URL('../skills/implement/scripts/complete.mjs', import.meta.url).pathname;
  async function submit(id, screenshots, summary = 'Updated UI') {
    const child = spawn(process.execPath, [helper, '--run', run.id, '--inbox', inbox, '--revision', id, '--screenshots-only'], {cwd: f.session.snapshot.worktree, stdio: ['pipe', 'ignore', 'pipe']});
    let errors = ''; child.stderr.on('data', data => errors += data);
    const exit = new Promise(resolve => child.once('exit', resolve));
    child.stdin.end(JSON.stringify({outcome: 'complete', summary, screenshots}));
    assert.equal(await exit, 0, errors);
  }
  const id = crypto.randomUUID(); await submit(id, [image]);
  await writeFile(image, 'changed after submission');
  await submit(id, [image]); // Retry must not read or replace the frozen image.
  await f.reviewService.tick(); await f.reviewService.tick();
  let current = (await f.store.session.fetch(runQuery))[0];
  assert.equal(current.evidence.screenshotRounds.length, 1);
  assert.deepEqual(await f.reviewService.image(run.id, current.evidence.screenshotRounds[0].screenshots[0]), png);
  assert.deepEqual(await f.reviewService.image(run.id, 'screenshot-1.png'), png);
  const empty = crypto.randomUUID(); await submit(empty, [], 'No visual effect.'); await f.reviewService.tick();
  current = (await f.store.session.fetch(runQuery))[0];
  assert.equal(current.evidence.screenshotRounds.length, 2);
  assert.equal(current.evidence.screenshotRounds.find(round => round.id === empty).reason, 'No visual effect.');
  assert.equal(f.calls.length, 1);
  const after = (await f.store.session.fetch(reviewQuery))[0];
  assert.deepEqual(after.content, before.content); assert.equal(after.sourceTree, before.sourceTree);
  assert.equal((await f.store.session.fetch(runQuery)).length, 1);
  await f.reviewService.close();
  const restarted = await createReviewService(f.store, f.directory, {interval: 100000, generate: async () => {throw new Error('Must not regenerate');}});
  try {await restarted.tick(); assert.equal((await f.store.session.fetch(runQuery))[0].evidence.screenshotRounds.length, 2);}
  finally {await restarted.close();}
});

test('screenshot ingestion rejects outside paths and invalid PNG files', async t => {
  const {copyScreenshots} = await import('../server/screenshot-rounds.mjs');
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-shots-')); t.after(() => rm(directory, {recursive: true, force: true}));
  const allowed = path.join(directory, 'allowed'); await mkdir(allowed);
  const outside = path.join(directory, 'outside.png'); await writeFile(outside, 'invalid');
  await assert.rejects(copyScreenshots([outside], [allowed], path.join(directory, 'out')), /inside/);
  const invalid = path.join(allowed, 'bad.png'); await writeFile(invalid, 'invalid');
  await assert.rejects(copyScreenshots([invalid], [allowed], path.join(directory, 'out')), /PNG/);
});

test('terminal implement shortcut preserves typed and pasted instructions', () => {
  const requests = [], sent = [];
  const shortcut = implementShortcut(data => sent.push(data), text => requests.push(text), () => {});
  shortcut.enable(true);
  for (const char of '/implement Just confirm write access.') shortcut.input(char);
  shortcut.input('\r');
  shortcut.input('\x1b[200~/implement Investigate first.\nDo not implement.\x1b[201~');
  shortcut.input('\r');
  shortcut.input('/implement ');
  shortcut.input('\x1b[200~Only investigate.\x1b[201~');
  shortcut.input('\r');
  assert.deepEqual(requests, ['Just confirm write access.', 'Investigate first.\nDo not implement.', 'Only investigate.']);
  assert.deepEqual(sent, []);
  shortcut.input('/implementation\r');
  assert.equal(sent.join(''), '/implementation\r');
});
