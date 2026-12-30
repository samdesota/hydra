// Opt-in: sends a message while a real subagent runs, through the service and the
// installed runtime. Uses the signed-in account and a temporary folder.
//   node tests/background-live.mjs claude|codex-wait|codex-after [model]
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {adapters} from '../adapters/index.mjs';
import {createService} from '../server/service.mjs';
import {openStore, turns} from '../server/store.mjs';

const [mode, model = ''] = process.argv.slice(2);
assert.ok(['claude', 'codex-wait', 'codex-after'].includes(mode), 'Choose claude, codex-wait or codex-after.');
const directory = await mkdtemp('/tmp/hydra-background-live-'), folder = await realpath(await mkdtemp('/tmp/hydra-background-folder-'));
const store = await openStore(directory), service = await createService(store, adapters);
const started = Date.now(), log = (...values) => console.log(mode, ((Date.now() - started) / 1000).toFixed(1), ...values);
const until = async (what, check) => {
  while (Date.now() - started < 55000) {if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50));}
  throw new Error('Timed out: ' + what);
};
try {
  const sessionId = randomUUID(), first = randomUUID(), next = randomUUID();
  const ending = {claude: 'Run it in the background, reply "Launched." and end your turn. When it reports back, tell me the word.',
    'codex-wait': 'Then wait for it with your wait tool and tell me the word.', 'codex-after': 'Do not wait for it. Reply "Launched." and end your turn.'}[mode];
  await service.create({sessionId, id: first, provider: mode === 'claude' ? 'anthropic' : 'codex', model, effort: mode === 'claude' ? '' : 'low', folders: [folder],
    prompt: 'Start exactly one subagent with this task: "Run the shell command `sleep 15; echo KIWI` in the foreground and report its output." ' + ending});
  await until('the agent to pause', () => service.waiting(sessionId)); log('waiting');
  await service.send(sessionId, {id: next, prompt: 'Meanwhile, what is 6*7? Answer right away with only the number.'}); log('sent');
  const texts = async () => (await store.listWork(next)).map(item => item.text);
  await until('the reply', async () => (await texts()).some(text => text.trim() === '42')); log('replied');
  assert.equal((await store.get(turns, next)).status, 'running', 'The reply arrived while the subagent was still running');
  await until('the end', async () => (await store.get(turns, next)).status !== 'running');
  const rows = await Promise.all([first, next].map(id => store.get(turns, id)));
  for (const row of rows) {log(row.number, row.status, JSON.stringify(row.final), row.error); assert.equal(row.status, 'completed');}
  for (const id of [first, next]) for (const item of await store.listWork(id)) log('  ', id === first ? 1 : 2, item.kind, item.status, JSON.stringify(item.text.slice(0, 90)));
  assert.ok(rows.every(row => row.final), 'Each turn keeps an answer');
  for (const id of [first, next]) assert.ok((await store.listWork(id)).every(item => item.status !== 'running'), 'No work is left running');
  const all = [...await store.listWork(first), ...await store.listWork(next)].map(item => item.text).join('\n');
  assert.match(all + rows[1].final, /KIWI/, 'The subagent finished its work');
  log('PASS');
} finally {await service.close(); await store.close(); await rm(directory, {recursive: true, force: true}); await rm(folder, {recursive: true, force: true});}
process.exit(0);
