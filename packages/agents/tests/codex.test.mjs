import test from 'node:test';
import assert from 'node:assert/strict';
import {codexAdapter} from '../adapters/codex.mjs';
import {codexApproval} from '../adapters/codex-approval.mjs';
const context = () => ({session: {model: '', resumeId: '', folders: []}, prompt: 'Hello', cwd: '/tmp', signal: new AbortController().signal});
const notification = (method, params) => ({method, params: {threadId: 'thread', turnId: 'turn', ...params}});
function fixture(messages) {
  const requests = [], responses = []; let closed = false;
  const adapter = codexAdapter(options => ({
    request: async (method, params) => {requests.push({method, params, options}); return {thread: {id: 'thread'}, turn: {id: 'turn'}};},
    notify() {}, respond: (id, result) => responses.push({id, result}), close() {closed = true;},
    async *messages() {yield* messages;},
  }));
  return {adapter, requests, responses, closed: () => closed};
}
test('Codex app-server starts/resumes with interactive approvals and preserves item/final semantics', async () => {
  const messages = [notification('item/completed', {item: {id: 'thought', type: 'reasoning', summary: ['Thinking']}}),
    notification('item/completed', {item: {id: 'answer', type: 'agentMessage', text: 'Done'}}),
    notification('turn/completed', {turn: {id: 'turn', status: 'completed'}})];
  const f = fixture(messages), ctx = context(); ctx.session.resumeId = 'thread'; ctx.session.folders = ['/tmp', '/other'];
  const events = await Array.fromAsync(f.adapter.run(ctx));
  assert.equal(f.requests[1].method, 'thread/resume');
  assert.equal(f.requests[1].params.approvalPolicy, 'on-request');
  assert.equal(f.requests[1].params.approvalsReviewer, 'user');
  assert.equal(f.requests[1].params.sandbox, 'workspace-write');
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
