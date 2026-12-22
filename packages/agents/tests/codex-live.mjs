// Opt-in integration against the installed Codex runtime and authenticated model.
// All edits are confined to an in-memory fixture; no user's board is accessed.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {codexAdapter} from '../adapters/codex.mjs';
import {codexTransport} from '../adapters/codex-transport.mjs';
import {whiteboardContext} from '../server/whiteboard-context.mjs';
import {openWhiteboardMcp} from '../server/whiteboard-mcp.mjs';

const cwd = await mkdtemp('/tmp/hydra-approval-live-');
const sessionId = randomUUID(), boardId = randomUUID(), cardId = randomUUID();
const cards = Array.from({length: 10}, (_, i) => ({id: randomUUID(), kind: 'markdown', content: `${i + 1}. Card ${i + 1}`, x: i * 100, y: 0, width: 100, height: 100}));
const board = {id: boardId, title: 'Approval regression fixture', cards: [...cards, {id: cardId, kind: 'conversation', sessionId, x: 0, y: 200, width: 500, height: 500}], assets: []};
const whiteboard = await whiteboardContext(async () => board, {boardId, cardId}, sessionId, async (binding, owner, {type, input}) => {
  assert.equal(owner, sessionId); assert.equal(binding.boardId, boardId); assert.equal(type, 'update');
  const card = cards.find(c => c.id === input.id); assert.ok(card);
  Object.assign(card, input.patch); return {card};
});
const bridge = await openWhiteboardMcp(whiteboard); whiteboard.mcp = bridge.config;
let approvals = 0, resumeId = '';
let policy = process.argv.includes('--never') ? 'never' : 'on-request';
const deny = process.argv.includes('--deny');
const adapter = codexAdapter(async options => {
  const transport = await codexTransport(options);
  return {...transport, request(method, params) {
    if (method === 'thread/start' || method === 'thread/resume') params = {...params, approvalPolicy: policy};
    return transport.request(method, params);
  }};
});
try {
  for (const phase of (process.argv.includes('--resume') ? ['never', 'on-request'] : [policy])) {
  policy = phase; approvals = 0;
  const signal = AbortSignal.timeout(180000);
  for await (const event of adapter.run({session: {folders: [], model: '', resumeId}, cwd, signal, whiteboard,
    prompt: 'This is an isolated test board. Remove only the leading number and period from all ten Markdown cards using update_whiteboard_card. Do not use shell tools or other services. If approval is denied, do not retry it or try alternative tools. Report the number of successfully updated cards.'})) {
    if (event.type === 'resume') resumeId = event.id;
    if (event.type === 'approval') {
      console.log('Approval request:', event.payload.questions.map(q => q.question).join('; '));
      assert.match(event.payload.details, /hydra_whiteboard|update_whiteboard_card/);
      const answers = Object.fromEntries(event.payload.questions.map(q => {
        const option = q.options.find(o => (deny ? /^decline$|^deny$/i : /^accept$|^allow once$|^approve$/i).test(o.label));
        assert.ok(option, 'Expected an explicit once-only approval option'); return [q.id, option.label];
      }));
      approvals++; event.respond(answers);
    }
    if (event.type === 'item' && event.kind === 'tool') console.log('Tool:', event.text, event.status, JSON.stringify(event.payload?.error || null));
    if (event.type === 'final') console.log('Final:', event.text);
  }
  const changed = cards.filter(c => !/^\d+\./.test(c.content)).length;
  console.log(JSON.stringify({policy, approvals, changed}));
  if (policy === 'never' || deny) assert.equal(changed, 0);
  else {assert.ok(approvals > 0, 'Real runtime must request approval'); assert.equal(changed, 10);}
  }
} finally {await bridge.close(); await rm(cwd, {recursive: true, force: true});}
