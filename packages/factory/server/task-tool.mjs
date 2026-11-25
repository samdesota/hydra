// A minimal stdio MCP server exposing `create_task` to Factory agent sessions.
// Codex and Claude launch it outside their command sandboxes, so it works in
// read-only planning too. It never touches the database: it writes an immutable
// request into the session's task inbox, which the Factory server imports.
// Usage: node task-tool.mjs <absolute-session-task-inbox>
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {taskRequest} from './task-request.mjs';

const inbox = process.argv[2];
if (!inbox || !path.isAbsolute(inbox)) throw new Error('Provide an absolute task inbox path.');
const wait = Number(process.env.FACTORY_TASK_TOOL_WAIT_MS ?? 5000);
const tool = {
  name: 'create_task',
  description: 'Create a new To Do task on the Factory board, for follow-up work outside the current task. Use only when the user asks you to create a task or ticket. It changes only the Factory board, never the repository, so it is permitted in planning and plan mode. Returns the new task number.',
  // Claude's plan mode blocks tools that aren't read-only. This one never touches
  // the workspace (Factory imports the request), so planning may use it.
  annotations: {title: 'Create Factory task', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  inputSchema: {type: 'object', additionalProperties: false, required: ['title', 'description'], properties: {
    title: {type: 'string', minLength: 1, maxLength: 200, description: 'Short, action-oriented title.'},
    description: {type: 'string', minLength: 1, maxLength: 14000, description: 'Markdown description: context, desired behavior and brief acceptance criteria.'},
  }},
};

async function createTask(input) {
  const parsed = taskRequest.safeParse(input);
  if (!parsed.success) return {isError: true, content: [{type: 'text', text: `Invalid task: ${parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ')}`}]};
  const id = randomUUID();
  await mkdir(inbox, {recursive: true, mode: 0o700});
  const temp = path.join(inbox, `.${id}.tmp`);
  await writeFile(temp, JSON.stringify({...parsed.data, id, submittedAt: new Date().toISOString()}), {mode: 0o600});
  await rename(temp, path.join(inbox, `${id}.json`));
  const done = path.join(inbox, `${id}.done.json`);
  for (const deadline = Date.now() + wait; Date.now() < deadline;) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const result = await readFile(done, 'utf8').then(JSON.parse, () => null);
    if (!result) continue;
    await rm(done, {force: true});
    if (result.error) return {isError: true, content: [{type: 'text', text: `Factory rejected the task: ${result.error}`}]};
    return {content: [{type: 'text', text: `Created FAC-${result.number}: ${parsed.data.title}`}]};
  }
  return {content: [{type: 'text', text: 'Task submitted. Factory will add it to the board shortly (it may not be running right now).'}]};
}

const send = message => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n');
async function handle({id, method, params}) {
  if (method === 'initialize') return {protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: {tools: {}}, serverInfo: {name: 'factory', version: '1.0.0'}};
  if (method === 'ping') return {};
  if (method === 'tools/list') return {tools: [tool]};
  if (method === 'tools/call') {
    if (params?.name !== tool.name) throw Object.assign(new Error(`Unknown tool: ${params?.name}`), {code: -32602});
    return createTask(params.arguments || {});
  }
  if (id === undefined) return;
  throw Object.assign(new Error(`Method not found: ${method}`), {code: -32601});
}
for await (const line of createInterface({input: process.stdin})) {
  if (!line.trim()) continue;
  let message;
  try {message = JSON.parse(line);} catch {send({id: null, error: {code: -32700, message: 'Parse error'}}); continue;}
  try {
    const result = await handle(message);
    if (message.id !== undefined) send({id: message.id, result});
  } catch (error) {if (message.id !== undefined) send({id: message.id, error: {code: error.code || -32603, message: error.message}});}
}
