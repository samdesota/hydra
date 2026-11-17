import {claudeToolText} from './tool-text.mjs';
import {imageBlocks} from './attachments.mjs';
export function anthropicAdapter(query, fork = async (...args) => (await import('@anthropic-ai/claude-agent-sdk')).forkSession(...args)) {
  return {capabilities: {resume: true, folders: true, thinking: true, streaming: 'tokens', approvals: false},
    async duplicate({session}) {
      if (!session.resumeId) throw new Error('Claude session has no saved history to duplicate.');
      const result = await fork(session.resumeId);
      if (!result?.sessionId || result.sessionId === session.resumeId) throw new Error('Claude did not create an independent session.');
      return {resumeId: result.sessionId};
    },
    async *run({session, prompt, cwd, signal, whiteboard, integrations, attachments = [], readableFolders = []}) {
      const abortController = new AbortController();
      const abort = () => abortController.abort();
      signal.addEventListener('abort', abort, {once: true});
      if (signal.aborted) abort();
      let lastTextId = '', messageId = '', resumeId = session.resumeId, blocks = new Map();
      const tools = new Map(), lastEmission = new Map();
      const text = whiteboard ? `${whiteboard.overview}\n\nUser message:\n${prompt}` : prompt;
      const images = await imageBlocks(attachments);
      // Image input needs a structured user message; plain prompts stay strings.
      const input = images.length ? (async function* () {
        yield {type: 'user', parent_tool_use_id: null, message: {role: 'user', content: [{type: 'text', text},
          ...images.map(image => ({type: 'image', source: {type: 'base64', media_type: image.mimeType, data: image.data}}))]}};
      })() : text;
      const stream = query({prompt: input, options: {cwd, additionalDirectories: [...session.folders.slice(1), ...readableFolders],
        model: session.model || undefined, resume: session.resumeId || undefined,
        abortController, includePartialMessages: true, settingSources: [],
        tools: session.folders.length ? ['Read', 'Glob', 'Grep', 'Edit', 'Write'] : readableFolders.length ? ['Read', 'Glob', 'Grep'] : [],
        ...((whiteboard || integrations) ? {mcpServers: {...(whiteboard ? {hydra_whiteboard: whiteboard.mcp} : {}), ...(integrations ? {hydra_integrations: integrations.mcp} : {})}, allowedTools: [...(whiteboard?.tools.map(tool => `mcp__hydra_whiteboard__${tool.name}`) || []), ...(integrations?.tools.map(tool => `mcp__hydra_integrations__${tool.name}`) || [])]} : {}),
        permissionMode: 'acceptEdits',
        canUseTool: async (name, input) => (whiteboard?.tools.some(tool => name === `mcp__hydra_whiteboard__${tool.name}`) || integrations?.tools.some(tool => name === `mcp__hydra_integrations__${tool.name}`))
          ? {behavior: 'allow', updatedInput: input}
          : {behavior: 'deny', message: 'This tool needs an interactive approval that Hydra does not support for Claude. Start a Codex session in Hydra or continue this request in the Claude CLI.'},
      }});
      try {
        for await (const message of stream) {
          if (message.session_id && message.session_id !== resumeId) {resumeId = message.session_id; yield {type: 'resume', id: resumeId};}
          if (message.type === 'stream_event') {
            const e = message.event;
            if (e.type === 'message_start') {messageId = e.message.id; blocks = new Map();}
            if (e.type === 'content_block_start') blocks.set(e.index, {...e.content_block});
            const block = blocks.get(e.index);
            if (e.type === 'content_block_delta' && block) {
              if (e.delta.type === 'text_delta') block.text = (block.text || '') + e.delta.text;
              if (e.delta.type === 'thinking_delta') block.thinking = (block.thinking || '') + e.delta.thinking;
            }
            if (block && (block.type === 'text' || block.type === 'thinking')) {
              const id = `${messageId}-${e.index}`;
              if (block.type === 'text') lastTextId = id;
              if (e.type !== 'content_block_stop' && Date.now() - (lastEmission.get(id) || 0) < 80) continue;
              lastEmission.set(id, Date.now());
              yield {type: 'item', id, kind: block.type === 'text' ? 'commentary' : 'thinking',
                text: block.text || block.thinking || '', status: e.type === 'content_block_stop' ? 'completed' : 'running'};
            }
          }
          if (message.type === 'assistant') {
            for (const [index, block] of message.message.content.entries()) {
              const id = `${message.message.id}-${index}`;
              if (block.type === 'tool_use') {
                tools.set(block.id, block);
                yield {type: 'item', id: block.id, kind: 'tool', text: claudeToolText(block.name, block.input), status: 'running', payload: {input: block.input}};
              } else if (block.type === 'text' || block.type === 'thinking') {
                if (block.type === 'text') lastTextId = id;
                yield {type: 'item', id, kind: block.type === 'text' ? 'commentary' : 'thinking', text: block.text || block.thinking, status: 'completed'};
              }
            }
          }
          if (message.type === 'user' && Array.isArray(message.message.content)) {
            for (const block of message.message.content) if (block.type === 'tool_result') {
              yield {type: 'item', id: block.tool_use_id, kind: 'tool', text: tools.has(block.tool_use_id) ? claudeToolText(tools.get(block.tool_use_id).name, tools.get(block.tool_use_id).input) : 'Tool result',
                status: block.is_error ? 'failed' : 'completed', payload: {input: tools.get(block.tool_use_id)?.input, result: block.content}};
            }
          }
          if (message.type === 'result') {
            if (message.is_error || message.subtype !== 'success') throw new Error(message.errors?.join('\n') || 'Claude could not complete the turn.');
            yield {type: 'final', text: message.result, itemId: lastTextId};
          }
        }
      } finally {signal.removeEventListener('abort', abort); stream.close?.();}
    }};
}
