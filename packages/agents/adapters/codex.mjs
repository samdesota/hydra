// Codex SDK exposes item snapshots, not token deltas or interactive approvals.
// Only turn.completed promotes the last response to the durable final answer.
export function codexAdapter(createClient) {
  return {capabilities: {resume: true, folders: true, thinking: true, streaming: 'items', approvals: false},
    async *run({session, prompt, cwd, signal, whiteboard}) {
      const client = await createClient(whiteboard ? {config: {mcp_servers: {hydra_whiteboard: {...whiteboard.mcp, enabled: true, required: true, enabled_tools: whiteboard.tools.map(tool => tool.name)}}}} : {});
      const options = {workingDirectory: cwd, additionalDirectories: session.folders.slice(1),
        model: session.model || undefined, skipGitRepoCheck: true,
        sandboxMode: session.folders.length ? 'workspace-write' : 'read-only',
        approvalPolicy: 'never', networkAccessEnabled: false, webSearchMode: 'disabled'};
      const thread = session.resumeId ? client.resumeThread(session.resumeId, options) : client.startThread(options);
      const {events} = await thread.runStreamed(whiteboard ? `${whiteboard.overview}\n\nUser message:\n${prompt}` : prompt, {signal});
      let candidate;
      for await (const event of events) {
        if (event.type === 'thread.started') yield {type: 'resume', id: event.thread_id};
        if (event.type === 'error' || event.type === 'turn.failed') throw new Error(event.message || event.error?.message || 'Codex failed.');
        if (event.item) {
          const item = event.item;
          let kind = 'tool', text = item.type.replaceAll('_', ' ');
          if (item.type === 'agent_message') {kind = 'commentary'; text = item.text; candidate = item;}
          else if (item.type === 'reasoning') {kind = 'thinking'; text = item.text;}
          else if (item.type === 'error') {kind = 'error'; text = item.message;}
          else if (item.type === 'command_execution') text = item.command;
          else if (item.type === 'mcp_tool_call') text = `${item.server} · ${item.tool}`;
          else if (item.type === 'web_search') text = `Search · ${item.query}`;
          else if (item.type === 'file_change') text = `Changed ${item.changes.length} file${item.changes.length === 1 ? '' : 's'}`;
          if (kind === 'tool') candidate = undefined;
          yield {type: 'item', id: item.id, kind, text: kind === 'tool' ? text.slice(0, 240) : text,
            status: item.status || (event.type === 'item.completed' ? 'completed' : 'running'),
            ...(kind === 'tool' ? {payload: item} : {})};
        }
        if (event.type === 'turn.completed') {
          yield {type: 'final', text: candidate?.text || '', itemId: candidate?.id || ''};
        }
      }
    }};
}
