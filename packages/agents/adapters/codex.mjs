import {codexTransport} from './codex-transport.mjs';
import {codexSessions} from './codex-sessions.mjs';
import {autoReviewEvent} from './codex-auto-review.mjs';
import {codexApproval} from './codex-approval.mjs';
import {codexToolText} from './tool-text.mjs';
import {imageTypes} from './attachments.mjs';
import {inbox} from './inbox.mjs';
import {reviewReason} from './reviewed-tools.mjs';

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
    async *run({session, prompt, system = '', cwd, signal, whiteboard, integrations, checkpoint, attachments = []}) {
      const lease = await pool.acquire({session, cwd, signal, whiteboard, integrations, checkpoint, system});
      const {entry} = lease, client = entry.client;
      let completed = false;
      const items = new Map(), approvals = new Map();
      // The newest answer, and the newest message of any kind.
      let candidate, latest;
      // Codex marks messages commentary or final_answer, but some models leave
      // the phase empty. Treat those as a provisional answer until a tool
      // call follows, then relabel them as commentary.
      const provisional = new Map(), demoted = new Set();
      const messageKind = item => {
        if (item.phase) return item.phase === 'final_answer' ? 'answer' : 'commentary';
        if (demoted.has(item.id)) return 'commentary';
        provisional.set(item.id, item.text || ''); return 'answer';
      };
      function* demote() {
        for (const [id] of provisional) {demoted.add(id); yield {type: 'item', id, kind: 'commentary', text: items.get(id)?.text || '', status: 'completed'};}
        provisional.clear();
      }
      try {
        const options = {cwd, model: session.model || null, approvalPolicy: 'on-request', approvalsReviewer: session.approvalsReviewer === 'auto_review' && entry.autoReview ? 'auto_review' : 'user',
          sandbox: session.folders.length ? 'workspace-write' : 'read-only', ...(system ? {developerInstructions: system} : {})};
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
        const userInput = ({prompt, overview, attachments = []}) => [{type: 'text', text: overview ? `${overview}\n\nUser message:\n${prompt}` : prompt},
          ...attachments.filter(file => imageTypes.includes(file.mimeType)).map(file => ({type: 'localImage', path: file.path}))];
        const turnIds = new Set();
        let turnId, turnActive = false;
        async function startTurn(input) {
          const {turn} = await client.request('turn/start', {threadId: thread.id, summary: 'auto', ...(session.effort ? {effort: session.effort} : {}), input});
          turnId = turn.id; turnIds.add(turnId); turnActive = true;
        }
        await startTurn(userInput({prompt, overview: whiteboard?.overview, attachments}));
        // Subagents run as threads of this same process and may outlive the turn
        // that started them. Ending the run would close their tools and approvals,
        // so it lasts until they finish. Codex keeps their reports for its next turn.
        const subagents = entry.subagents ||= new Set(), runningThreads = new Set(), announced = new Set();
        const background = () => [...runningThreads].some(id => subagents.has(id));
        // The user can send a follow-up while the foreground waits for subagents,
        // inside a turn (its wait tool) or after one.
        const followUps = inbox(); let undelivered = [], waitCall = '', waiting = false, ended = false;
        const followUp = value => {
          if (ended) return false;
          value.message.catch(() => {}); followUps.push(value); return true;
        };
        function trackSubagents(item) {
          const ids = item.type === 'subAgentActivity' ? [item.agentThreadId] : item.type === 'collabAgentToolCall' ? item.receiverThreadIds || [] : [];
          for (const id of ids) if (id && id !== thread.id) subagents.add(id);
          if (item.type === 'subAgentActivity' && item.kind === 'started' && !announced.has(item.id)) {announced.add(item.id); runningThreads.add(item.agentThreadId);}
        }
        function* updateWaiting() {
          const next = !followUps.size && !undelivered.length && !integrations?.restartRequested && (turnActive ? !!waitCall : background());
          if (next === waiting) return;
          waiting = next;
          const reply = candidate || latest;
          yield waiting ? {type: 'waiting', text: reply?.text || '', itemId: reply?.id || '', followUp} : {type: 'busy'};
        }
        for await (const {message, value: sent} of followUps.merge(client.messages())) {
          signal.throwIfAborted();
          if (sent) {
            const input = userInput(await sent.message);
            // What follows belongs to the new message; keep the earlier answer.
            candidate = latest = undefined; provisional.clear(); waiting = false;
            if (!turnActive) await startTurn(input);
            // The turn may have ended meanwhile, or not accept input; send it next.
            else await client.request('turn/steer', {threadId: thread.id, expectedTurnId: turnId, input}).catch(error => {
              if (client.healthy === false) throw error;
              undelivered.push(...input);
            });
            continue;
          }
          const {method, params = {}} = message;
          if (params.threadId && params.threadId !== thread.id) {
            if (method === 'turn/started') runningThreads.add(params.threadId);
            if (method === 'turn/completed' || method === 'thread/closed') runningThreads.delete(params.threadId);
            // Requests need an answer whichever thread asks, or it waits forever.
            const shown = message.id !== undefined || method === 'serverRequest/resolved'
              || (subagents.has(params.threadId) && ['item/started', 'item/completed', 'item/autoApprovalReview/started', 'item/autoApprovalReview/completed', 'turn/completed', 'thread/closed'].includes(method));
            if (!shown) continue;
          } else if (params.turnId && !turnIds.has(params.turnId)) continue;
          const subagent = !!params.threadId && params.threadId !== thread.id;
          if (message.id !== undefined) {
            const approval = codexApproval(message, items.get(params.itemId), reviewReason(integrations?.tools.find(tool => params.serverName === 'hydra_integrations' && params.message?.includes(`"${tool.name}"`))));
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
          } else if (subagent && method.startsWith('item/')) {
            // Show what subagents do; their messages are never the thread's answer.
            const {item} = params;
            trackSubagents(item);
            if (['userMessage', 'reasoning'].includes(item.type)) continue;
            if (item.type === 'agentMessage') {
              if (method === 'item/completed' && item.text) yield {type: 'item', id: item.id, kind: 'commentary', text: item.text, status: 'completed'};
              continue;
            }
            items.set(item.id, item);
            yield {type: 'item', id: item.id, kind: 'tool', text: codexToolText(item), status: item.status || (method === 'item/completed' ? 'completed' : 'running'), payload: item};
          } else if (method === 'item/agentMessage/delta') {
            const previous = items.get(params.itemId);
            if (previous && previous.type !== 'agentMessage') continue;
            const item = {...previous, id: params.itemId, type: 'agentMessage', text: (previous?.text || '') + (params.delta || '')};
            items.set(item.id, item);
            yield {type: 'item', id: item.id, kind: messageKind(item), text: item.text, status: 'running'};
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
            trackSubagents(item);
            if (item.type === 'collabAgentToolCall' && item.tool === 'wait') {
              if (method === 'item/started') waitCall = item.id; else if (waitCall === item.id) waitCall = '';
            }
            if (item.type === 'userMessage') continue;
            let kind = 'tool', text = item.type;
            if (item.type === 'agentMessage') {kind = messageKind(item); text = item.text; if (method === 'item/completed') candidate = latest = item;}
            else if (item.type === 'reasoning') {kind = 'thinking'; text = (item.summary || []).join('\n\n');}
            else text = codexToolText(item);
            // A subagent finishing is not something the foreground did after its answer.
            const report = item.type === 'subAgentActivity' && item.kind === 'completed';
            if (kind === 'tool' && !report) {candidate = undefined; yield* demote();}
            yield {type: 'item', id: item.id, kind, text,
              status: item.status || (report || method === 'item/completed' ? 'completed' : 'running'), ...(kind === 'tool' ? {payload: item} : {})};
          } else if (method === 'turn/completed' && !subagent) {
            if (params.turn.id !== turnId) continue;
            if (params.turn.status !== 'completed') {
              await lease.preferHttp(params.turn.error);
              throw new Error(params.turn.error?.message || `Codex turn ${params.turn.status}.`);
            }
            turnActive = false; waitCall = '';
            if (undelivered.length) {
              // This answer came before the follow-up was read.
              if (candidate) yield {type: 'item', id: candidate.id, kind: 'commentary', text: candidate.text, status: 'completed'};
              candidate = latest = undefined; provisional.clear();
              const input = undelivered; undelivered = []; await startTurn(input);
            }
          } else if (method === 'error') {
            await lease.preferHttp(params.error);
            if (!params.willRetry) throw new Error(params.error?.message || 'Codex failed.');
            yield {type: 'item', id: 'transport-recovery', kind: 'commentary', status: 'running', text: 'Connection interrupted. Codex is reconnecting; you can stop this turn.'};
          }
          if (!turnActive && !followUps.size && !background()) {
            completed = ended = true;
            yield {type: 'final', text: candidate?.text || '', itemId: candidate?.id || ''}; return;
          }
          yield* updateWaiting();
        }
      } finally {await lease.release(completed && !integrations?.restartRequested);}
    }};
}
