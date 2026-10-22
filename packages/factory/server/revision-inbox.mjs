import {readdir, readFile, mkdir, cp, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {implementationRuns, reviews, tasks, runQuery, reviewQuery, sessionQuery} from '../src/model.ts';

// A new immutable inbox per explicit revision, never an idle/end-of-turn heuristic.
export async function receiveRevisions(store, root) {
  const all = await store.database.fetch(runQuery), sessions = await store.database.fetch(sessionQuery);
  const candidates = [];
  for (const parent of all) {
    const folder = path.join(root, parent.id, 'inbox/revisions');
    for (const name of await readdir(folder).catch(() => [])) {
      if (!z.uuid().safeParse(name).success || all.some(run => run.id === name)) continue;
      const source = path.join(folder, name);
      let raw; try {raw = await readFile(path.join(source, 'completion.json'), 'utf8');} catch (error) {if (error.code === 'ENOENT') continue; throw error;}
      if (raw.length > 65536) throw new Error('Revision completion report too large.');
      const report = z.object({runId: z.uuid(), sourceTree: z.string().regex(/^[0-9a-f]{40,64}$/).optional(), sourceHead: z.string().regex(/^[0-9a-f]{40,64}$/).optional(), parentRunId: z.uuid(), outcome: z.enum(['complete', 'blocked']), summary: z.string().max(20000), screenshots: z.array(z.string()).max(20).default([]), submittedAt: z.iso.datetime()}).parse(JSON.parse(raw));
      if (report.runId !== name || report.parentRunId !== parent.id) throw new Error('Revision completion identity does not match its inbox.');
      candidates.push({parent, source, report});
    }
  }
  candidates.sort((a, b) => a.report.submittedAt.localeCompare(b.report.submittedAt));
  for (const {parent, source, report} of candidates) {
    const session = sessions.find(row => row.id === parent.sessionId);
    if (!session || session.state === 'merged' || (!report.sourceTree && ['starting', 'running'].includes(session.state) && session.activity !== 'idle')) continue;
    const current = await store.database.fetch(runQuery), latest = current.filter(row => row.taskId === parent.taskId).at(-1);
    const origin = parent.context.rootRunId || parent.id;
    if (latest?.sessionId !== parent.sessionId || (latest.context.rootRunId || latest.id) !== origin || current.some(row => row.id === report.runId)) continue;
    const inbox = path.join(root, report.runId, 'inbox');
    await mkdir(inbox, {recursive: true}); await cp(source, inbox, {recursive: true});
    const screenshots = report.screenshots.map(file => file.startsWith(source + path.sep) ? inbox + file.slice(source.length) : file);
    await writeFile(path.join(inbox, 'completion.json'), JSON.stringify({...report, screenshots}));
    const previous = await store.database.fetch(reviewQuery), now = new Date(Math.max(Date.now(), Date.parse(latest.createdAt) + 1)).toISOString();
    await store.transact(async tx => {
      const task = await tx.get(tasks, [parent.taskId]);
      if (!task || task.archived || task.status === 'done') return;
      for (const prior of current) if (prior.taskId === parent.taskId && ['implementing', 'interrupted'].includes(prior.state)) await tx.update(implementationRuns, [prior.id], {state: 'superseded', updatedAt: now});
      await tx.insert(implementationRuns, {id: report.runId, taskId: parent.taskId, sessionId: parent.sessionId, baseline: parent.baseline,
        state: 'implementing', context: {...parent.context, rootRunId: origin, requestId: report.runId}, evidence: {}, error: '', createdAt: now, updatedAt: now});
      for (const review of previous) if (review.taskId === parent.taskId && !review.stale) await tx.update(reviews, [review.id], {stale: true, updatedAt: now});
      await tx.update(tasks, [task.id], {status: 'ready_to_build', revision: task.revision + 1, updatedAt: now});
    });
  }
}
