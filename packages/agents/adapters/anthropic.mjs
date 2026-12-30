import {claudeToolText} from './tool-text.mjs';
import {imageBlocks} from './attachments.mjs';
import path from 'node:path';
import {TOOL_WAIT_MS} from './tool-wait.mjs';
import {providerApproves, providerReviews, reviewReason} from './reviewed-tools.mjs';
import {randomUUID} from 'node:crypto';
import {tabRequestDisplay, tabRequestTool} from './tab-approval.mjs';

// Claude asks before tools its permission mode does not allow. Show the request
// as a Hydra approval; AskUserQuestion becomes a question the user answers.
export function claudeApproval(name, input, {title, description, decisionReason, blockedPath} = {}) {
  const details = JSON.stringify({tool: name, input, ...(decisionReason ? {reason: decisionReason} : {}), ...(blockedPath ? {blockedPath} : {})}, null, 2);
  if (name === 'AskUserQuestion' && Array.isArray(input?.questions) && input.questions.length && input.questions.every(q => q.options?.length)) {
    const questions = input.questions.map((q, index) => ({id: String(index), question: q.question, options: q.options.map(o => ({label: o.label, description: o.description || ''}))}));
    return {title: 'Agent needs your decision', details, questions,
      response: (answers, value) => ({behavior: 'allow', updatedInput: {...value, answers: Object.fromEntries(input.questions.map((q, index) => [q.question, answers[String(index)]]))}})};
  }
  const command = name === 'Bash' ? input?.command : undefined;
  const label = command || title || name;
  return {title: 'Approval required', details,
    display: {title: name === 'Bash' ? 'Run this command?' : title || `Allow ${name}?`, subtitle: description || decisionReason || 'Agent request', label},
    preview: command || JSON.stringify(input || {}), ...(name === `mcp__hydra_integrations__${tabRequestTool}` ? tabRequestDisplay(input) : {}), bulk: {approve: {decision: 'Approve'}, deny: {decision: 'Deny'}},
    questions: [{id: 'decision', question: title || `Allow ${name}?`,
      options: [{label: 'Approve', description: 'Allow this request only.'}, {label: 'Deny', description: 'Do not allow this request.'}]}],
    response: (answers, value) => answers.decision === 'Approve' ? {behavior: 'allow', updatedInput: value} : {behavior: 'deny', message: 'The user declined this action.'}};
}

export function anthropicAdapter(query, fork = async (...args) => (await import('@anthropic-ai/claude-agent-sdk')).forkSession(...args)) {
  return {capabilities: {resume: true, folders: true, thinking: true, streaming: 'tokens', approvals: true},
    async duplicate({session}) {
      if (!session.resumeId) throw new Error('Claude session has no saved history to duplicate.');
      const result = await fork(session.resumeId);
      if (!result?.sessionId || result.sessionId === session.resumeId) throw new Error('Claude did not create an independent session.');
      return {resumeId: result.sessionId};
    },
    async *run({session, prompt, system = '', cwd, signal, whiteboard, integrations, attachments = [], readableFolders = []}) {
      const abortController = new AbortController();
      const abort = () => abortController.abort();
      signal.addEventListener('abort', abort, {once: true});
      if (signal.aborted) abort();
      let lastTextId = '', messageId = '', resumeId = session.resumeId, blocks = new Map();
      const tools = new Map(), lastEmission = new Map();
      // Permission prompts arrive through canUseTool while the stream waits;
      // queue them so this generator can yield them as Hydra approvals.
      const queue = []; let wake;
      const push = event => {queue.push(event); wake?.();};
      const userMessage = async ({prompt, overview, attachments = []}) => ({type: 'user', parent_tool_use_id: null, message: {role: 'user', content: [
        {type: 'text', text: overview ? `${overview}\n\nUser message:\n${prompt}` : prompt},
        ...(await imageBlocks(attachments)).map(image => ({type: 'image', source: {type: 'base64', media_type: image.mimeType, data: image.data}}))]}});
      const first = await userMessage({prompt, overview: whiteboard?.overview, attachments});
      // Keep input open until the session is idle. With closed input the CLI
      // limits how long it waits for background subagents before killing them.
      // Follow-ups sent meanwhile go in through the same input.
      let closed = false, wakeInput;
      const outgoing = [first], followUpFolders = new Set();
      const closeInput = () => {closed = true; wakeInput?.();};
      const input = (async function* () {
        while (!closed) {
          if (outgoing.length) yield outgoing.shift();
          else await new Promise(resolve => {wakeInput = resolve;});
        }
      })();
      const hydraTools = [...(whiteboard?.tools.map(tool => `mcp__hydra_whiteboard__${tool.name}`) || []), ...(integrations?.tools.filter(tool => !providerApproves(session, tool)).map(tool => `mcp__hydra_integrations__${tool.name}`) || [])];
      // These follow the conversation's approval mode, like Claude's own tools.
      const gatedTools = (integrations?.tools || []).filter(tool => providerApproves(session, tool)).map(tool => `mcp__hydra_integrations__${tool.name}`);
      const reviewed = new Map((integrations?.tools || []).filter(tool => providerReviews(session, tool)).map(tool => [`mcp__hydra_integrations__${tool.name}`, reviewReason(tool)]));
      const stream = query({prompt: input, options: {cwd, additionalDirectories: [...session.folders.slice(1), ...readableFolders],
        model: session.model || undefined, resume: session.resumeId || undefined, ...(session.effort ? {effort: session.effort} : {}),
        abortController, includePartialMessages: true,
        // Report when the session is idle: the turn and its subagents are done.
        env: {...process.env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1'},
        // Match the native harness: Claude Code's prompt and tools, project
        // CLAUDE.md and settings. User-level settings stay out for now.
        settingSources: session.managedWorkspace ? [] : ['project', 'local'],
        systemPrompt: {type: 'preset', preset: 'claude_code', ...(system ? {append: system} : {})},
        tools: {type: 'preset', preset: 'claude_code'},
        // Conversations without a folder are read-only, like Codex's sandbox.
        ...(session.folders.length ? {} : {disallowedTools: ['Edit', 'Write', 'NotebookEdit']}),
        ...((whiteboard || integrations) ? {mcpServers: {...(whiteboard ? {hydra_whiteboard: whiteboard.mcp} : {}), ...(integrations ? {hydra_integrations: {...integrations.mcp, timeout: TOOL_WAIT_MS}} : {})}, allowedTools: hydraTools} : {}),
        // Automatic review is Claude Code's auto mode: a classifier approves or
        // denies each call and asks through canUseTool when it cannot decide.
        permissionMode: session.approvalsReviewer === 'auto_review' ? 'auto' : 'acceptEdits',
        canUseTool: async (name, value, options) => {
          if (hydraTools.includes(name)) return {behavior: 'allow', updatedInput: value};
          if (name.startsWith('mcp__hydra_') && !gatedTools.includes(name)) return {behavior: 'deny', message: 'This Hydra tool is not available in this conversation.'};
          if (closed) return {behavior: 'deny', message: 'This turn has ended.'};
          // Attachments of a follow-up arrive after the readable folders were fixed.
          if (name === 'Read' && typeof value?.file_path === 'string' && followUpFolders.has(path.dirname(path.resolve(value.file_path)))) return {behavior: 'allow', updatedInput: value};
          const approval = claudeApproval(name, value, reviewed.has(name) ? {...options, title: `Allow ${name.split('__').at(-1)}? ${reviewed.get(name)}`} : options);
          const id = `approval-${options.toolUseID || randomUUID()}`;
          const answers = await new Promise((resolve, reject) => {
            const cancel = () => reject(options.signal.reason || new Error('Stopped.'));
            if (options.signal?.aborted) return cancel();
            options.signal?.addEventListener('abort', cancel, {once: true});
            const {response, ...payload} = approval;
            push({type: 'approval', id, kind: 'approval', status: 'pending', text: approval.title, payload, respond: async answers => resolve(answers)});
          }).catch(() => {push({type: 'approval-resolved', id}); return undefined;});
          return answers ? approval.response(answers, value) : {behavior: 'deny', message: 'The request was cancelled.'};
        },
      }});
      const iterator = stream[Symbol.asyncIterator]();
      // Claude does not mark its final answer. Text streams as a provisional
      // answer; once a tool call follows it, it was commentary after all.
      const provisional = new Map(), demoted = new Set();
      const toolBlock = type => ['tool_use', 'server_tool_use', 'mcp_tool_use'].includes(type);
      const textItem = (id, text, status) => {
        const kind = demoted.has(id) ? 'commentary' : 'answer';
        if (kind === 'answer') provisional.set(id, text);
        return {type: 'item', id, kind, text, status};
      };
      function* demote() {
        for (const [id, text] of provisional) {demoted.add(id); yield {type: 'item', id, kind: 'commentary', text, status: 'completed'};}
        provisional.clear();
      }
      // Each result ends one Claude turn, but background subagents may still be
      // running. Their reports start further turns, so the last result is final.
      let result, superseding = false, finished = false;
      // Between a result and the reports of background tasks the foreground is
      // paused: the user can send a follow-up into this same session.
      let paused = false, waiting = false, backgroundTasks = 0;
      // Follow-ups Claude has not started answering. It names the message on the
      // first reply frame, or once a slash command has completed.
      const unanswered = new Set();
      function followUp({id, message}) {
        if (finished || closed) return false;
        unanswered.add(id);
        // What follows belongs to the new message; keep the earlier answer.
        provisional.clear(); superseding = paused = waiting = false; result = undefined;
        message.then(async value => {
          for (const file of value.attachments || []) followUpFolders.add(path.dirname(path.resolve(file.path)));
          outgoing.push({...await userMessage(value), uuid: id}); wakeInput?.();
        }).catch(error => push({type: 'failed', error}));
        return true;
      }
      function* updateWaiting() {
        const next = paused && !unanswered.size && backgroundTasks > 0 && !integrations?.restartRequested;
        if (next === waiting) return;
        waiting = next;
        yield waiting ? {type: 'waiting', text: result.text, itemId: result.itemId, followUp} : {type: 'busy'};
      }
      function* finish() {
        finished = true;
        yield {type: 'final', text: result.text, itemId: result.itemId};
      }
      function* handle(message) {
          // Subagent messages share the stream but are never the thread's answer.
          const subagent = Boolean(message.parent_tool_use_id);
          for (const id of [message.user_message_uuid, ...(message.user_message_uuids || [])]) unanswered.delete(id);
          if (message.type === 'command_lifecycle' && !['queued', 'started'].includes(message.state)) unanswered.delete(message.command_uuid);
          if (message.type === 'system' && message.subtype === 'background_tasks_changed') backgroundTasks = message.tasks.length;
          if (!subagent && (message.type === 'assistant' || message.type === 'stream_event')) {
            paused = false;
            if (superseding) {superseding = false; yield* demote();}
          }
          if (message.session_id && message.session_id !== resumeId) {resumeId = message.session_id; yield {type: 'resume', id: resumeId};}
          if (message.type === 'stream_event' && !subagent) {
            const e = message.event;
            if (e.type === 'message_start') {messageId = e.message.id; blocks = new Map();}
            if (e.type === 'content_block_start') {blocks.set(e.index, {...e.content_block}); if (toolBlock(e.content_block?.type)) yield* demote();}
            const block = blocks.get(e.index);
            if (e.type === 'content_block_delta' && block) {
              if (e.delta.type === 'text_delta') block.text = (block.text || '') + e.delta.text;
              if (e.delta.type === 'thinking_delta') block.thinking = (block.thinking || '') + e.delta.thinking;
            }
            if (block && (block.type === 'text' || block.type === 'thinking')) {
              const id = `${messageId}-${e.index}`;
              if (block.type === 'text') lastTextId = id;
              if (e.type !== 'content_block_stop' && Date.now() - (lastEmission.get(id) || 0) < 80) return;
              lastEmission.set(id, Date.now());
              const status = e.type === 'content_block_stop' ? 'completed' : 'running';
              yield block.type === 'text' ? textItem(id, block.text || '', status) : {type: 'item', id, kind: 'thinking', text: block.thinking || '', status};
            }
          }
          if (message.type === 'assistant') {
            for (const [index, block] of message.message.content.entries()) {
              const id = `${message.message.id}-${index}`;
              if (toolBlock(block.type) && !subagent) yield* demote();
              if (block.type === 'tool_use') {
                tools.set(block.id, block);
                yield {type: 'item', id: block.id, kind: 'tool', text: claudeToolText(block.name, block.input), status: 'running', payload: {input: block.input}};
              } else if (subagent && block.type === 'text') {
                yield {type: 'item', id, kind: 'commentary', text: block.text, status: 'completed'};
              } else if (block.type === 'text' || block.type === 'thinking') {
                if (block.type === 'text') lastTextId = id;
                yield block.type === 'text' ? textItem(id, block.text, 'completed') : {type: 'item', id, kind: 'thinking', text: block.thinking, status: 'completed'};
              }
            }
          }
          if (message.type === 'user' && Array.isArray(message.message.content)) {
            for (const block of message.message.content) if (block.type === 'tool_result') {
              yield {type: 'item', id: block.tool_use_id, kind: 'tool', text: tools.has(block.tool_use_id) ? claudeToolText(tools.get(block.tool_use_id).name, tools.get(block.tool_use_id).input) : 'Tool result',
                status: block.is_error ? 'failed' : 'completed', payload: {input: tools.get(block.tool_use_id)?.input, result: block.content}};
            }
          }
          if (message.type === 'system' && message.subtype === 'permission_denied' && message.decision_reason_type === 'classifier') {
            yield {type: 'item', id: `denied-${message.tool_use_id}`, kind: 'commentary', status: 'completed',
              text: `Automatic review denied ${message.tool_name}${message.decision_reason ? ': ' + message.decision_reason : '.'}`};
          }
          if (message.type === 'result') {
            if (message.is_error || message.subtype !== 'success') throw new Error(message.errors?.join('\n') || 'Claude could not complete the turn.');
            // A follow-up turn can end without text; keep the previous answer then.
            if (message.result || !result) result = {text: message.result, itemId: lastTextId};
            superseding = paused = true;
          }
          if (message.type === 'system' && message.subtype === 'session_state_changed' && message.state === 'idle' && result && !unanswered.size) {yield* finish(); return;}
          yield* updateWaiting();
      }
      try {
        let next = iterator.next();
        while (!finished) {
          while (queue.length) {
            const event = queue.shift();
            if (event.type === 'failed') throw event.error;
            yield event;
          }
          const woken = new Promise(resolve => {wake = resolve;});
          const received = await Promise.race([next, woken.then(() => null)]);
          wake = undefined;
          if (!received) continue;
          if (received.done) {if (result) yield* finish(); break;}
          next = iterator.next();
          signal.throwIfAborted();
          yield* handle(received.value);
        }
      } finally {
        signal.removeEventListener('abort', abort);
        closeInput();
        // After a finished turn Claude exits by itself, once any background
        // shell commands end; drain it so it never blocks on output.
        if (finished) void (async () => {while (!(await iterator.next()).done);})().catch(() => {});
        else abort();
      }
    }};
}
