import {mkdir, writeFile, link, unlink, access} from 'node:fs/promises';
import path from 'node:path';
const args = process.argv.slice(2), value = key => args[args.indexOf(key) + 1];
const id = value('--run'), inbox = value('--inbox');
if (!args.includes('--run') || !args.includes('--inbox') || !/^[0-9a-f-]{36}$/.test(id) || !path.isAbsolute(inbox)) throw new Error('Provide --run UUID --inbox absolute-path.');
let input = '';
for await (const chunk of process.stdin) {input += chunk; if (input.length > 65536) throw new Error('Completion report is too large.');}
const report = JSON.parse(input);
if (!['complete', 'blocked'].includes(report.outcome) || typeof report.summary !== 'string') throw new Error('Report needs outcome and summary.');
await mkdir(inbox, {recursive: true});
const destination = path.join(inbox, 'completion.json');
if (await access(destination).then(() => true, () => false)) {console.log('Completion already submitted.'); process.exit(0);}
const temp = path.join(inbox, `completion-${process.pid}.tmp`);
await writeFile(temp, JSON.stringify({...report, runId: id})); try {await link(temp, destination);} catch (error) {if (error.code !== 'EEXIST') throw error;} finally {await unlink(temp);}
console.log('Completion submitted. Factory will generate the walkthrough in the background.');
