// Opt-in: does the authenticated runtime ask (or review) before browser_request_tab
// runs? Uses a fake shell with one invented tab; no real tab is accessed.
// node tests/tab-approval-live.mjs codex|claude ask|auto [--deny] [--model=NAME]
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {createBrowserControl} from '../server/browser-control.mjs';
import {openWhiteboardMcp} from '../server/whiteboard-mcp.mjs';
import {codexAdapter} from '../adapters/codex.mjs';
import {anthropicAdapter} from '../adapters/anthropic.mjs';
import {query} from '@anthropic-ai/claude-agent-sdk';

const [provider, mode] = process.argv.slice(2), deny = process.argv.includes('--deny');
const model = process.argv.find(arg => arg.startsWith('--model='))?.slice(8) || '';
const cwd = await mkdtemp('/tmp/hydra-tab-approval-'), tab = {id: randomUUID(), title: 'Release notes', url: 'https://example.com/notes', inStack: false};
const commands = [];
const control = await createBrowserControl({title: async () => 'Test', notify() {}, outputDirectory: cwd, connect: () => ({send: async () => ({tabs: [{tabId: tab.id, targetId: 'T'}]})}),
  host: {async send(command) {commands.push(command.type); return command.type === 'browserTabs' ? {tabs: [tab]} : command.type === 'browserTab' ? tab : {};}}});
const signal = AbortSignal.timeout(100_000), context = control.context('session', signal, {approvals: true});
const own = context.tools.filter(tool => ['browser_list_tabs', 'browser_control_tab', 'browser_request_tab'].includes(tool.name));
const calls = [], integrations = {tools: own, call(name, args) {calls.push(name); return context.call(name, args);}};
const bridge = provider === 'claude' ? await openWhiteboardMcp(integrations) : undefined;
if (bridge) integrations.mcp = bridge.config;
let approvals = 0, reviews = [];
try {
  const adapter = provider === 'claude' ? anthropicAdapter(query) : codexAdapter();
  for await (const event of adapter.run({session: {folders: [], model, resumeId: '', managedWorkspace: true, approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user'}, cwd, signal, integrations,
    prompt: 'Take control of my open "Release notes" browser tab using the Hydra browser tools (browser_list_tabs, then browser_request_tab). I authorize you to control that tab. Do nothing else, and do not retry if it is declined. Then say done.'})) {
    if (event.type === 'approval') {
      approvals++; console.log('APPROVAL', JSON.stringify(event.payload.display), event.payload.preview);
      await event.respond({decision: deny ? 'Deny' : 'Approve'});
    }
    if (event.kind === 'auto-review') {reviews.push(event.status); console.log('REVIEW', event.status, JSON.stringify(event.payload.action).slice(0, 400), event.payload.review?.rationale || '');}
    if (event.kind === 'commentary' && /review/i.test(event.text)) console.log('NOTE', event.text);
    if (event.type === 'final') console.log('FINAL', event.text);
  }
  const {tabs} = await control.request({path: '/browser-control/state'});
  console.log(JSON.stringify({provider, mode, deny, approvals, reviews, calls, controlled: tabs.length}));
  assert.ok(!commands.includes('browserPermission'), 'no shell dialog');
  if (mode === 'ask') {assert.equal(approvals, 1); assert.equal(tabs.length, deny ? 0 : 1); assert.equal(calls.includes('browser_request_tab'), !deny);}
  else {assert.equal(approvals, 0, 'automatic review must not ask'); assert.equal(tabs.length, 1);}
  console.log('PASS');
} finally {await bridge?.close(); await rm(cwd, {recursive: true, force: true}); setTimeout(() => process.exit(), 500).unref();}
