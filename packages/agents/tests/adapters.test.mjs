import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, symlink, rm, readFile, realpath} from 'node:fs/promises';
import {codexAdapter} from '../adapters/codex.mjs';
import {anthropicAdapter} from '../adapters/anthropic.mjs';
import {openAdapter, fileTool} from '../adapters/open.mjs';
const context = () => ({session: {model: '', resumeId: '', folders: []}, prompt: 'Hello', cwd: '/tmp', signal: new AbortController().signal});
const iterable = values => (async function* () {yield* values;})();
test('Codex normalizes exposed thinking and tools, then promotes only the terminal answer', async () => {
  const events = [
    {type: 'thread.started', thread_id: 'thread'},
    {type: 'item.completed', item: {id: '1', type: 'agent_message', text: 'Checking'}},
    {type: 'item.completed', item: {id: '2', type: 'reasoning', text: 'Reasoning summary'}},
    {type: 'item.completed', item: {id: '3', type: 'command_execution', command: 'ls', aggregated_output: 'file.txt', status: 'completed'}},
    {type: 'item.completed', item: {id: '4', type: 'agent_message', text: 'Finished'}},
    {type: 'turn.completed'},
  ];
  let options;
  const adapter = codexAdapter(() => ({startThread(value) {options = value; return {runStreamed: () => ({events: iterable(events)})};}}));
  const output = await Array.fromAsync(adapter.run(context()));
  assert.equal(options.sandboxMode, 'read-only'); assert.equal(output[2].kind, 'thinking');
  assert.equal(output[3].payload.aggregated_output, 'file.txt');
  assert.deepEqual(output.at(-1), {type: 'final', text: 'Finished', itemId: '4'});
  events.splice(4, 1);
  assert.equal((await Array.fromAsync(adapter.run(context()))).at(-1).text, '');
});
test('Claude tool results retain original input and failures are not final responses', async () => {
  const messages = [
    {type: 'assistant', session_id: 's', message: {id: 'm', content: [{type: 'tool_use', id: 't', name: 'Read', input: {file_path: '/example'}}]}},
    {type: 'user', message: {content: [{type: 'tool_result', tool_use_id: 't', content: 'Contents'}]}},
    {type: 'result', subtype: 'success', result: 'Done'},
  ];
  let options;
  const adapter = anthropicAdapter(value => {options = value.options; return iterable(messages);});
  const result = await Array.fromAsync(adapter.run(context()));
  assert.deepEqual(options.tools, []);
  assert.deepEqual(result.find(e => e.payload?.result).payload, {input: {file_path: '/example'}, result: 'Contents'});
  messages[2] = {type: 'result', subtype: 'error_max_turns', errors: ['Limit']};
  await assert.rejects(Array.fromAsync(adapter.run(context())), /Limit/);
});
test('open-model file tools reject no-folder, traversal and symlinks outside the workspace', async t => {
  const root = await realpath(await mkdtemp('/tmp/hydra-agent-files-')); t.after(() => rm(root, {recursive: true, force: true}));
  await mkdir(root + '/workspace'); await mkdir(root + '/outside'); await symlink(root + '/outside', root + '/workspace/link');
  await assert.rejects(fileTool('read_file', {path: root}, []), /selected folder/);
  await assert.rejects(fileTool('write_file', {path: root + '/workspace/../outside/file', content: 'x'}, [root + '/workspace']), /outside/);
  await assert.rejects(fileTool('write_file', {path: root + '/workspace/link/file', content: 'x'}, [root + '/workspace']), /outside/);
  await fileTool('write_file', {path: root + '/workspace/file', content: 'hello'}, [root + '/workspace']);
  assert.equal(await readFile(root + '/workspace/file', 'utf8'), 'hello');
});
test('custom loop streams, checkpoints history and supplies it to the next turn', async () => {
  let history = [], requests = [];
  const checkpoint = async value => value === undefined ? structuredClone(history) : (history = structuredClone(value));
  const request = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return new Response(JSON.stringify({message: {role: 'assistant', content: 'Hello'}, done: true}) + '\n');
  };
  const adapter = openAdapter('http://model.example', request);
  const run = {...context(), checkpoint};
  assert.equal((await Array.fromAsync(adapter.run(run))).at(-1).text, 'Hello');
  await Array.fromAsync(adapter.run({...run, prompt: 'Again'}));
  assert.equal(requests[1].messages.filter(m => m.role === 'user').length, 2);
  assert.deepEqual(requests[0].tools, []);
});

test('custom loop executes a model tool request before the final answer', async t => {
  const root = await realpath(await mkdtemp('/tmp/hydra-agent-loop-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  let calls = 0, checkpoint = [];
  const adapter = openAdapter('http://model.example', async (_url, options) => {
    const request = JSON.parse(options.body);
    if (++calls === 1) return new Response(JSON.stringify({message: {role: 'assistant', content: '', tool_calls: [{function: {name: 'write_file', arguments: {path: root + '/hello.txt', content: 'Hello'}}}]}, done: true}) + '\n');
    assert.equal(request.messages.at(-1).role, 'tool');
    return new Response(JSON.stringify({message: {role: 'assistant', content: 'Saved.'}, done: true}) + '\n');
  });
  const ctx = context(); ctx.session.folders = [root];
  const output = await Array.fromAsync(adapter.run({...ctx, checkpoint: async value => value === undefined ? checkpoint : (checkpoint = value)}));
  assert.equal(output.filter(item => item.kind === 'tool').length, 2);
  assert.equal(output.at(-1).text, 'Saved.');
  assert.equal(await readFile(root + '/hello.txt', 'utf8'), 'Hello');
});
