import {mkdir, readFile, readdir, realpath, stat, copyFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {implementationRuns, runQuery, sessionQuery} from '../src/model.ts';

export async function copyScreenshots(files, roots, destination, prefix = '') {
  if (!Array.isArray(files) || files.length > 20) throw new Error('Provide at most 20 screenshots.');
  const allowed = await Promise.all(roots.map(root => realpath(root)));
  await mkdir(destination, {recursive: true});
  const names = [];
  for (const file of files) {
    const actual = await realpath(file), info = await stat(actual);
    if (!allowed.some(root => actual.startsWith(root + path.sep))) throw new Error('Screenshot must be inside the implementation worktree or inbox.');
    if (!info.isFile() || info.size > 20 * 1024 * 1024) throw new Error('Screenshot exceeds the 20 MiB limit.');
    if (!(await readFile(actual)).subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('Screenshots must be PNG files.');
    const name = `${prefix}screenshot-${names.length + 1}.png`;
    await copyFile(actual, path.join(destination, name)); names.push(name);
  }
  return names;
}
const reportSchema = z.object({id: z.uuid(), runId: z.uuid(), submittedAt: z.iso.datetime(), sourceTree: z.string().regex(/^[0-9a-f]{40,64}$/), screenshots: z.array(z.string().regex(/^screenshot-\d+\.png$/)).max(20), reason: z.string().max(20000).default('')});
export async function receiveScreenshotRounds(store, root) {
  const sessions = await store.database.fetch(sessionQuery);
  for (const run of await store.database.fetch(runQuery)) {
    if (sessions.find(session => session.id === run.sessionId)?.state === 'merged') continue;
    const inbox = path.join(root, run.id, 'inbox/screenshot-rounds');
    for (const id of await readdir(inbox).catch(() => [])) {
      if (!z.uuid().safeParse(id).success || run.evidence.screenshotRounds?.some(round => round.id === id)) continue;
      const source = path.join(inbox, id);
      let raw; try {raw = await readFile(path.join(source, 'report.json'), 'utf8');} catch (error) {if (error.code === 'ENOENT') continue; throw error;}
      try {
        if (raw.length > 65536) throw new Error('Screenshot report too large.');
        const report = reportSchema.parse(JSON.parse(raw));
        if (report.id !== id || report.runId !== run.id) throw new Error('Screenshot round identity mismatch.');
        const screenshots = await copyScreenshots(report.screenshots.map(name => path.join(source, name)), [source], path.join(root, run.id), `round-${id}-`);
        await store.transact(async tx => {
          const current = await tx.get(implementationRuns, [run.id]);
          const rounds = current.evidence.screenshotRounds || [];
          if (rounds.some(round => round.id === id)) return;
          await tx.update(implementationRuns, [run.id], {evidence: {...current.evidence, screenshotRounds: [...rounds, {...report, screenshots}]}, updatedAt: new Date().toISOString()});
        });
      } catch (error) {console.error(`Screenshot round ${id}:`, error.message);}
    }
  }
}
