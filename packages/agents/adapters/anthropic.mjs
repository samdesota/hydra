import {claudeToolText} from './tool-text.mjs';
import {imageBlocks} from './attachments.mjs';
import {randomUUID} from 'node:crypto';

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
    preview: command || JSON.stringify(input || {}), bulk: {approve: {decision: 'Approve'}, deny: {decision: 'Deny'}},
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
      const text = whiteboard ? `${whiteboard.overview}\n\nUser message:\n${prompt}` : prompt;
      const images = await imageBlocks(attachments);
      // Image input needs a structured user message; plain prompts stay strings.
      const input = images.length ? (async function* () {
        yield {type: 'user', parent_tool_use_id: null, message: {role: 'user', content: [{type: 'text', text},
          ...images.map(image => ({type: 'image', source: {type: 'base64', media_type: image.mimeType, data: image.data}}))]}};
      })() : text;
      const hydraTools = [...(whiteboard?.tools.map(tool => `mcp__hydra_whiteboard__${tool.name}`) || []), ...(integrations?.tools.map(tool => `mcp__hydra_integrations__${tool.name}`) || [])];
      const stream = query({prompt: input, options: {cwd, additionalDirectories: [...session.folders.slice(1), ...readableFolders],
        model: session.model || undefined, resume: session.resumeId || undefined, ...(session.effort ? {effort: session.effort} : {}),
        abortController, includePartialMessages: true,
        // Match the native harness: Claude Code's prompt and tools, project
        // CLAUDE.md and settings. User-level settings stay out for now.
        settingSources: session.managedWorkspace ? [] : ['project', 'local'],
        systemPrompt: {type: 'preset', preset: 'claude_code', ...(system ? {append: system} : {})},
        tools: {type: 'preset', preset: 'claude_code'},
        // Conversations without a folder are read-only, like Codex's sandbox.
        ...(session.folders.length ? {} : {disallowedTools: ['Edit', 'Write', 'NotebookEdit']}),
        ...((whiteboard || integrations) ? {mcpServers: {...(whiteboard ? {hydra_whiteboard: whiteboard.mcp} : {}), ...(integrations ? {hydra_integrations: integrations.mcp} : {})}, allowedTools: hydraTools} : {}),
        // Automatic review is Claude Code's auto mode: a classifier approves or
        // denies each call and asks through canUseTool when it cannot decide.
        permissionMode: session.approvalsReviewer === 'auto_review' ? 'auto' : 'acceptEdits',
        canUseTool: async (name, value, options) => {
          if (hydraTools.includes(name)) return {behavior: 'allow', updatedInput: value};
          if (name.startsWith('mcp__hydra_')) return {behavior: 'deny', message: 'This Hydra tool is not available in this conversation.'};
          const approval = claudeApproval(name, value, options);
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
      function* handle(message) {
          if (message.session_id && message.session_id !== resumeId) {resumeId = message.session_id; yield {type: 'resume', id: resumeId};}
          if (message.type === 'stream_event') {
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
              if (toolBlock(block.type)) yield* demote();
              if (block.type === 'tool_use') {
                tools.set(block.id, block);
                yield {type: 'item', id: block.id, kind: 'tool', text: claudeToolText(block.name, block.input), status: 'running', payload: {input: block.input}};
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
            yield {type: 'final', text: message.result, itemId: lastTextId};
          }
      }
      try {
        let next = iterator.next();
        while (true) {
          while (queue.length) yield queue.shift();
          const woken = new Promise(resolve => {wake = resolve;});
          const result = await Promise.race([next, woken.then(() => null)]);
          wake = undefined;
          if (!result) continue;
          if (result.done) break;
          next = iterator.next();
          signal.throwIfAborted();
          yield* handle(result.value);
        }
      } finally {signal.removeEventListener('abort', abort); stream.close?.();}
    }};
}
