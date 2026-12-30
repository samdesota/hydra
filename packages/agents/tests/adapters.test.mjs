import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, symlink, rm, readFile, realpath} from 'node:fs/promises';
import {anthropicAdapter} from '../adapters/anthropic.mjs';
import {openAdapter, fileTool} from '../adapters/open.mjs';
const context = () => ({session: {model: '', resumeId: '', folders: []}, prompt: 'Hello', cwd: '/tmp', signal: new AbortController().signal});
const iterable = values => (async function* () {yield* values;})();
test('Claude tool results retain original input and failures are not final responses', async () => {
  const messages = [
    {type: 'assistant', session_id: 's', message: {id: 'm', content: [{type: 'tool_use', id: 't', name: 'Read', input: {file_path: '/example'}}]}},
    {type: 'user', message: {content: [{type: 'tool_result', tool_use_id: 't', content: 'Contents'}]}},
    {type: 'result', subtype: 'success', result: 'Done'},
  ];
  let options;
  const adapter = anthropicAdapter(value => {options = value.options; return iterable(messages);});
  const result = await Array.fromAsync(adapter.run(context()));
  assert.deepEqual(options.tools, {type: 'preset', preset: 'claude_code'});
  assert.deepEqual(options.systemPrompt, {type: 'preset', preset: 'claude_code'});
  assert.deepEqual(options.disallowedTools, ['Edit', 'Write', 'NotebookEdit']);
  assert.deepEqual(result.find(e => e.payload?.result).payload, {input: {file_path: '/example'}, result: 'Contents'});
  messages[2] = {type: 'result', subtype: 'error_max_turns', errors: ['Limit']};
  await assert.rejects(Array.fromAsync(adapter.run(context())), /Limit/);
});
test('Claude permission prompts round-trip through Hydra approvals and questions', async () => {
  let decisions;
  const adapter = anthropicAdapter(({options}) => (async function* () {
    const signal = new AbortController().signal;
    const bash = options.canUseTool('Bash', {command: 'npm test'}, {signal, toolUseID: 'b'});
    const ask = options.canUseTool('AskUserQuestion', {questions: [{question: 'Which?', header: 'Pick', multiSelect: false, options: [{label: 'A', description: 'a'}, {label: 'B', description: 'b'}]}]}, {signal, toolUseID: 'q'});
    decisions = await Promise.all([bash, ask, options.canUseTool('mcp__hydra_whiteboard__x', {}, {signal, toolUseID: 'w'})]);
    yield {type: 'result', subtype: 'success', result: 'Done'};
  })());
  const events = [];
  for await (const event of adapter.run({...context(), system: 'HYDRA', session: {model: '', resumeId: '', folders: ['/tmp']}})) {
    events.push(event);
    if (event.type === 'approval') await event.respond(event.id === 'approval-b' ? {decision: 'Deny'} : {0: 'B'});
  }
  const approvals = events.filter(event => event.type === 'approval');
  assert.deepEqual(approvals.map(a => a.id), ['approval-b', 'approval-q']);
  assert.equal(approvals[0].payload.display.label, 'npm test');
  assert.deepEqual(approvals[1].payload.questions[0].options.map(o => o.label), ['A', 'B']);
  assert.equal(decisions[0].behavior, 'deny');
  assert.deepEqual(decisions[1].updatedInput.answers, {'Which?': 'B'});
  assert.equal(decisions[2].behavior, 'deny');
  assert.equal(events.at(-1).type, 'final');
});
test('Claude lets Hydra tools wait for the user', async () => {
  let server;
  const adapter = anthropicAdapter(({options}) => {server = options.mcpServers.hydra_integrations; return iterable([{type: 'result', subtype: 'success', result: 'Done'}]);});
  await Array.fromAsync(adapter.run({...context(), integrations: {tools: [], mcp: {command: 'bridge', args: []}}}));
  assert.equal(server.command, 'bridge'); assert.ok(server.timeout >= 60 * 60 * 1000);
});
test('Claude loads project settings and the Hydra appended prompt only for project folders', async () => {
  const seen = [];
  const adapter = anthropicAdapter(({options}) => {seen.push(options); return iterable([{type: 'result', subtype: 'success', result: 'Done'}]);});
  await Array.fromAsync(adapter.run({...context(), system: 'HYDRA', session: {model: '', resumeId: '', folders: ['/repo']}}));
  await Array.fromAsync(adapter.run({...context(), session: {model: '', resumeId: '', folders: [], managedWorkspace: true}}));
  assert.deepEqual(seen[0].settingSources, ['project', 'local']);
  assert.deepEqual(seen[0].systemPrompt, {type: 'preset', preset: 'claude_code', append: 'HYDRA'});
  assert.equal(seen[0].disallowedTools, undefined);
  assert.deepEqual(seen[1].settingSources, []);
  assert.equal(seen[0].permissionMode, 'acceptEdits');
});
test('Claude receives the session effort only when one is chosen', async () => {
  const seen = [];
  const adapter = anthropicAdapter(({options}) => {seen.push(options); return iterable([{type: 'result', subtype: 'success', result: 'Done'}]);});
  await Array.fromAsync(adapter.run({...context(), session: {model: 'opus', resumeId: '', folders: [], effort: 'xhigh'}}));
  await Array.fromAsync(adapter.run(context()));
  assert.equal(seen[0].effort, 'xhigh');
  assert.equal('effort' in seen[1], false);
});
test('Claude text is a provisional answer until a tool call follows it', async () => {
  const stream = (index, block, text) => [
    {type: 'stream_event', event: {type: 'content_block_start', index, content_block: block}},
    ...(text ? [{type: 'stream_event', event: {type: 'content_block_delta', index, delta: {type: 'text_delta', text}}}] : []),
    {type: 'stream_event', event: {type: 'content_block_stop', index}}];
  const adapter = anthropicAdapter(() => iterable([
    {type: 'stream_event', event: {type: 'message_start', message: {id: 'm1'}}},
    ...stream(0, {type: 'text'}, 'Let me look.'), ...stream(1, {type: 'tool_use', id: 't', name: 'Read'}),
    {type: 'stream_event', event: {type: 'message_start', message: {id: 'm2'}}},
    ...stream(0, {type: 'text'}, 'All good.'),
    {type: 'result', subtype: 'success', result: 'All good.'}]));
  const events = (await Array.fromAsync(adapter.run(context()))).filter(e => e.type === 'item');
  const first = events.filter(e => e.id === 'm1-0').map(e => e.kind);
  assert.equal(first[0], 'answer'); assert.equal(first.at(-1), 'commentary');
  assert.ok(events.filter(e => e.id === 'm2-0').every(e => e.kind === 'answer'));
});
test('Claude automatic review uses auto mode and reports classifier denials', async () => {
  let options;
  const adapter = anthropicAdapter(value => {options = value.options; return iterable([
    {type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 't', decision_reason_type: 'classifier', decision_reason: 'Deletes files'},
    {type: 'result', subtype: 'success', result: 'Done'}]);});
  const events = await Array.fromAsync(adapter.run({...context(), session: {model: '', resumeId: '', folders: ['/repo'], approvalsReviewer: 'auto_review'}}));
  assert.equal(options.permissionMode, 'auto');
  assert.equal(events[0].text, 'Automatic review denied Bash: Deletes files');
});
test('Claude reviews marked Hydra tools in auto mode only, and asks the user when it cannot decide', async () => {
  const tools = [{name: 'apps_list'}, {name: 'apps_apply', _meta: {'hydra/review': 'Runs code.'}}], apply = 'mcp__hydra_integrations__apps_apply';
  for (const [approvalsReviewer, asks] of [['auto_review', true], ['user', false]]) {
    let options, decision; const events = [];
    const adapter = anthropicAdapter(value => (async function* () {
      options = value.options;
      decision = await options.canUseTool(apply, {}, {signal: new AbortController().signal, toolUseID: 'a'});
      yield {type: 'result', subtype: 'success', result: 'Done'};
    })());
    for await (const event of adapter.run({...context(), integrations: {tools, mcp: {command: 'bridge', args: []}}, session: {model: '', resumeId: '', folders: [], approvalsReviewer}})) {
      events.push(event); if (event.type === 'approval') await event.respond({decision: 'Deny'});
    }
    assert.ok(options.allowedTools.includes('mcp__hydra_integrations__apps_list'));
    assert.equal(options.allowedTools.includes(apply), !asks);
    const approval = events.find(event => event.type === 'approval');
    assert.equal(Boolean(approval), asks); if (asks) assert.match(approval.payload.display.title, /apps_apply\? Runs code\./);
    assert.equal(decision.behavior, asks ? 'deny' : 'allow');
  }
});
const idle = {type: 'system', subtype: 'session_state_changed', state: 'idle'};
const says = (id, text, parent) => ({type: 'assistant', parent_tool_use_id: parent || null, message: {id, content: [{type: 'text', text}]}});
test('Claude keeps the turn and its input open until background subagents report back', async () => {
  let inputClosed = false, closedEarly, options;
  const adapter = anthropicAdapter(value => (async function* () {
    options = value.options;
    const input = value.prompt[Symbol.asyncIterator]();
    assert.equal((await input.next()).value.message.content[0].text, 'Hello');
    const end = input.next().then(() => {inputClosed = true;});
    yield says('m1', 'Waiting for the agents.');
    yield {type: 'result', subtype: 'success', result: 'Waiting for the agents.'};
    yield {type: 'assistant', parent_tool_use_id: 'agent', message: {id: 's1', content: [{type: 'tool_use', id: 'sub', name: 'Read', input: {file_path: '/x'}}]}};
    yield says('s2', 'Kiwi', 'agent');
    yield {type: 'system', subtype: 'task_notification', task_id: 'a', status: 'completed'};
    await new Promise(resolve => setTimeout(resolve, 5)); closedEarly = inputClosed;
    yield says('m2', 'The agent chose kiwi.');
    yield {type: 'result', subtype: 'success', result: 'The agent chose kiwi.'};
    yield idle;
    await end;
  })());
  const events = await Array.fromAsync(adapter.run(context()));
  assert.equal(options.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '1');
  assert.equal(closedEarly, false);
  assert.deepEqual(events.filter(e => e.type === 'final'), [{type: 'final', text: 'The agent chose kiwi.', itemId: 'm2-0'}]);
  assert.equal(events.at(-1).type, 'final');
  // The interim reply stays the visible answer until the follow-up replaces it.
  const at = events.findIndex(e => e.id === 's2-0');
  assert.deepEqual(events.slice(0, at).filter(e => e.id === 'm1-0').map(e => e.kind), ['answer']);
  assert.equal(events.findLast(e => e.id === 'm1-0').kind, 'commentary');
  assert.equal(events[at].kind, 'commentary');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(inputClosed, true);
});
const tasks = (...ids) => ({type: 'system', subtype: 'background_tasks_changed', tasks: ids.map(task_id => ({task_id, task_type: 'local_agent'}))});
const done = (result, uuid) => ({type: 'result', subtype: 'success', result, ...(uuid ? {user_message_uuid: uuid} : {})});
test('Claude takes a follow-up in the same session while subagents run', async () => {
  const sent = [];
  const adapter = anthropicAdapter(({prompt}) => (async function* () {
    const input = prompt[Symbol.asyncIterator](); await input.next();
    yield tasks('a'); yield says('m1', 'Launched.'); yield done('Launched.');
    const {value} = await input.next(); sent.push(value);
    // A state that was already on its way must not end the run before the reply.
    yield idle;
    yield {...says('m2', '42'), user_message_uuid: value.uuid}; yield done('42', value.uuid);
    yield tasks(); yield says('m3', 'The agent chose kiwi.'); yield done('The agent chose kiwi.'); yield idle;
  })());
  const events = [];
  for await (const event of adapter.run(context())) {
    events.push(event);
    if (event.type === 'waiting' && !sent.length) {
      assert.deepEqual([event.text, event.itemId], ['Launched.', 'm1-0']);
      assert.equal(event.followUp({id: 'follow-up', message: Promise.resolve({prompt: '6*7?', overview: 'Board'})}), true);
    }
  }
  assert.equal(sent[0].uuid, 'follow-up');
  assert.equal(sent[0].message.content[0].text, 'Board\n\nUser message:\n6*7?');
  assert.deepEqual(events.filter(e => ['waiting', 'busy', 'final'].includes(e.type)).map(e => e.text ?? e.type), ['Launched.', '42', 'busy', 'The agent chose kiwi.']);
  // The answer to the earlier message is not relabelled as commentary.
  assert.ok(events.filter(e => e.id === 'm1-0').every(e => e.kind === 'answer'));
  assert.equal(events.find(e => e.type === 'waiting').followUp({id: 'late', message: Promise.resolve({prompt: 'x'})}), false);
});
test('A Claude slash command sent as a follow-up counts as answered once it completes', async () => {
  const adapter = anthropicAdapter(({prompt}) => (async function* () {
    const input = prompt[Symbol.asyncIterator](); await input.next();
    yield tasks('a'); yield done('Launched.');
    const {value} = await input.next();
    yield {type: 'command_lifecycle', command_uuid: value.uuid, state: 'started'};
    yield done('Context: 10%'); yield {type: 'command_lifecycle', command_uuid: value.uuid, state: 'completed'}; yield idle;
  })());
  let sent = 0; const events = [];
  for await (const event of adapter.run(context())) {events.push(event); if (event.type === 'waiting' && !sent++) event.followUp({id: 'c', message: Promise.resolve({prompt: '/context'})});}
  assert.equal(events.at(-1).text, 'Context: 10%'); assert.equal(events.filter(e => e.type === 'waiting').length, 2);
});
test('Claude may read the attachments of a follow-up, and nothing beside them', async () => {
  let options, decisions;
  const adapter = anthropicAdapter(value => (async function* () {
    options = value.options; const input = value.prompt[Symbol.asyncIterator](); await input.next();
    yield tasks('a'); yield done('Launched.'); const {value: next} = await input.next();
    const ask = file_path => options.canUseTool('Read', {file_path}, {signal: new AbortController().signal, toolUseID: file_path});
    decisions = await Promise.all([ask('/data/one/a.txt'), ask('/data/one/../two/b.txt')]);
    yield done('Read.', next.uuid); yield idle;
  })());
  let sent = 0;
  for await (const event of adapter.run(context())) {
    if (event.type === 'waiting' && !sent++) event.followUp({id: 'f', message: Promise.resolve({prompt: 'Read it', attachments: [{path: '/data/one/a.txt', mimeType: 'text/plain'}]})});
    if (event.type === 'approval') await event.respond({decision: 'Deny'});
  }
  assert.deepEqual(decisions.map(d => d.behavior), ['allow', 'deny']);
});
test('Stopping while Claude waits for subagents aborts the session without a final response', async () => {
  const stop = new AbortController(); let providerSignal;
  const adapter = anthropicAdapter(({options}) => (async function* () {
    providerSignal = options.abortController.signal;
    yield {type: 'result', subtype: 'success', result: 'Waiting.'};
    setTimeout(() => stop.abort(), 5);
    await new Promise((_, reject) => providerSignal.addEventListener('abort', () => reject(new Error('Aborted'))));
  })());
  const events = [];
  await assert.rejects((async () => {for await (const event of adapter.run({...context(), signal: stop.signal})) events.push(event);})(), /Aborted/);
  assert.equal(providerSignal.aborted, true);
  assert.equal(events.some(e => e.type === 'final'), false);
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

test('Claude asks for tools that require approval, showing the tab', async () => {
  const integrations = {mcp: {command: '/node', args: []}, tools: [{name: 'browser_control_tab'}, {name: 'browser_request_tab', requiresApproval: true}]}, name = 'mcp__hydra_integrations__browser_request_tab';
  const input = {tabId: 'x', title: 'Inbox', url: 'https://mail.example/', takeover: true}; let options, decision;
  const adapter = anthropicAdapter(value => (async function* () {
    options = value.options; decision = await options.canUseTool(name, input, {signal: new AbortController().signal, toolUseID: 't'});
    yield {type: 'result', subtype: 'success', result: 'Done'};
  })());
  let payload;
  for await (const event of adapter.run({...context(), integrations})) if (event.type === 'approval') {payload = event.payload; await event.respond({decision: 'Approve'});}
  assert.deepEqual(options.allowedTools, ['mcp__hydra_integrations__browser_control_tab']);
  assert.match(payload.preview, /Inbox\nhttps:\/\/mail.example\/\nTakes control away/);
  assert.deepEqual(decision, {behavior: 'allow', updatedInput: input});
});
