import {codexTransport} from './codex-transport.mjs';
import {codexSessions} from './codex-sessions.mjs';
import {autoReviewEvent} from './codex-auto-review.mjs';
import {codexApproval} from './codex-approval.mjs';

export function codexAdapter(connect = codexTransport, options) {
  const pool = codexSessions(connect, options);
  return {capabilities: {resume: true, folders: true, thinking: true, streaming: 'tokens', approvals: true},
    close: () => pool.close(),
    async duplicate({session, checkpoint}) {
      if (!session.resumeId) throw new Error('Codex session has no saved history to duplicate.');
      const client = await connect({signal: new AbortController().signal});
      try {
        await client.request('initialize', {clientInfo: {name: 'hydra', version: '0.0.0'}, capabilities: {experimentalApi: true}});
        client.notify('initialized');
        const {thread} = await client.request('thread/fork', {threadId: session.resumeId, excludeTurns: true});
        if (!thread?.id || thread.id === session.resumeId) throw new Error('Codex did not create an independent session.');
        return {resumeId: thread.id, checkpoint: structuredClone(checkpoint)};
      } finally {await client.close();}
    },
    async *run({session, prompt, cwd, signal, whiteboard, integrations, checkpoint}) {
      const lease = await pool.acquire({session, cwd, signal, whiteboard, integrations, checkpoint});
      const {entry} = lease, client = entry.client;
      let completed = false;
      const items = new Map(), approvals = new Map();
      let candidate;
      try {
        const options = {cwd, model: session.model || null, approvalPolicy: 'on-request', approvalsReviewer: session.approvalsReviewer === 'auto_review' && entry.autoReview ? 'auto_review' : 'user',
          sandbox: session.folders.length ? 'workspace-write' : 'read-only'};
        if (session.approvalsReviewer === 'auto_review' && !entry.autoReview) {
          yield {type: 'item', id: 'auto-review-unavailable', kind: 'commentary', status: 'completed',
            text: 'Automatic review is unavailable in this Codex runtime. Using manual approvals for this turn. Use Codex 0.160.1 or newer with automatic review enabled.'};
        }
        if (!entry.thread) {
          const result = await client.request(session.resumeId ? 'thread/resume' : 'thread/start', {...options, ...entry.threadOptions, ...(session.resumeId ? {threadId: session.resumeId, excludeTurns: true} : {})});
          entry.thread = result.thread;
        }
        const thread = entry.thread;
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
          } else if (method === 'item/autoApprovalReview/started' || method === 'item/autoApprovalReview/completed') {
            yield autoReviewEvent(params);
          } else if (method === 'guardian/warning') {
            yield {type: 'item', id: 'auto-review-warning', kind: 'commentary', status: 'completed', text: params.message || 'Automatic review stopped further approval attempts.'};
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
            if (params.turn.status !== 'completed') {
              await lease.preferHttp(params.turn.error);
              throw new Error(params.turn.error?.message || `Codex turn ${params.turn.status}.`);
            }
            completed = true;
            yield {type: 'final', text: candidate?.text || '', itemId: candidate?.id || ''}; return;
          } else if (method === 'error') {
            await lease.preferHttp(params.error);
            if (!params.willRetry) throw new Error(params.error?.message || 'Codex failed.');
            yield {type: 'item', id: 'transport-recovery', kind: 'commentary', status: 'running', text: 'Connection interrupted. Codex is reconnecting; you can stop this turn.'};
          }
        }
      } finally {await lease.release(completed && !integrations?.restartRequested);}
    }};
}
