import {mkdir, mkdtemp, rename, rm, writeFile, link, unlink, access} from 'node:fs/promises';
import path from 'node:path';
import {copyScreenshots} from '../../../server/screenshot-rounds.mjs';
import {captureTree, pinTree, git} from '../../../server/change-snapshot.mjs';
const args = process.argv.slice(2), value = key => args[args.indexOf(key) + 1];
const id = value('--run'), originalInbox = value('--inbox'), revision = args.includes('--revision') ? value('--revision') : undefined;
if (revision !== undefined && !/^[0-9a-f-]{36}$/.test(revision)) throw new Error('Provide a UUID for --revision.');
const screenshotsOnly = args.includes('--screenshots-only');
if (screenshotsOnly && !revision) throw new Error('--screenshots-only requires --revision UUID.');
const inbox = screenshotsOnly ? path.join(originalInbox, 'screenshot-rounds', revision) : revision ? path.join(originalInbox, 'revisions', revision) : originalInbox;
if (!args.includes('--run') || !args.includes('--inbox') || !/^[0-9a-f-]{36}$/.test(id) || !path.isAbsolute(inbox)) throw new Error('Provide --run UUID --inbox absolute-path.');
let input = '';
for await (const chunk of process.stdin) {input += chunk; if (input.length > 65536) throw new Error('Completion report is too large.');}
const report = JSON.parse(input);
if (!['complete', 'blocked'].includes(report.outcome) || typeof report.summary !== 'string') throw new Error('Report needs outcome and summary.');
await mkdir(screenshotsOnly ? path.dirname(inbox) : inbox, {recursive: true});
const destination = path.join(inbox, screenshotsOnly ? 'report.json' : 'completion.json');
if (await access(destination).then(() => true, () => false)) {console.log('Completion already submitted.'); process.exit(0);}
const worktree = (await git(process.cwd(), ['rev-parse', '--show-toplevel'])).trim();
const sourceHead = (await git(worktree, ['rev-parse', 'HEAD'])).trim();
const sourceTree = await captureTree(worktree);
await pinTree(worktree, sourceTree, `refs/factory/completions/${revision || id}`);
if (screenshotsOnly) {
  const staging = await mkdtemp(path.join(path.dirname(inbox), '.pending-'));
  try {
    const screenshots = await copyScreenshots(report.screenshots || [], [worktree, originalInbox], staging);
    if (!screenshots.length && !report.summary.trim()) throw new Error('Explain why screenshots are unavailable.');
    await writeFile(path.join(staging, 'report.json'), JSON.stringify({id: revision, runId: id, sourceTree, submittedAt: new Date().toISOString(), screenshots, reason: screenshots.length ? '' : report.summary}));
    try {await rename(staging, inbox);} catch (error) {if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;}
  } finally {await rm(staging, {recursive: true, force: true});}
  console.log('Screenshot round submitted. Summary unchanged. End your current turn.');
  process.exit(0);
}
const temp = path.join(inbox, `completion-${process.pid}.tmp`);
await writeFile(temp, JSON.stringify({...report, sourceTree, sourceHead, runId: revision || id, ...(revision ? {parentRunId: id} : {}), submittedAt: new Date().toISOString()})); try {await link(temp, destination);} catch (error) {if (error.code !== 'EEXIST') throw error;} finally {await unlink(temp);}
console.log('Completion submitted. Factory will refresh the walkthrough in the background. Send a brief final response and end your current turn now. Do not poll or sleep; Factory keeps the session open for feedback. For later edits, submit fresh screenshots when possible with --revision UUID --screenshots-only; explain unavailable screenshots in summary. Do not regenerate the summary unless the user explicitly asks; they can click Update summary in Factory.');
