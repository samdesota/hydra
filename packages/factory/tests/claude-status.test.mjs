import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, appendFile, rename, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createClaudeRuntime} from '../server/claude-runtime.mjs';

async function until(fn) {
  for (let i = 0; i < 150; i++) {if (fn()) return; await new Promise(resolve => setTimeout(resolve, 20));}
  throw new Error('Claude status did not settle');
}
async function fixture(t, initial) {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-claude-status-'));
  const events = path.join(directory, 'events.jsonl'), threadId = crypto.randomUUID();
  const event = (type, extra = {}) => JSON.stringify({type, threadId, id: crypto.randomUUID(), ...extra}) + '\n';
  if (initial) await writeFile(events, event(initial));
  const activity = [], completions = [], requests = [];
  const runtime = await createClaudeRuntime('claude', directory, value => activity.push(value), value => requests.push(value), value => completions.push(value), {directory, threadId});
  t.after(async () => {await runtime.close(); await rm(directory, {recursive: true, force: true});});
  return {events, event, activity, completions, requests};
}

test('Claude restores persisted idle status without replaying completion or implementation', async t => {
  const f = await fixture(t, 'Stop');
  assert.deepEqual(f.activity, ['idle']);
  assert.deepEqual(f.completions, []); assert.deepEqual(f.requests, []);
});

test('Claude recovers the same activity after a transient event read error without needing a new hook', async t => {
  const f = await fixture(t, 'Stop');
  await rename(f.events, f.events + '.saved'); await mkdir(f.events);
  await until(() => f.activity.at(-1) === 'unknown');
  await rm(f.events, {recursive: true}); await rename(f.events + '.saved', f.events);
  await until(() => f.activity.at(-1) === 'idle');
  assert.deepEqual(f.completions, []);
});

test('Claude consumes malformed records, waits for complete lines, and recovers on later lifecycle events', async t => {
  const f = await fixture(t, 'Stop');
  await appendFile(f.events, '{broken}\n');
  await until(() => f.activity.at(-1) === 'unknown');
  const prompt = f.event('UserPromptSubmit');
  await appendFile(f.events, prompt.slice(0, -1));
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(f.activity.at(-1), 'unknown');
  await appendFile(f.events, '\n');
  await until(() => f.activity.at(-1) === 'working');
  await appendFile(f.events, 'null\n' + f.event('Stop'));
  await until(() => f.activity.at(-1) === 'idle');
  assert.equal(f.completions.length, 1);
});

test('Claude rereads a truncated event log and does not keep a stale idle status', async t => {
  const f = await fixture(t, 'Stop');
  await writeFile(f.events, '');
  await until(() => f.activity.at(-1) === 'unknown');
  await appendFile(f.events, f.event('UserPromptSubmit'));
  await until(() => f.activity.at(-1) === 'working');
});
