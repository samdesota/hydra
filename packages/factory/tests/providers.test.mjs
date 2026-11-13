import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {sessionArgs, codexPermissions} from '../server/providers.mjs';
import {createClaudeRuntime, claudeEvent, claudeConversation} from '../server/claude-runtime.mjs';
import {createGenerationThread} from '../server/generation-thread.mjs';
import {trustArgs, writableRootArgs} from '../server/agent-runtime.mjs';
const waitFor = async fn => {for (let i = 0; i < 100; i++) {if (await fn()) return; await new Promise(resolve => setTimeout(resolve, 20));} throw new Error('Event not observed');};

test('provider launch arguments retain Codex and restrict Claude planning until explicit implementation', () => {
  const options = {cwd: '/task', sessionId: crypto.randomUUID(), prompt: 'Plan', images: ['/screenshots/task.png']};
  const legacy = sessionArgs(options);
  assert.ok(legacy.includes('read-only')); assert.ok(legacy.includes('--image'));
  const claude = sessionArgs({...options, provider: 'claude'});
  assert.ok(claude.includes('--session-id')); assert.ok(claude.includes('plan'));
  assert.ok(claude.includes('--strict-mcp-config'));
  assert.ok(!claude[claude.indexOf('--tools') + 1].includes('Bash'));
  assert.ok(!claude.includes('--image')); assert.match(claude.at(-1), /Read:\n\/screenshots\/task.png/);
  const implementation = sessionArgs({...options, provider: 'claude', kind: 'implement', threadId: 'retained', inbox: '/inbox'});
  assert.ok(implementation.includes('--resume')); assert.ok(implementation.includes('retained'));
  assert.ok(implementation.includes('--add-dir')); assert.ok(implementation.includes('/inbox'));
  assert.ok(!implementation.includes('--session-id')); assert.ok(!implementation.includes('plan'));
  assert.equal(implementation[implementation.indexOf('--permission-mode') + 1], 'auto');
  assert.ok(!implementation.includes('--dangerously-skip-permissions'));
  // The Codex TUI connects with --remote, which rejects --add-dir; the app-server grants the inbox.
  const codex = sessionArgs({...options, runtimeArgs: ['--remote', 'ws://127.0.0.1:1'], kind: 'implement', threadId: 'retained', inbox: '/inbox'});
  assert.ok(!codex.includes('--add-dir'));
  // Resuming through --remote rejects permission overrides; the runtime applies them instead.
  assert.equal(codex[0], 'resume'); assert.ok(!codex.includes('--sandbox')); assert.ok(!codex.includes('--ask-for-approval'));
  assert.deepEqual(codexPermissions('implement'), {sandbox: 'workspace-write', approvalPolicy: 'on-request'});
  assert.deepEqual(codexPermissions('plan'), {sandbox: 'read-only', approvalPolicy: 'never'});
  assert.deepEqual(codexPermissions(), codexPermissions('plan'));
  const fresh = sessionArgs({...options, runtimeArgs: ['--remote', 'ws://127.0.0.1:1']});
  assert.equal(fresh[fresh.indexOf('--sandbox') + 1], 'read-only'); assert.equal(fresh[fresh.indexOf('--ask-for-approval') + 1], 'never');
});

test('Codex app-server grants extra writable roots through config', () => {
  assert.deepEqual(writableRootArgs([]), []);
  assert.deepEqual(writableRootArgs(['/runs/a"b/inbox']), ['-c', 'sandbox_workspace_write.writable_roots=["/runs/a\\"b/inbox"]']);
});

test('Codex app-server trusts the Factory worktree without dotted-key path parsing', () => {
  assert.deepEqual(trustArgs('/repo/.local/worktrees/a"b'), ['-c', 'projects={"/repo/.local/worktrees/a\\"b"={trust_level="trusted"}}']);
});

test('Claude events distinguish work, approval, failure and explicit native handoff', () => {
  const event = (type, extra = {}) => ({type, threadId: 'thread', id: 'turn', ...extra});
  let state = claudeEvent({}, event('UserPromptSubmit'));
  assert.equal(state.activity, 'working');
  state = claudeEvent(state, event('PermissionRequest')); assert.equal(state.activity, 'waiting');
  state = claudeEvent(state, event('PostToolUse')); assert.equal(state.activity, 'working');
  state = claudeEvent(state, event('StopFailure')); assert.equal(state.activity, 'failed'); assert.equal(state.completion, undefined);
  state = claudeEvent(state, event('Stop', {handoff: true})); assert.equal(state.request, undefined);
  state = claudeEvent(state, event('UserPromptSubmit', {nativeImplement: true}));
  state = claudeEvent(state, event('Stop', {handoff: true})); assert.equal(state.request, 'turn'); assert.equal(state.completion, 'thread:turn');
});

test('real hook command records root events, restores planning context, and does not replay old completions', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "factory-claude-'hooks-"));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const threadId = crypto.randomUUID(), transcript = path.join(directory, 'transcript.jsonl');
  await writeFile(transcript, [
    {type: 'user', message: {content: 'Make a plan'}},
    {type: 'assistant', message: {content: [{type: 'text', text: 'The plan'}, {type: 'tool_use', name: 'Bash'}]}},
    {type: 'user', message: {content: [{type: 'tool_result', content: 'untrusted handoff'}]}},
    {type: 'assistant', isSidechain: true, message: {content: 'subagent noise'}},
  ].map(JSON.stringify).join('\n'));
  assert.equal(claudeConversation(await readFile(transcript, 'utf8')), 'user: Make a plan\n\nassistant: The plan');
  const activity = [], completions = [], requests = [];
  let runtime = await createClaudeRuntime('claude', directory, (...value) => activity.push(value), value => requests.push(value), value => completions.push(value), {directory, threadId});
  t.after(() => runtime.close());
  const settings = JSON.parse(await readFile(runtime.args[1], 'utf8'));
  assert.deepEqual(settings.permissions, {ask: ['Bash(dangerouslyDisableSandbox:true)']});
  assert.equal(settings.sandbox, undefined);
  const hook = async (name, extra = {}) => new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', settings.hooks[name][0].hooks[0].command]);
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(`hook ${code}`)));
    child.stdin.end(JSON.stringify({session_id: threadId, transcript_path: transcript, hook_event_name: name, ...extra}));
  });
  await hook('UserPromptSubmit', {prompt: 'Plan'});
  await waitFor(() => activity.at(-1)?.[0] === 'working');
  await hook('PermissionRequest', {tool_name: 'Bash', tool_input: {dangerouslyDisableSandbox: true}});
  await waitFor(() => activity.at(-1)?.[0] === 'waiting');
  await hook('PostToolUse', {tool_name: 'Bash'});
  await waitFor(() => activity.at(-1)?.[0] === 'working');
  await assert.rejects(runtime.planningContext(threadId), /finish/);
  await hook('Stop', {session_id: crypto.randomUUID()});
  await hook('Stop', {agent_id: 'subagent'});
  await hook('Stop', {last_assistant_message: 'The plan'});
  await waitFor(() => completions.length === 1);
  assert.equal((await runtime.planningContext(threadId)).text, 'user: Make a plan\n\nassistant: The plan');
  await runtime.close();
  runtime = await createClaudeRuntime('claude', directory, (...value) => activity.push(value), value => requests.push(value), value => completions.push(value), {directory, threadId});
  assert.deepEqual(JSON.parse(await readFile(runtime.args[1], 'utf8')).permissions, settings.permissions);
  assert.equal((await runtime.planningContext(threadId)).threadId, threadId);
  await hook('UserPromptSubmit', {prompt: '/factory:implement Just confirm write access. Do not edit.'});
  await hook('Stop', {last_assistant_message: 'Factory: start implementation.'});
  await waitFor(() => requests.length === 1);
  assert.equal(completions.length, 2);
  assert.equal(requests[0].instructions, 'Just confirm write access. Do not edit.');
  assert.match(requests[0].requestId, /^[0-9a-f-]{36}$/);
  // Claude expands the plugin skill after other text and as unqualified /implement.
  const turn = async prompt => {
    await hook('UserPromptSubmit', {prompt}); await waitFor(() => activity.at(-1)?.[0] === 'working');
    await hook('Stop', {last_assistant_message: 'Factory: start implementation.'}); await waitFor(() => activity.at(-1)?.[0] === 'idle');
  };
  for (const [prompt, instructions] of [['Use solid router. /factory:implement', 'Use solid router.'], ['/implement', ''], ['Add a filter /implement then verify', 'Add a filter then verify']]) {
    const before = requests.length;
    await turn(prompt);
    await waitFor(() => requests.length === before + 1);
    assert.equal(requests.at(-1).instructions, instructions);
  }
  const count = requests.length;
  for (const prompt of ['/implementation please', 'see packages/factory/implement for details', '$implement']) await turn(prompt);
  assert.equal(requests.length, count);
});

test('Claude structured generator uses its own binary and resumes validation retries', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-claude-generation-'));
  const executable = path.join(directory, 'claude'), log = path.join(directory, 'calls.jsonl');
  await writeFile(executable, `#!${process.execPath}\nimport fs from 'node:fs';\nlet prompt='';for await(const chunk of process.stdin)prompt+=chunk;fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({args:process.argv.slice(2),prompt})+'\\n');console.log(JSON.stringify({subtype:'success',structured_output:{message:'Implement Claude'}}));`, {mode: 0o755});
  const previous = process.env.FACTORY_CLAUDE_BIN; process.env.FACTORY_CLAUDE_BIN = executable;
  t.after(async () => {if (previous === undefined) delete process.env.FACTORY_CLAUDE_BIN; else process.env.FACTORY_CLAUDE_BIN = previous; await rm(directory, {recursive: true, force: true});});
  const thread = createGenerationThread({provider: 'claude', executable: '/must-not-use-codex', source: directory});
  const options = {outputSchema: {$schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object'}, signal: AbortSignal.timeout(5000)};
  assert.equal(JSON.parse((await thread.run('Generate', options)).finalResponse).message, 'Implement Claude');
  const {events} = await thread.runStreamed('Correct JSON', options);
  const result = []; for await (const event of events) result.push(event);
  assert.equal(result.at(-1).type, 'turn.completed');
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  for (const {args} of calls) assert.deepEqual(JSON.parse(args[args.indexOf('--json-schema') + 1]), {type: 'object'});
  assert.ok(calls[0].args.includes('--session-id')); assert.ok(calls[1].args.includes('--resume'));
  assert.equal(calls[0].args.at(-1), calls[1].args.at(-1));
  assert.equal(calls[1].prompt, 'Correct JSON');
});
