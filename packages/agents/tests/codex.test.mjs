import test from 'node:test';
import assert from 'node:assert/strict';
import {codexAdapter} from '../adapters/codex.mjs';
import {codexApproval} from '../adapters/codex-approval.mjs';
const context = () => ({session: {model: '', resumeId: '', folders: []}, prompt: 'Hello', cwd: '/tmp', signal: new AbortController().signal});
const notification = (method, params) => ({method, params: {threadId: 'thread', turnId: 'turn', ...params}});
function fixture(messages, userAgent = 'codex_cli_rs/0.160.1') {
  const requests = [], responses = []; let closed = false;
  const adapter = codexAdapter(options => ({
    request: async (method, params) => {requests.push({method, params, options}); return {userAgent, thread: {id: 'thread'}, turn: {id: 'turn'}};},
    notify() {}, respond: (id, result) => responses.push({id, result}), close() {closed = true;},
    async *messages() {yield* messages;},
  }));
  return {adapter, requests, responses, closed: () => closed};
}
test('Codex sends the chosen effort with every turn', async () => {
  const f = fixture([notification('turn/completed', {turn: {id: 'turn', status: 'completed'}})]), ctx = context(); ctx.session.effort = 'high';
  await Array.fromAsync(f.adapter.run(ctx));
  assert.equal(f.requests.find(r => r.method === 'turn/start').params.effort, 'high');
});
test('Codex app-server starts/resumes with interactive approvals and preserves item/final semantics', async () => {
  const messages = [notification('item/completed', {item: {id: 'thought', type: 'reasoning', summary: ['Thinking']}}),
    notification('item/completed', {item: {id: 'answer', type: 'agentMessage', text: 'Done'}}),
    notification('turn/completed', {turn: {id: 'turn', status: 'completed'}})];
  const f = fixture(messages), ctx = context(); ctx.session.resumeId = 'thread'; ctx.session.folders = ['/tmp', '/other'];
  const events = await Array.fromAsync(f.adapter.run(ctx));
  assert.equal(f.requests.find(r => r.method === 'turn/start').params.summary, 'auto');
  assert.equal('effort' in f.requests.find(r => r.method === 'turn/start').params, false);
  assert.equal(f.requests.find(r => r.method.startsWith('thread/')).method, 'thread/resume');
  assert.equal(f.requests.find(r => r.method.startsWith('thread/')).params.approvalPolicy, 'on-request');
  assert.equal(f.requests.find(r => r.method.startsWith('thread/')).params.approvalsReviewer, 'user');
  assert.equal(f.requests.find(r => r.method.startsWith('thread/')).params.sandbox, 'workspace-write');
  assert.deepEqual(f.requests[0].options.config['sandbox_workspace_write.writable_roots'], ['/other']);
  assert.equal(events[1].text, 'Thinking');
  assert.deepEqual(events.at(-1), {type: 'final', text: 'Done', itemId: 'answer'});
  assert.ok(f.closed());
  messages.splice(2, 0, notification('item/completed', {item: {id: 'tool', type: 'mcpToolCall', server: 'board', tool: 'update'}}));
  assert.equal((await Array.fromAsync(f.adapter.run(context()))).at(-1).text, '');
});
test('MCP decision requests retain exact choices and server request IDs, including ID zero', async () => {
  const f = fixture([{id: 0, ...notification('item/tool/requestUserInput', {itemId: 'tool', questions: [
    {id: 'approve_tool', question: 'Update ten cards?', options: [{label: 'Accept', description: 'Run tool'}, {label: 'Decline', description: 'Skip'}]},
  ]})}, notification('serverRequest/resolved', {requestId: 0}), notification('turn/completed', {turn: {id: 'turn', status: 'completed'}})]);
  const output = [];
  for await (const event of f.adapter.run(context())) {output.push(event); if (event.type === 'approval') event.respond({approve_tool: 'Decline'});}
  assert.deepEqual(f.responses, [{id: 0, result: {answers: {approve_tool: {answers: ['Decline']}}}}]);
  assert.equal(output[2].type, 'approval-resolved');
});
test('command/file approvals include proposed action and permission grants are turn scoped', () => {
  for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']) {
    const approval = codexApproval({method, params: {reason: 'Requested edit'}}, {changes: ['diff']});
    assert.match(approval.details, /diff/);
    assert.deepEqual(approval.response({decision: 'Approve'}), {decision: 'accept'});
    assert.deepEqual(approval.response({decision: 'Deny'}), {decision: 'decline'});
  }
  const approval = codexApproval({method: 'item/permissions/requestApproval', params: {permissions: {network: {enabled: true}}}});
  assert.deepEqual(approval.response({decision: 'Approve'}), {permissions: {network: {enabled: true}}, scope: 'turn'});
  assert.deepEqual(approval.response({decision: 'Deny'}), {permissions: {}, scope: 'turn'});
});
test('unsupported requests and failed turns close transport with actionable failure, never a final', async () => {
  for (const message of [{id: 5, ...notification('mcpServer/elicitation/request', {mode: 'url'})},
    notification('turn/completed', {turn: {id: 'turn', status: 'failed', error: {message: 'Provider failed'}}})]) {
    const f = fixture([message]);
    await assert.rejects(Array.fromAsync(f.adapter.run(context())), /Codex CLI|Provider failed/);
    assert.ok(f.closed());
  }
});
test('real-runtime MCP confirmation form accepts once, declines without content, and does not grant persistent consent', () => {
  const params = {mode: 'form', serverName: 'hydra_whiteboard', message: 'Allow update_whiteboard_card?',
    _meta: {codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'], tool_params: {patch: {content: 'Card'}}}, requestedSchema: {type: 'object', properties: {}}};
  const approval = codexApproval({method: 'mcpServer/elicitation/request', params});
  assert.match(approval.details, /tool_params/);
  assert.deepEqual(approval.response({decision: 'Approve'}), {action: 'accept', content: {}, _meta: null});
  assert.deepEqual(approval.response({decision: 'Deny'}), {action: 'decline', content: null, _meta: null});
  assert.equal(codexApproval({method: 'mcpServer/elicitation/request', params: {...params, requestedSchema: {type: 'object', properties: {secret: {type: 'string'}}}}}), null);
});
test('whiteboard previews use the scoped current card and preserve exact approval arguments', async () => {
  const {approvalPreview} = await import('../server/approval-preview.mjs');
  const approval = codexApproval({method: 'mcpServer/elicitation/request', params: {serverName: 'hydra_whiteboard', mode: 'form',
    message: 'Allow tool "update_whiteboard_card"?', requestedSchema: {type: 'object', properties: {}},
    _meta: {codex_approval_kind: 'mcp_tool_call', tool_params: {id: 'card', patch: {content: 'Make the next step clear'}}}}});
  const payload = await approvalPreview(approval, {call: async (tool, args) => {
    assert.equal(tool, 'read_whiteboard_card'); assert.deepEqual(args, {id: 'card'});
    return {content: [{text: JSON.stringify({kind: 'markdown', content: '1. Make the next step clear', nextOffset: null})}]};
  }});
  assert.equal(payload.display.before, '1. Make the next step clear');
  assert.equal(payload.display.after, 'Make the next step clear');
  assert.equal(payload.display.approveLabel, 'Approve edit');
  assert.equal(payload.details, approval.details);
  assert.equal(await approvalPreview(approval, {call: async () => {throw Error('detached');}}), approval);
  assert.equal((await approvalPreview(approval, undefined)).display.before, undefined);
});

test('command summaries remain identifiable without loading their full payload', async () => {
  const item = {id: 'command', type: 'commandExecution', command: 'ls src', status: 'inProgress'};
  const f = fixture([notification('item/started', {item})]);
  const events = await Array.fromAsync(f.adapter.run(context()));
  assert.equal(events[1].text, 'Command · ls src');
  assert.deepEqual(events[1].payload, item);
});

test('reasoning summaries accumulate by item and section with authoritative completion', async () => {
  const f = fixture([
    notification('item/started', {item:{id:'r',type:'reasoning',summary:[]}}),
    notification('item/reasoning/summaryTextDelta', {itemId:'r',summaryIndex:0,delta:'Checking '}),
    notification('item/reasoning/summaryTextDelta', {itemId:'r',summaryIndex:0,delta:'the code.'}),
    notification('item/reasoning/summaryPartAdded', {itemId:'r',summaryIndex:1}),
    notification('item/reasoning/summaryTextDelta', {itemId:'r',summaryIndex:1,delta:'Found the cause.'}),
    notification('item/reasoning/summaryTextDelta', {threadId:'other',itemId:'r',summaryIndex:0,delta:'Ignored'}),
    notification('item/completed', {item:{id:'r',type:'reasoning',summary:['Final summary.']}}),
    notification('item/reasoning/summaryTextDelta', {itemId:'next',summaryIndex:0,delta:'Checking the fix.'}),
  ]);
  const output = (await Array.fromAsync(f.adapter.run(context()))).filter(e=>e.kind==='thinking');
  assert.deepEqual(output.map(e=>e.text), ['', 'Checking ', 'Checking the code.', 'Checking the code.', 'Checking the code.\n\nFound the cause.', 'Final summary.', 'Checking the fix.']);
  assert.equal(output.at(-1).id, 'next');
});

test('agent message deltas stream and final-answer completion replaces the accumulated text', async () => {
  const f = fixture([
    notification('item/started', {item:{id:'a',type:'agentMessage',phase:'final_answer',text:''}}),
    notification('item/agentMessage/delta', {itemId:'a',delta:'Hello '}),
    notification('item/agentMessage/delta', {itemId:'a',delta:'world'}),
    notification('item/agentMessage/delta', {turnId:'other',itemId:'a',delta:'ignored'}),
    notification('item/completed', {item:{id:'a',type:'agentMessage',phase:'final_answer',text:'Hello world!'}}),
    notification('turn/completed', {turn:{id:'turn',status:'completed'}}),
  ]);
  const output = await Array.fromAsync(f.adapter.run(context()));
  assert.deepEqual(output.filter(e=>e.kind==='answer').map(e=>e.text), ['', 'Hello ', 'Hello world', 'Hello world!']);
  assert.deepEqual(output.at(-1), {type:'final',text:'Hello world!',itemId:'a'});
  // Messages without a phase are provisional answers until a tool call follows.
  const legacy = fixture([notification('item/agentMessage/delta', {itemId:'c',delta:'Checking…'}),
    notification('item/started', {item:{id:'t',type:'commandExecution',command:'ls',status:'inProgress'}}),
    notification('item/agentMessage/delta', {itemId:'d',delta:'Done.'})]);
  const events = (await Array.fromAsync(legacy.adapter.run(context()))).filter(e => e.type === 'item');
  assert.deepEqual(events.filter(e => e.id === 'c').map(e => e.kind), ['answer', 'commentary']);
  assert.deepEqual(events.filter(e => e.id === 'd').map(e => e.kind), ['answer']);
});

// Use the runtime's per-tool policy; never relax the session-wide policy.
test('only whiteboard file imports bypass MCP confirmation on start and resume', async () => {
  for (const resumeId of ['', 'existing-thread']) {
    const f = fixture([]), ctx = context();
    ctx.session.resumeId = resumeId;
    ctx.whiteboard = {mcp: {command: '/node', args: ['/bridge']}, tools: [{name: 'import_whiteboard_file'}, {name: 'delete_whiteboard_card'}], overview: 'Board'};
    await Array.fromAsync(f.adapter.run(ctx));
    const config = f.requests[0].options.config;
    assert.equal(config['mcp_servers.hydra_whiteboard.tools.import_whiteboard_file.approval_mode'], 'approve');
    assert.equal(config['mcp_servers.hydra_whiteboard.tools.delete_whiteboard_card.approval_mode'], undefined);
    assert.equal(f.requests.find(r => r.method.startsWith('thread/')).params.approvalPolicy, 'on-request');
  }
  const f = fixture([]); await Array.fromAsync(f.adapter.run(context()));
  assert.ok(!Object.keys(f.requests[0].options.config).some(key => key.startsWith('mcp_servers.')));
});

for (const status of ['approved', 'denied', 'timedOut', 'aborted']) test(`native automatic review records ${status} without responding to the request`, async () => {
  const action = {type: 'command', command: 'curl https://stores.jcrew.com -o /tmp/store.html', cwd: '/tmp', source: 'agent'};
  const params = {reviewId: 'review-1', targetItemId: 'command', action, startedAtMs: 1};
  const f = fixture([
    notification('item/autoApprovalReview/started', {...params, review: {status: 'inProgress'}}),
    notification('item/autoApprovalReview/completed', {...params, completedAtMs: 2, decisionSource: 'agent', review: {status, rationale: 'Policy rationale', riskLevel: 'low', userAuthorization: 'high'}}),
    notification('turn/completed', {turn: {id: 'turn', status: 'completed'}}),
  ]);
  const ctx = context(); ctx.session.approvalsReviewer = 'auto_review'; ctx.session.resumeId = 'thread';
  const events = await Array.fromAsync(f.adapter.run(ctx));
  const start = f.requests.find(r => r.method === 'thread/resume').params;
  assert.equal(start.approvalsReviewer, 'auto_review'); assert.equal(start.approvalPolicy, 'on-request'); assert.equal(start.sandbox, 'read-only');
  const reviews = events.filter(e => e.kind === 'auto-review');
  assert.deepEqual(reviews.map(e => e.status), ['inProgress', status]); assert.equal(reviews[0].id, reviews[1].id);
  assert.deepEqual(reviews[1].payload.action, action); assert.equal(reviews[1].payload.review.rationale, 'Policy rationale');
  assert.deepEqual(f.responses, []);
});
test('unknown or old runtimes explicitly fall back to manual review', async () => {
  for (const version of ['', 'codex_cli_rs/0.159.0']) {
    const f = fixture([notification('turn/completed', {turn: {id: 'turn', status: 'completed'}})], version);
    const ctx = context(); ctx.session.approvalsReviewer = 'auto_review';
    const events = await Array.fromAsync(f.adapter.run(ctx));
    assert.equal(f.requests.find(r => r.method === 'thread/start').params.approvalsReviewer, 'user');
    assert(events.some(e => e.text.includes('Using manual approvals')));
  }
});
test('automatic review keeps user questions manual and distinguishes multiple reviews of one action', async () => {
  const f = fixture([
    ...['first', 'second'].map(reviewId => notification('item/autoApprovalReview/completed', {reviewId, targetItemId: 'same-command', action: {}, review: {status: 'denied'}})),
    {id: 99, method: 'item/tool/requestUserInput', params: {questions: [{id: 'scope', question: 'Which account?', options: [{label: 'Personal'}]}]}},
    notification('turn/completed', {turn: {id: 'turn', status: 'completed'}}),
  ]);
  const ctx = context(); ctx.session.approvalsReviewer = 'auto_review'; const events = [];
  for await (const event of f.adapter.run(ctx)) {events.push(event); if (event.type === 'approval') await event.respond({scope: 'Personal'});}
  assert.equal(new Set(events.filter(e => e.kind === 'auto-review').map(e => e.id)).size, 2);
  assert.deepEqual(f.responses, [{id: 99, result: {answers: {scope: {answers: ['Personal']}}}}]);
});

// A live app-server stand-in: tests emit its messages as they go.
function liveFixture(steer = () => ({turnId: 'turn-1'})) {
  const requests = [], responses = [], queue = []; let wake, closed = false, count = 0;
  const adapter = codexAdapter(() => ({
    get healthy() {return !closed;},
    request: async (method, params) => {
      requests.push({method, params});
      if (method === 'turn/steer') return steer();
      return {userAgent: 'codex_cli_rs/0.160.1', thread: {id: 'thread'}, ...(method === 'turn/start' ? {turn: {id: `turn-${++count}`}} : {})};
    },
    notify() {}, respond: (id, result) => responses.push({id, result}), close() {closed = true; wake?.();},
    async *messages() {while (!closed) {if (queue.length) yield queue.shift(); else await new Promise(resolve => {wake = resolve;});}},
  }));
  const emit = (method, params, thread = 'thread') => {queue.push({method, ...(params.requestId ? {id: params.requestId} : {}), params: {threadId: thread, ...params}}); wake?.();};
  const item = (id, type, values = {}, turnId = 'turn-1', thread) => emit('item/completed', {turnId, item: {id, type, ...values}}, thread);
  const end = (id, thread) => emit('turn/completed', {turn: {id, status: 'completed'}}, thread);
  const spawn = () => {item('spawn', 'subAgentActivity', {kind: 'started', agentThreadId: 'sub'}); emit('turn/started', {turn: {id: 'sub-turn'}}, 'sub');};
  return {adapter, requests, responses, emit, item, end, spawn, closed: () => closed};
}
const message = prompt => ({id: prompt, message: Promise.resolve({prompt})});
test('Codex steers a follow-up into a turn that waits for its subagents', async () => {
  const f = liveFixture(), events = []; let waits = 0;
  f.spawn(); f.item('note', 'agentMessage', {phase: 'commentary', text: 'Waiting for the agent.'});
  f.emit('item/started', {turnId: 'turn-1', item: {id: 'wait', type: 'collabAgentToolCall', tool: 'wait'}});
  for await (const event of f.adapter.run(context())) {
    events.push(event);
    if (event.type === 'waiting' && !waits++) {
      assert.deepEqual([event.text, event.itemId], ['Waiting for the agent.', 'note']);
      assert.equal(event.followUp(message('6*7?')), true);
      f.item('wait', 'collabAgentToolCall', {tool: 'wait'}); f.item('reply', 'agentMessage', {phase: 'final_answer', text: '42'});
      f.end('sub-turn', 'sub'); f.end('turn-1');
    }
  }
  const steer = f.requests.find(r => r.method === 'turn/steer');
  assert.equal(steer.params.expectedTurnId, 'turn-1'); assert.equal(steer.params.input[0].text, '6*7?');
  assert.equal(f.requests.filter(r => r.method === 'turn/start').length, 1);
  assert.deepEqual(events.at(-1), {type: 'final', text: '42', itemId: 'reply'});
});
test('Codex stays open after its turn while subagents run, and starts a turn for a follow-up', async () => {
  const f = liveFixture(), events = []; let waits = 0;
  f.spawn(); f.item('launched', 'agentMessage', {phase: 'final_answer', text: 'Launched.'}); f.end('turn-1');
  for await (const event of f.adapter.run(context())) {
    events.push(event);
    if (event.type === 'waiting' && ++waits === 1) {
      assert.equal(event.text, 'Launched.'); assert.equal(f.closed(), false);
      event.followUp(message('6*7?')); await new Promise(resolve => setTimeout(resolve, 5));
      f.emit('turn/started', {turn: {id: 'turn-2'}}); f.item('reply', 'agentMessage', {phase: 'final_answer', text: '42'}, 'turn-2'); f.end('turn-2');
    } else if (event.type === 'waiting') {
      assert.equal(event.text, '42');
      f.item('command', 'commandExecution', {command: 'echo kiwi', status: 'completed'}, 'sub-turn', 'sub');
      f.item('report', 'agentMessage', {phase: 'final_answer', text: 'KIWI'}, 'sub-turn', 'sub');
      // Reported under the turn that started it; its completion may come after the run ends.
      f.emit('item/started', {turnId: 'turn-1', item: {id: 'done', type: 'subAgentActivity', kind: 'completed', agentThreadId: 'sub'}});
      f.end('sub-turn', 'sub');
    }
  }
  assert.equal(waits, 2); assert.equal(f.requests.filter(r => r.method === 'turn/start').length, 2);
  assert.equal(events.find(e => e.id === 'command').kind, 'tool');
  assert.equal(events.find(e => e.id === 'report').kind, 'commentary');
  assert.equal(events.find(e => e.id === 'done').status, 'completed');
  assert.deepEqual(events.at(-1), {type: 'final', text: '42', itemId: 'reply'});
});
test('A follow-up Codex cannot steer is sent as the next turn', async () => {
  const f = liveFixture(() => {throw new Error('no active turn to steer');}), events = []; let sent = false;
  f.emit('item/started', {turnId: 'turn-1', item: {id: 'wait', type: 'collabAgentToolCall', tool: 'wait'}});
  for await (const event of f.adapter.run(context())) {
    events.push(event);
    if (event.type === 'waiting' && !sent) {
      sent = true; event.followUp(message('6*7?'));
      f.item('first', 'agentMessage', {phase: 'final_answer', text: 'First.'}); f.end('turn-1');
      f.item('reply', 'agentMessage', {phase: 'final_answer', text: '42'}, 'turn-2'); f.end('turn-2');
    }
  }
  assert.equal(f.requests.filter(r => r.method === 'turn/start').at(-1).params.input[0].text, '6*7?');
  assert.equal(events.findLast(e => e.id === 'first').kind, 'commentary');
  assert.equal(events.at(-1).text, '42');
});
test('Codex subagents can ask for approval after the turn that started them', async () => {
  const f = liveFixture(), events = []; let asked = false;
  f.spawn(); f.end('turn-1');
  for await (const event of f.adapter.run(context())) {
    events.push(event);
    if (event.type === 'waiting' && !asked) {asked = true; f.emit('item/commandExecution/requestApproval', {requestId: 7, turnId: 'sub-turn', itemId: 'c', command: 'npm test'}, 'sub');}
    if (event.type === 'approval') {event.respond({decision: 'Approve'}); f.end('sub-turn', 'sub');}
  }
  assert.deepEqual(f.responses, [{id: 7, result: {decision: 'accept'}}]); assert.equal(events.at(-1).type, 'final');
});
test('Stopping Codex while subagents run closes its process', async () => {
  const f = liveFixture(), stop = new AbortController(), events = [];
  f.spawn(); f.end('turn-1');
  try {for await (const event of f.adapter.run({...context(), signal: stop.signal})) {events.push(event); if (event.type === 'waiting') stop.abort();}} catch {}
  assert.equal(f.closed(), true); assert.equal(events.some(e => e.type === 'final'), false);
});
