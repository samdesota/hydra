import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {openStore} from '../server/store.mjs';
import {receiveCreatedTasks, createTaskInbox} from '../server/task-inbox.mjs';
import {taskInboxDirectory, taskToolPath} from '../server/task-request.mjs';
import {taskToolArgs} from '../server/agent-runtime.mjs';
import {createClaudeRuntime} from '../server/claude-runtime.mjs';
import {sessionArgs} from '../server/providers.mjs';
import {sessions, taskQuery} from '../src/model.ts';

const fields = {criteria: '', verification: '', repository: '/tmp/hydra', status: 'todo', priority: 'none', labels: []};
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-task-tool-'));
  const store = await openStore(directory);
  t.after(async () => {await store.close(); await rm(directory, {recursive: true});});
  const taskId = crypto.randomUUID(), sessionId = crypto.randomUUID();
  await store.session.dispatch('createTask', {...fields, id: taskId, title: 'Origin', description: 'Origin task'});
  await store.transact(tx => tx.insert(sessions, {id: sessionId, taskId, kind: 'plan', state: 'running', snapshot: {provider: 'claude', title: 'Origin', description: '', revision: 1}, createdAt: '2026-11-23', updatedAt: '2026-11-23', endedAt: '', exitCode: 0, error: ''}));
  return {directory, store, sessionId, inbox: taskInboxDirectory(directory, sessionId)};
}
function mcpClient(t, inbox, env = {}) {
  const child = spawn(process.execPath, [taskToolPath, inbox], {stdio: ['pipe', 'pipe', 'inherit'], env: {...process.env, ...env}});
  t.after(() => child.kill());
  const waiting = new Map(); let sequence = 0;
  createInterface({input: child.stdout}).on('line', line => {const message = JSON.parse(line); waiting.get(message.id)?.(message); waiting.delete(message.id);});
  return (method, params) => new Promise(resolve => {const id = ++sequence; waiting.set(id, resolve); child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');});
}

test('agents create Factory tasks through the MCP tool, once per request', async t => {
  const f = await fixture(t);
  const inbox = createTaskInbox(f.store, f.directory, {interval: 20});
  const call = mcpClient(t, f.inbox);
  const init = await call('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '1'}});
  assert.equal(init.result.serverInfo.name, 'factory');
  const {result: {tools}} = await call('tools/list', {});
  assert.deepEqual(tools.map(tool => tool.name), ['create_task']);
  const invalid = await call('tools/call', {name: 'create_task', arguments: {title: ' ', description: 'x'}});
  assert.equal(invalid.result.isError, true);
  const created = await call('tools/call', {name: 'create_task', arguments: {title: 'Follow up on tabs', description: 'Keep **tabs** alive.'}});
  assert.match(created.result.content[0].text, /^Created FAC-2: Follow up on tabs$/);
  const task = (await f.store.session.fetch(taskQuery)).find(row => row.number === 2);
  assert.equal(task.status, 'todo');
  assert.match(task.description, /^Keep \*\*tabs\*\* alive\.\n\n---\n_Created by a Claude session in FAC-1\._$/);
  assert.deepEqual(await readdir(f.inbox), []);
  await inbox.close();
});

test('the importer is idempotent, rejects malformed requests and reports queued tasks', async t => {
  const f = await fixture(t);
  const call = mcpClient(t, f.inbox, {FACTORY_TASK_TOOL_WAIT_MS: '50'});
  const queued = await call('tools/call', {name: 'create_task', arguments: {title: 'Later', description: 'While Factory is down.'}});
  assert.match(queued.result.content[0].text, /submitted/);
  const [name] = (await readdir(f.inbox)).filter(file => file.endsWith('.json'));
  const request = await readFile(path.join(f.inbox, name), 'utf8');
  await receiveCreatedTasks(f.store, f.directory);
  await writeFile(path.join(f.inbox, name), request); // A replayed request reuses the task identity.
  await receiveCreatedTasks(f.store, f.directory);
  assert.equal((await f.store.session.fetch(taskQuery)).filter(row => row.title === 'Later').length, 1);
  const bad = crypto.randomUUID();
  await writeFile(path.join(f.inbox, bad + '.json'), JSON.stringify({id: bad, title: 'x', description: '', submittedAt: new Date().toISOString()}));
  await receiveCreatedTasks(f.store, f.directory);
  assert.deepEqual(JSON.parse(await readFile(path.join(f.inbox, bad + '.done.json'), 'utf8')), {error: 'Invalid task request.'});
  assert.equal((await f.store.session.fetch(taskQuery)).length, 2);
});

test('sessions register the task tool for Codex and Claude, keeping Claude planning otherwise MCP-free', async t => {
  assert.deepEqual(taskToolArgs(), []);
  const [flag, value] = taskToolArgs('/data/sessions/a.tasks');
  assert.equal(flag, '-c');
  assert.equal(value, `mcp_servers.factory={command=${JSON.stringify(process.execPath)}, args=${JSON.stringify([taskToolPath, '/data/sessions/a.tasks'])}, default_tools_approval_mode="approve"}`);
  const directory = await mkdtemp(path.join(tmpdir(), 'factory-claude-mcp-'));
  t.after(() => rm(directory, {recursive: true}));
  const runtime = await createClaudeRuntime('claude', directory, () => {}, () => {}, () => {}, {directory, threadId: crypto.randomUUID(), taskInbox: '/data/sessions/a.tasks'});
  await runtime.close();
  const mcp = JSON.parse(await readFile(runtime.args[runtime.args.indexOf('--mcp-config') + 1], 'utf8'));
  assert.deepEqual(mcp.mcpServers.factory.args, [taskToolPath, '/data/sessions/a.tasks']);
  const settings = JSON.parse(await readFile(path.join(directory, 'settings.json'), 'utf8'));
  assert.deepEqual(settings.permissions.allow, ['mcp__factory__create_task']);
  assert.equal(settings.hooks.PreToolUse[0].matcher, 'mcp__.*');
  const planning = sessionArgs({provider: 'claude', runtimeArgs: runtime.args, sessionId: crypto.randomUUID()});
  assert.equal(planning[planning.indexOf('--disallowedTools') + 1], 'ExitPlanMode,EnterPlanMode');
  assert.ok(planning.includes('--strict-mcp-config'));
  const legacy = sessionArgs({provider: 'claude', sessionId: crypto.randomUUID()});
  assert.match(legacy[legacy.indexOf('--disallowedTools') + 1], /^mcp__\*,/);
  const implement = await createClaudeRuntime('claude', directory, () => {}, () => {}, () => {}, {directory, threadId: crypto.randomUUID(), taskInbox: '/x', resume: {kind: 'implement'}});
  await implement.close();
  assert.ok(!JSON.parse(await readFile(path.join(directory, 'settings.json'), 'utf8')).hooks.PreToolUse.some(entry => entry.matcher));
  // The planning guard denies other MCP tools and allows Factory's.
  const guard = async tool => {
    const child = spawn(process.execPath, [path.join(import.meta.dirname, '../server/claude-mcp-guard.mjs')]);
    let output = ''; child.stdout.on('data', data => {output += data;});
    child.stdin.end(JSON.stringify({tool_name: tool}));
    await new Promise(resolve => child.on('exit', resolve));
    return output && JSON.parse(output).hookSpecificOutput.permissionDecision;
  };
  assert.equal(await guard('mcp__claude_ai_Docs__update'), 'deny');
  assert.equal(await guard('mcp__factory__create_task'), '');
});
