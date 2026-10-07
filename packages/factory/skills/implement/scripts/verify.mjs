import {spawn} from 'node:child_process';
import {mkdir, writeFile, rename} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const args = process.argv.slice(2), split = args.indexOf('--'), inbox = args[args.indexOf('--inbox') + 1];
if (!args.includes('--inbox') || !path.isAbsolute(inbox) || split < 0 || !args[split + 1]) throw new Error('Use --inbox absolute-path -- command arguments.');
const command = args.slice(split + 1), startedAt = new Date().toISOString();
let output = '', truncated = false;
const child = spawn(command[0], command.slice(1), {cwd: process.cwd(), env: process.env, stdio: ['ignore', 'pipe', 'pipe']});
const capture = (data, stream) => {stream.write(data); const text = data.toString(); if (output.length + text.length > 500000) truncated = true; output = (output + text).slice(0, 500000);};
child.stdout.on('data', data => capture(data, process.stdout)); child.stderr.on('data', data => capture(data, process.stderr));
let failure = ''; child.on('error', error => {failure = error.message;});
child.on('close', async (code, signal) => {
  const directory = path.join(inbox, 'checks'); await mkdir(directory, {recursive: true});
  const id = randomUUID(), file = path.join(directory, `${id}.json`);
  await writeFile(file + '.tmp', JSON.stringify({id, command, cwd: process.cwd(), startedAt, endedAt: new Date().toISOString(), exitCode: code ?? -1, signal, output: output + failure, truncated}));
  await rename(file + '.tmp', file); process.exitCode = code ?? 1;
});
