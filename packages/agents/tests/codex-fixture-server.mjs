// Adapt the existing deterministic exec fixtures to the app-server wire protocol.
// This is test-only; production talks directly to the installed app-server.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
export async function fixtureServer() {
  const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
  let awaiting, child, developer, threadId = 'fixture-thread', counter = 0;
  const children = new Set(), batch = new Map(), scripted = new Map();
  let accepted = 0, denied = 0;
  function batchRequest(index) {
    const id = `batch-${index}`; batch.set(id, index);
    emit({id, method: 'mcpServer/elicitation/request', params: {threadId, turnId: awaiting, serverName: 'hydra_whiteboard', mode: 'form',
      message: `Remove numbering from card ${index + 1}?`, requestedSchema: {type: 'object', properties: {}},
      _meta: {codex_approval_kind: 'mcp_tool_call', tool_params: {card: `Card ${index + 1}`, content: `Planning note ${index + 1}`}}}});
  }
  process.on('SIGTERM', () => {for (const child of children) child.kill(); process.exit(0);});
  for await (const line of createInterface({input: process.stdin})) {
    const request = JSON.parse(line);
    // A scripted turn asked for approval ({approval}); hand it the decision in a file.
    if (!request.method && scripted.has(request.id)) {
      const file = scripted.get(request.id); scripted.delete(request.id);
      emit({method: 'serverRequest/resolved', params: {threadId, requestId: request.id}});
      await (await import('node:fs/promises')).writeFile(file, request.result.action);
      continue;
    }
    if (!request.method && batch.has(request.id)) {
      batch.delete(request.id); request.result.action === 'accept' ? accepted++ : denied++;
      emit({method: 'serverRequest/resolved', params: {threadId, requestId: request.id}});
      if (accepted + denied === 1) batchRequest(10);
      if (!batch.size) {
        emit({method: 'item/completed', params: {threadId, turnId: awaiting, item: {id: 'answer', type: 'agentMessage', text: `${accepted} approved, ${denied} denied.`}}});
        emit({method: 'turn/completed', params: {threadId, turn: {id: awaiting, status: 'completed'}}});
      }
      continue;
    }
    if (awaiting && request.id === 'approval-request'  && !request.method) {
      const answer = request.result.action ? (request.result.action === 'accept' ? 'Accept' : 'Decline') : request.result.answers.edit_cards.answers[0];
      emit({method: 'serverRequest/resolved', params: {threadId, requestId: request.id}});
      emit({method: 'item/completed', params: {threadId, turnId: awaiting, item: {id: 'answer', type: 'agentMessage', text: answer === 'Accept' ? 'Approved: ten cards updated.' : 'Declined: all ten cards unchanged.'}}});
      emit({method: 'turn/completed', params: {threadId, turn: {id: awaiting, status: 'completed'}}});
      awaiting = undefined; continue;
    }
    if (request.id === undefined || !request.method) continue;
    let result = {};
    if (request.method === 'initialize') result = {userAgent: 'codex_cli_rs/0.160.1'};
    if (request.method === 'account/read') result = {account: {type: 'chatgpt'}};
    if (request.method === 'model/list') result = {data: [{model: 'fixture-model', displayName: 'Test model', isDefault: true, defaultReasoningEffort: 'medium',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'].map(reasoningEffort => ({reasoningEffort, description: `${reasoningEffort} reasoning`}))}], nextCursor: null};
    // Hydra guidance arrives as the thread's developer instructions (a system prompt).
    if (request.method.startsWith('thread/')) {threadId = request.params.threadId || threadId; developer = request.params.developerInstructions ?? developer; result = {thread: {id: threadId}};}
    if (request.method === 'turn/start') {
      const turnId = `turn-${++counter}`; result = {turn: {id: turnId}};
      if (process.env.HYDRA_AGENT_FIXTURE) await (await import('node:fs/promises')).appendFile(process.env.HYDRA_AGENT_FIXTURE + '/turn-efforts.jsonl', JSON.stringify(request.params.effort ?? null) + '\n');
      if (process.env.HYDRA_AGENT_ATTACHMENT_TEST) {
        // Record exactly what Codex received, then answer immediately.
        const {appendFile} = await import('node:fs/promises');
        await appendFile(process.env.HYDRA_AGENT_FIXTURE + '/attachment-inputs.jsonl', JSON.stringify(request.params.input) + '\n');
        const images = request.params.input.filter(input => input.type === 'localImage').length;
        emit({id: request.id, result});
        emit({method: 'item/completed', params: {threadId, turnId, item: {id: `answer-${counter}`, type: 'agentMessage', phase: 'final_answer',
          text: images ? `I can see ${images === 1 ? 'the photo' : `${images} photos`}. The heather grey tee has a boxy, cropped fit, so it pairs well with high-rise trousers or a longer overshirt.` : 'Thanks, I have the files.'}}});
        emit({method: 'turn/completed', params: {threadId, turn: {id: turnId, status: 'completed'}}});
        continue;
      }
      if (process.env.HYDRA_AGENT_APPROVAL_TEST) {
        awaiting = turnId;
        emit({id: request.id, result});
        if (process.env.HYDRA_AGENT_APPROVAL_TEST === 'auto') {
          const action = {type: 'command', command: 'curl -L --max-time 25 -s https://stores.jcrew.com/us/ny/new-york/91-fifth-avenue -o /tmp/jcrew-nyc.html', cwd: '/tmp', source: 'agent'};
          const reviewId = `review-${counter}`;
          emit({method: 'item/autoApprovalReview/started', params: {threadId, turnId, reviewId, action, startedAtMs: 1, review: {status: 'inProgress'}}});
          const {access} = await import('node:fs/promises');
          const timer = setInterval(async () => {
            if (!await access(process.env.HYDRA_AGENT_FIXTURE + '/review-release').then(() => true, () => false)) return;
            clearInterval(timer);
            for (const [id, status, rationale, riskLevel] of [
              [reviewId, 'approved', 'Public store lookup with a bounded local output; consistent with the user’s request.', 'low'],
              ['denied', 'denied', 'Sending private credentials to an unrelated destination is prohibited.', 'critical'],
              ['timeout', 'timedOut', 'The reviewer timed out. The action did not run.', null],
            ]) emit({method: 'item/autoApprovalReview/completed', params: {threadId, turnId, reviewId: id, action: id === reviewId ? action : {type: 'command', command: id === 'denied' ? 'Upload private credentials' : 'Another store lookup', cwd: '/tmp', source: 'agent'}, startedAtMs: 1, completedAtMs: 2, decisionSource: 'agent', review: {status, rationale, riskLevel, userAuthorization: 'high'}}});
            emit({method: 'item/completed', params: {threadId, turnId, item: {id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'The public store lookup was approved. The unsafe action was denied, and the timed-out action did not run.'}}});
            emit({method: 'turn/completed', params: {threadId, turn: {id: turnId, status: 'completed'}}});
          }, 30);
          continue;
        }
        if (process.env.HYDRA_AGENT_APPROVAL_TEST === 'preview') {
          const overview = JSON.parse(request.params.input[0].text.split('\n\nUser message:\n')[0].split('\n').at(-1));
          const note = overview.cards.find(card => card.kind === 'markdown');
          emit({id: 'approval-request', method: 'mcpServer/elicitation/request', params: {threadId, turnId, serverName: 'hydra_whiteboard', mode: 'form',
            message: 'Allow tool "update_whiteboard_card"?', requestedSchema: {type: 'object', properties: {}},
            _meta: {codex_approval_kind: 'mcp_tool_call', tool_params: {id: note.id, patch: {content: 'Homepage goals\n\nLaunch on Friday.\n\nClear product headline. One primary action.'}}}}});
          continue;
        }
        if (process.env.HYDRA_AGENT_APPROVAL_TEST === 'batch') {for (let i = 0; i < 10; i++) batchRequest(i); continue;}
        if (!request.params.input[0].text.includes('Try') && !request.params.input[0].text.includes('One more')) {
          emit({id: 'approval-request', method: 'mcpServer/elicitation/request', params: {threadId, turnId, serverName: 'hydra_whiteboard', mode: 'form', message: 'Allow the hydra_whiteboard MCP server to run tool \"update_whiteboard_card\"?', requestedSchema: {type: 'object', properties: {}}, _meta: {codex_approval_kind: 'mcp_tool_call', tool_params: {id: 'fixture-card-1', patch: {content: 'Card 1'}}}}});
          continue;
        }
        emit({id: 'approval-request', method: 'item/tool/requestUserInput', params: {threadId, turnId, itemId: 'edit', questions: [{
          id: 'edit_cards', header: 'Whiteboard edit', question: 'Allow hydra_whiteboard to remove the numbers from these 10 cards?',
          options: [{label: 'Accept', description: 'Update the selected card content.'}, {label: 'Decline', description: 'Leave the cards unchanged.'}, {label: 'Cancel', description: 'Cancel this tool request.'}],
        }]}});
        continue;
      }
      const args = process.argv.slice(2).filter(arg => arg !== 'app-server');
      child = spawn(process.execPath, [process.argv[1], ...args], {stdio: ['pipe', 'pipe', 'inherit']}); children.add(child);
      child.once('exit', () => children.delete(child));
      // Scripted turns see the system prompt ahead of the user's message, as a model would.
      child.stdin.end([developer, request.params.input[0].text].filter(Boolean).join('\n\n'));
      createInterface({input: child.stdout}).on('line', line => {
        const event = JSON.parse(line);
        if (event.method) {emit({method:event.method, params:{threadId,turnId,...event.params}}); return;}
        if (event.approval) {
          const {id, server, tool, args, file} = event.approval; scripted.set(id, file);
          emit({id, method: 'mcpServer/elicitation/request', params: {threadId, turnId, serverName: server, mode: 'form', message: `Allow the ${server} MCP server to run tool "${tool}"?`,
            requestedSchema: {type: 'object', properties: {}}, _meta: {codex_approval_kind: 'mcp_tool_call', tool_params: args}}});
          return;
        }
        if (event.item) {
          const item = {...event.item, type: {agent_message: 'agentMessage', command_execution: 'commandExecution', mcp_tool_call: 'mcpToolCall', file_change: 'fileChange'}[event.item.type] || event.item.type};
          if (item.type === 'reasoning') item.summary = [item.text];
          emit({method: event.type === 'item.started' ? 'item/started' : 'item/completed', params: {threadId, turnId, item}});
        }
        if (event.type === 'turn.completed') emit({method: 'turn/completed', params: {threadId, turn: {id: turnId, status: 'completed'}}});
      });
    }
    emit({id: request.id, result});
  }
  for (const child of children) child.kill();
}
