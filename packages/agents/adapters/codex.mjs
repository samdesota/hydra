import {codexTransport} from './codex-transport.mjs';
import {codexApproval} from './codex-approval.mjs';

export function codexAdapter(connect = codexTransport) {
  return {capabilities: {resume: true, folders: true, thinking: true, streaming: 'tokens', approvals: true},
    async *run({session, prompt, cwd, signal, whiteboard}) {
      const config = {'web_search': 'disabled', 'sandbox_workspace_write.network_access': false,
        'sandbox_workspace_write.writable_roots': session.folders.slice(1)};
      if (whiteboard) for (const [key, value] of Object.entries({...whiteboard.mcp, enabled: true, required: true, enabled_tools: whiteboard.tools.map(tool => tool.name)})) {
        config[`mcp_servers.hydra_whiteboard.${key}`] = value;
      }
      // Importing an attachment is already authorized by the board-scoped tool.
      // Keep confirmation policies for card edits, removals and other servers.
      if (whiteboard) config['mcp_servers.hydra_whiteboard.tools.import_whiteboard_file.approval_mode'] = 'approve';
      const client = await connect({signal, config});
      const items = new Map(), approvals = new Map();
      let candidate;
      try {
        await client.request('initialize', {clientInfo: {name: 'hydra', version: '0.0.0'}, capabilities: {experimentalApi: true}});
        client.notify('initialized');
        const options = {cwd, model: session.model || null, approvalPolicy: 'on-request', approvalsReviewer: 'user',
          sandbox: session.folders.length ? 'workspace-write' : 'read-only'};
        const {thread} = await client.request(session.resumeId ? 'thread/resume' : 'thread/start', {...options, ...(session.resumeId ? {threadId: session.resumeId} : {})});
        yield {type: 'resume', id: thread.id};
        const {turn} = await client.request('turn/start', {threadId: thread.id, summary: 'auto', input: [{type: 'text', text: whiteboard ? `${whiteboard.overview}\n\nUser message:\n${prompt}` : prompt}]});
        for await (const message of client.messages()) {
          signal.throwIfAborted();
          const {method, params = {}} = message;
          if (params.threadId && params.threadId !== thread.id) continue;
          if (params.turnId && params.turnId !== turn.id) continue;
          if (message.id !== undefined) {
            const approval = codexApproval(message, items.get(params.itemId));
            if (!approval) throw new Error(`Hydra cannot display this Codex request (${method}). Stop this turn and continue in the Codex CLI for this request, or update Hydra to support it.`);
            const id = `approval-${String(message.id)}`;
            approvals.set(message.id, id);
            const {response, ...payload} = approval;
            yield {type: 'approval', id, kind: 'approval', status: 'pending', text: approval.title, payload,
              respond: answers => client.respond(message.id, response(answers))};
          } else if (method === 'serverRequest/resolved') {
            const id = approvals.get(params.requestId);
            if (id) {yield {type: 'approval-resolved', id}; approvals.delete(params.requestId);}
          } else if (method === 'item/agentMessage/delta') {
            const previous = items.get(params.itemId);
            if (previous && previous.type !== 'agentMessage') continue;
            const item = {...previous, id: params.itemId, type: 'agentMessage', text: (previous?.text || '') + (params.delta || '')};
            items.set(item.id, item);
            yield {type: 'item', id: item.id, kind: item.phase === 'final_answer' ? 'answer' : 'commentary', text: item.text, status: 'running'};
          } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/summaryPartAdded') {
            const previous = items.get(params.itemId);
            if (previous && previous.type !== 'reasoning') continue;
            const index = params.summaryIndex;
            if (!Number.isInteger(index) || index < 0 || index > 10000) continue;
            const summary = [...(previous?.summary || [])];
            summary[index] = (summary[index] || '') + (method.endsWith('summaryTextDelta') ? params.delta || '' : '');
            const item = {...previous, id: params.itemId, type: 'reasoning', summary};
            items.set(item.id, item);
            yield {type: 'item', id: item.id, kind: 'thinking', text: summary.filter(Boolean).join('\n\n'), status: 'running'};
          } else if (method === 'item/started' || method === 'item/completed') {
            const item = params.item; items.set(item.id, item);
            if (item.type === 'userMessage') continue;
            let kind = 'tool', text = item.type;
            if (item.type === 'agentMessage') {kind = item.phase === 'final_answer' ? 'answer' : 'commentary'; text = item.text; if (method === 'item/completed') candidate = item;}
            else if (item.type === 'reasoning') {kind = 'thinking'; text = (item.summary || []).join('\n\n');}
            else if (item.type === 'commandExecution') text = `Command · ${item.command}`;
            else if (item.type === 'mcpToolCall') text = `${item.server} · ${item.tool}`;
            else if (item.type === 'fileChange') text = `Changed ${item.changes.length} files`;
            if (kind === 'tool') candidate = undefined;
            yield {type: 'item', id: item.id, kind, text: kind === 'tool' ? text.slice(0, 240) : text,
              status: item.status || (method === 'item/completed' ? 'completed' : 'running'), ...(kind === 'tool' ? {payload: item} : {})};
          } else if (method === 'turn/completed') {
            if (params.turn.id !== turn.id) continue;
            if (params.turn.status !== 'completed') throw new Error(params.turn.error?.message || `Codex turn ${params.turn.status}.`);
            yield {type: 'final', text: candidate?.text || '', itemId: candidate?.id || ''}; return;
          } else if (method === 'error' && !params.willRetry) throw new Error(params.error?.message || 'Codex failed.');
        }
      } finally {client.close();}
    }};
}
