import {mkdir, readFile, writeFile, readdir, cp, realpath, stat} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {implementationRuns as runs, reviews, runQuery, reviewQuery, sessionQuery, taskQuery, tasks} from '../src/model.ts';
import {captureTree, pinTree, snapshotChanges} from './change-snapshot.mjs';
import {generateWalkthrough, validateWalkthrough} from './walkthrough.mjs';
import {packageRoot} from './paths.mjs';
import {receiveRevisions} from './revision-inbox.mjs';
import {createMergeService} from './merge.mjs';
const reportSchema = z.object({runId: z.uuid(), sourceTree: z.string().regex(/^[0-9a-f]{40,64}$/).optional(), outcome: z.enum(['complete', 'blocked']), summary: z.string().max(20000), screenshots: z.array(z.string()).max(20).default([])});
const checkSchema = z.object({id: z.uuid(), command: z.array(z.string()).min(1), cwd: z.string(), startedAt: z.string(), endedAt: z.string(), exitCode: z.number().int(), output: z.string().max(600000), truncated: z.boolean()});
const now = () => new Date().toISOString();
export async function createReviewService(store, directory, {executable, generate = generateWalkthrough, generateMessage, onMerged = async () => {}, startPaused = false, interval = 1000} = {}) {
  const root = path.join(directory, 'implementations');
  await mkdir(root, {recursive: true});
  const runRows = () => store.database.fetch(runQuery), reviewRows = () => store.database.fetch(reviewQuery);
  const folder = id => path.join(root, z.uuid().parse(id));
  const patch = (table, id, values) => store.transact(tx => tx.update(table, [id], {...values, updatedAt: now()}));
  let suspended = startPaused;
  let closed = false, polling = false, worker, controller, lastAudit = 0;
  const active = new Set(['implementing', 'reviewing']);
  const merging = createMergeService({executable, generate: generateMessage,
    async load(id) {
      z.uuid().parse(id);
      const all = await runRows(), run = all.find(row => row.id === id), review = (await reviewRows()).find(row => row.id === id);
      if (!run || !review) throw new Error('Change summary not found.');
      const sessions = await store.database.fetch(sessionQuery), session = sessions.find(row => row.id === run.sessionId);
      const task = (await store.database.fetch(taskQuery)).find(row => row.id === run.taskId);
      return {cwd: run.context.worktree, tree: review.sourceTree, baseline: run.baseline, source: path.join(folder(id), 'source'), title: run.context.title,
        commitMessage: review.content?.commitMessage, branch: session?.snapshot.branch, merge: run.evidence.merge,
        ready: !closed && review.state === 'ready' && !review.stale && all.filter(row => row.taskId === run.taskId).at(-1)?.id === id && !!task && !task.archived,
        active: sessions.some(row => row.taskId === run.taskId && row.state === 'running' && row.activity !== 'idle')};
    },
    async save(id, merge) {
      await store.transact(async tx => {
        const run = await tx.get(runs, [id]);
        await tx.update(runs, [id], {evidence: {...run.evidence, merge}, updatedAt: now()});
        if (merge.state === 'pushed') {
          const task = await tx.get(tasks, [run.taskId]);
          if (task) await tx.update(tasks, [task.id], {status: 'done', revision: task.revision + 1, updatedAt: now()});
        }
      });
      if (merge.state === 'pushed') {
        const run = (await runRows()).find(row => row.id === id);
        await onMerged(run.taskId);
      }
    },
  });
  // Resume walkthrough jobs; persistent session hosts keep implementation alive.
  for (const row of await reviewRows()) if (row.state === 'generating') await patch(reviews, row.id, {state: 'queued', error: ''});
  async function evidenceFor(run, report) {
    const inbox = path.join(folder(run.id), 'inbox');
    const checks = [];
    for (const file of (await readdir(path.join(inbox, 'checks')).catch(() => [])).filter(file => /^[0-9a-f-]+\.json$/.test(file)).slice(0, 100)) {
      checks.push(checkSchema.parse(JSON.parse(await readFile(path.join(inbox, 'checks', file), 'utf8'))));
    }
    checks.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const screenshots = [];
    const roots = await Promise.all([run.context.worktree, inbox].map(file => realpath(file)));
    for (const file of report.screenshots) {
      const actual = await realpath(file);
      if (!roots.some(root => actual.startsWith(root + path.sep))) throw new Error('Screenshot must be inside the implementation worktree or inbox.');
      if (!(await stat(actual)).isFile() || (await stat(actual)).size > 20 * 1024 * 1024) throw new Error('Screenshot exceeds the 20 MiB limit.');
      const header = (await readFile(actual)).subarray(0, 8);
      if (!header.equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('Screenshots must be PNG files.');
      const name = `screenshot-${screenshots.length + 1}.png`;
      await cp(actual, path.join(folder(run.id), name)); screenshots.push(name);
    }
    return {summary: report.summary, checks, screenshots};
  }
  async function receive(run) {
    const file = path.join(folder(run.id), 'inbox/completion.json');
    let raw; try {raw = await readFile(file, 'utf8');} catch (error) {if (error.code === 'ENOENT') return; throw error;}
    if (raw.length > 65536) throw new Error('Completion report too large.');
    const session = (await store.database.fetch(sessionQuery)).find(row => row.id === run.sessionId);
    if (['starting', 'running'].includes(session?.state) && session.activity !== 'idle') return;
    const report = reportSchema.parse(JSON.parse(raw));
    if (report.runId !== run.id) throw new Error('Completion belongs to a different run.');
    const evidence = await evidenceFor(run, report);
    if (report.outcome === 'blocked') {await patch(runs, run.id, {state: 'blocked', evidence, error: report.summary}); return;}
    const destination = folder(run.id);
    let snapshot;
    try {snapshot = JSON.parse(await readFile(path.join(destination, 'diff.json'), 'utf8'));}
    catch (error) {if (error.code !== 'ENOENT') throw error; snapshot = await snapshotChanges(run.context.worktree, run.baseline, destination, run.id, report.sourceTree);}
    await writeFile(path.join(destination, 'context.json'), JSON.stringify({task: {title: run.context.title, description: run.context.description}, planning: run.context.planning, evidence}, null, 2));
    await store.transact(async tx => {
      await tx.update(runs, [run.id], {state: 'reviewing', evidence, error: '', updatedAt: now()});
      if (!await tx.get(reviews, [run.id])) await tx.insert(reviews, {id: run.id, taskId: run.taskId, sessionId: run.sessionId, state: 'queued', sourceTree: snapshot.tree, content: null, threadId: '', stale: false, error: '', createdAt: now(), updatedAt: now()});
    });
  }
  async function execute(review) {
    controller = new AbortController();
    try {
      await patch(reviews, review.id, {state: 'generating', error: ''});
      const destination = folder(review.id), diff = JSON.parse(await readFile(path.join(destination, 'diff.json'), 'utf8'));
      const result = await generate({executable, directory: destination, source: diff.source, signal: controller.signal,
        onThread: threadId => patch(reviews, review.id, {threadId})});
      const content = validateWalkthrough(result, diff.files);
      const run = (await runRows()).find(row => row.id === review.id);
      const latest = (await runRows()).filter(row => row.taskId === run.taskId).at(-1);
      const stale = latest.id !== run.id || await captureTree(run.context.worktree) !== diff.tree;
      await store.transact(async tx => {
        await tx.update(reviews, [review.id], {state: 'ready', content, stale, updatedAt: now()});
        await tx.update(runs, [run.id], {state: 'ready', updatedAt: now()});
        const task = await tx.get(tasks, [run.taskId]);
        if (!stale && task && !task.archived && task.status === 'ready_to_build') await tx.update(tasks, [task.id], {status: 'in_review', revision: task.revision + 1, updatedAt: now()});
      });
    } catch (error) {
      await patch(reviews, review.id, {state: closed ? 'queued' : 'failed', error: closed ? '' : error.message});
      if (!closed) await patch(runs, review.id, {state: 'review_failed', error: error.message});
    } finally {controller = undefined;}
  }
  async function tick() {
    if (closed || suspended || polling) return;
    polling = true;
    try {
      if (!merging.isBusy()) await receiveRevisions(store, root);
      for (const run of await runRows()) if (['implementing', 'interrupted'].includes(run.state)) {
        try {await receive(run);} catch (error) {await patch(runs, run.id, {state: 'failed', error: `Completion failed: ${error.message}`});}
      }
      if (!worker) {
        const queued = (await reviewRows()).find(row => row.state === 'queued');
        if (queued) worker = execute(queued).finally(() => {worker = undefined;});
      }
      if (Date.now() - lastAudit > 5000) {
        lastAudit = Date.now();
        const allRuns = await runRows();
        for (const review of await reviewRows()) if (review.state === 'ready' && !review.stale) {
          const run = allRuns.find(row => row.id === review.id);
          if (run && await captureTree(run.context.worktree).catch(() => '') !== review.sourceTree) await patch(reviews, review.id, {stale: true});
        }
      }
    } catch (error) {console.error('Factory review queue:', error.message);} finally {polling = false;}
  }
  const timer = setInterval(() => void tick(), interval);
  return {
    async existing(sessionId, requestId) {return (await runRows()).find(run => run.sessionId === sessionId && run.context.requestId === requestId);},
    async begin(session, planning, requestId) {
      if (merging.isBusy()) throw new Error('Wait for the current merge to finish before implementing.');
      z.uuid().parse(requestId);
      const all = await runRows(), existing = all.find(run => run.sessionId === session.id && run.context.requestId === requestId);
      if (existing) return {run: existing, existing: true};
      if (all.some(run => run.taskId === session.taskId && active.has(run.state))) throw new Error('This task already has an implementation or review in progress.');
      const id = randomUUID(), inbox = path.join(folder(id), 'inbox'); await mkdir(inbox, {recursive: true});
      const baseline = session.snapshot.baselineTree || await captureTree(session.snapshot.worktree);
      await pinTree(session.snapshot.worktree, baseline, `refs/factory/baselines/${session.id}`);
      let run;
      const previousReviews = await reviewRows();
      await store.transact(async tx => {
        const task = await tx.get(tasks, [session.taskId]);
        if (!task || task.archived || task.status === 'done') throw new Error('Open an unmerged active task to implement.');
        run = {id, taskId: task.id, sessionId: session.id, state: 'implementing', baseline,
          context: {title: task.title, description: task.description, planning: planning.text, threadId: planning.threadId, worktree: session.snapshot.worktree, requestId}, evidence: {}, error: '', createdAt: now(), updatedAt: now()};
        for (const previous of all) if (previous.taskId === task.id && previous.state === 'interrupted') await tx.update(runs, [previous.id], {state: 'superseded', updatedAt: now()});
        await tx.insert(runs, run);
        await tx.update(tasks, [task.id], {status: 'ready_to_build', revision: task.revision + 1, updatedAt: now()});
        for (const review of previousReviews) if (review.taskId === task.id && !review.stale) await tx.update(reviews, [review.id], {stale: true, updatedAt: now()});
      });
      const helpers = path.join(packageRoot, 'skills/implement/scripts');
      const prompt = `The user invoked /implement. Use the implement skill at ${path.join(packageRoot, 'skills/implement/SKILL.md')}. This explicitly supersedes the planning-only instructions. Implement the task and agreed plan from this conversation. Work only in ${session.snapshot.worktree}.\n\nTask: ${run.context.title}\n${run.context.description}\n\nRun ID: ${id}\nRun inbox: ${inbox}\nVerification helper: ${path.join(helpers, 'verify.mjs')}\nCompletion helper: ${path.join(helpers, 'complete.mjs')}\nInvoke the completion helper with --run ${id} --inbox ${JSON.stringify(inbox)}, passing the completion JSON on stdin. Finish edits and checks before invoking it. Then await feedback in this same session while Factory generates the independent walkthrough. For each later revision, follow the revision workflow in the implement skill: allocate a new UUID, record checks under ${inbox}/revisions/<UUID>, and call the same completion helper with --run ${id} --inbox ${JSON.stringify(inbox)} --revision <UUID> only when the requested revision is ready. Never end the session after submitting.`;
      return {run, inbox, prompt, existing: false};
    },
    async revisionContext(sessionId) {
      const run = (await runRows()).filter(row => row.sessionId === sessionId).at(-1);
      if (!run) return undefined;
      const inbox = path.join(folder(run.id), 'inbox'), helper = path.join(packageRoot, 'skills/implement/scripts/complete.mjs');
      return {inbox, prompt: `Continue this same task conversation; keep the session open for feedback until Factory merges it. Read the implement skill at ${path.join(packageRoot, 'skills/implement/SKILL.md')} for the revision workflow. Do not edit until the user requests changes. For each requested revision allocate a fresh UUID, record checks under ${inbox}/revisions/<UUID>, and explicitly submit completion with node ${helper} --run ${run.id} --inbox ${JSON.stringify(inbox)} --revision <UUID>, passing the completion JSON on stdin. A discussion turn ending is not revision completion.`};
    },
    async interrupted(sessionId) {for (const run of await runRows()) if (run.sessionId === sessionId && run.state === 'implementing') await patch(runs, run.id, {state: 'interrupted', error: 'Session stopped. Resume this conversation to continue.'});},
    async failed(id, error) {await patch(runs, id, {state: 'failed', error});},
    async retry(id) {
      await store.transact(async tx => {
        const review = await tx.get(reviews, [id]);
        if (!review || review.state !== 'failed') throw new Error('Only a failed walkthrough can be retried.');
        await tx.update(reviews, [id], {state: 'queued', error: '', updatedAt: now()});
        await tx.update(runs, [id], {state: 'reviewing', error: '', updatedAt: now()});
      });
    },
    async diff(id) {return {...JSON.parse(await readFile(path.join(folder(id), 'diff.json'), 'utf8')), raw: await readFile(path.join(folder(id), 'changes.patch'), 'utf8')};},
    async image(id, name) {
      if (!/^screenshot-\d+\.png$/.test(name)) throw new Error('Invalid screenshot.');
      return readFile(path.join(folder(id), name));
    },
    start() {suspended = false;},
    prepareMerge: merging.prepare,
    merge: merging.merge,
    tick,
    async close() {closed = true; clearInterval(timer); controller?.abort(); while (polling || merging.isBusy()) await new Promise(resolve => setTimeout(resolve, 10)); await worker;},
  };
}
