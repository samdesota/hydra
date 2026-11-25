import {mkdir, readFile, writeFile, open} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {packageRoot} from './paths.mjs';
import {taskToolPath} from './task-request.mjs';
const quote = text => `'${text.replaceAll("'", "'\\''")}'`;

export function claudeEvent(state, event) {
  const next = {...state, threadId: event.threadId, transcript: event.transcript || state.transcript};
  if (event.type === 'SessionStart') next.activity = 'idle';
  if (event.type === 'UserPromptSubmit') {next.activity = 'working'; next.request = undefined; next.nativeImplement = event.nativeImplement; next.instructions = event.instructions;}
  if (['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].includes(event.type)) next.activity = event.tool === 'AskUserQuestion' && event.type === 'PreToolUse' ? 'waiting' : 'working';
  if (event.type === 'Notification' && event.notification === 'idle_prompt') next.activity = 'idle';
  if (event.type === 'PermissionRequest' || event.type === 'Notification' && ['permission_prompt', 'elicitation_dialog'].includes(event.notification)) next.activity = 'waiting';
  if (event.type === 'Stop') {
    next.activity = 'idle'; next.completion = `${event.threadId}:${event.id}`;
    if (next.nativeImplement && event.handoff) next.request = event.id;
    next.nativeImplement = false;
  }
  if (event.type === 'StopFailure') {next.activity = 'failed'; next.nativeImplement = false;}
  if (event.type === 'SessionEnd') next.activity = 'unknown';
  return next;
}
export function claudeConversation(raw) {
  return raw.split('\n').filter(Boolean).flatMap(line => {
    let item; try {item = JSON.parse(line);} catch {return [];}
    if (item.isSidechain || !['user', 'assistant'].includes(item.type)) return [];
    const content = item.message?.content;
    const text = typeof content === 'string' ? content : content?.filter(part => part.type === 'text').map(part => part.text).join('\n');
    return text ? [`${item.type}: ${text}`] : [];
  }).join('\n\n');
}
export async function createClaudeRuntime(executable, cwd, onActivity, onImplement, onCompleted, {directory, threadId, taskInbox, resume}) {
  if (!directory || !threadId) throw new Error('Claude session identity is missing.');
  await mkdir(directory, {recursive: true, mode: 0o700});
  const events = path.join(directory, 'events.jsonl'), settings = path.join(directory, 'settings.json'), plugin = path.join(directory, 'plugin'), mcp = path.join(directory, 'mcp.json');
  await mkdir(path.join(plugin, '.claude-plugin'), {recursive: true});
  await mkdir(path.join(plugin, 'skills/implement'), {recursive: true});
  await writeFile(path.join(plugin, '.claude-plugin/plugin.json'), JSON.stringify({name: 'factory', version: '1.0.0'}));
  const skill = await readFile(path.join(packageRoot, 'skills/implement/SKILL.md'), 'utf8');
  await writeFile(path.join(plugin, 'skills/implement/SKILL.md'), skill.replace('description:', 'disable-model-invocation: true\ndescription:'));
  const command = [process.execPath, fileURLToPath(new URL('./claude-hook.mjs', import.meta.url)), events, threadId].map(quote).join(' ');
  const hooks = Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'SessionEnd'].map(event => [event, [{hooks: [{type: 'command', command, timeout: 10}]}]]));
  // Browser tests may need an unsandboxed retry. Ask the user in the terminal
  // instead of sending that retry to auto mode's classifier. This grants no
  // permission itself, and planning still has no Bash tool.
  const permissions = {ask: ['Bash(dangerouslyDisableSandbox:true)']};
  const args = ['--settings', settings, '--plugin-dir', plugin];
  if (taskInbox) {
    // Factory's own MCP server lets the agent create board tasks. Planning can't
    // blanket-disallow mcp__* without hiding it, so a hook denies every other MCP tool.
    await writeFile(mcp, JSON.stringify({mcpServers: {factory: {type: 'stdio', command: process.execPath, args: [taskToolPath, taskInbox]}}}), {mode: 0o600});
    args.push('--mcp-config', mcp);
    permissions.allow = ['mcp__factory__create_task'];
    if ((resume?.kind || 'plan') === 'plan') hooks.PreToolUse.unshift({matcher: 'mcp__.*', hooks: [{type: 'command', command: [process.execPath, fileURLToPath(new URL('./claude-mcp-guard.mjs', import.meta.url))].map(quote).join(' '), timeout: 10}]});
  }
  await writeFile(settings, JSON.stringify({hooks, permissions}), {mode: 0o600});
  let state = {}, offset = 0, buffer = '', closed = false, polling, publishedActivity;
  function publishActivity(activity = state.activity || 'unknown') {
    if (activity !== publishedActivity) {publishedActivity = activity; onActivity(activity, state.threadId);}
  }
  async function readEvents() {
    let file;
    try {
      file = await open(events, 'r');
      const stats = await file.stat();
      if (!stats.isFile()) throw new Error('Claude event log is not a file');
      const size = stats.size;
      if (size < offset) {offset = 0; buffer = ''; state = {};}
      while (offset < size) {
        const chunk = Buffer.alloc(Math.min(size - offset, 65536));
        const {bytesRead} = await file.read(chunk, 0, chunk.length, offset);
        if (!bytesRead) break;
        offset += bytesRead; buffer += chunk.toString('utf8');
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
          try {
            const event = JSON.parse(line);
            if (event?.threadId !== threadId || typeof event.type !== 'string') throw new Error('Invalid Claude event');
            state = claudeEvent(state, event);
          } catch {
            // Consume a corrupt record so a later lifecycle event can recover.
            state = {...state, activity: 'unknown'};
          }
        }
      }
    } catch (error) {if (error.code !== 'ENOENT' || offset) throw error;} finally {await file?.close();}
  }
  let reading = Promise.resolve();
  function syncEvents() {
    const next = reading.then(readEvents); reading = next.catch(() => {}); return next;
  }
  async function poll() {
    if (closed) return;
    const previous = state;
    await syncEvents();
    if (closed) return;
    publishActivity();
    if (state !== previous) {
      if (state.completion && state.completion !== previous.completion) onCompleted(state.completion);
      if (state.request && state.request !== previous.request) onImplement({requestId: state.request, instructions: state.instructions});
    }
  }
  // Read persisted events when reviving a stopped session as well as after a
  // server reconnect. The detached host keeps this observer alive on restart.
  await syncEvents();
  publishActivity();
  const timer = setInterval(() => {if (!polling) polling = poll().catch(() => {if (!closed) publishActivity('unknown');}).finally(() => {polling = undefined;});}, 200);
  return {args,
    async close() {closed = true; clearInterval(timer); await polling;},
    async planningContext(id) {
      await polling; await syncEvents();
      if (!state.transcript || !state.completion) throw new Error('Wait for Claude to finish its first plan before implementing.');
      if (id && id !== state.threadId) throw new Error('Claude conversation does not match this session.');
      if (['working', 'waiting'].includes(state.activity)) throw new Error('Wait for the current turn to finish before implementing.');
      const text = claudeConversation(await readFile(state.transcript, 'utf8'));
      if (!text) throw new Error('Claude planning conversation is unavailable.');
      return {threadId: state.threadId, text};
    },
  };
}
