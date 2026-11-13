// Tool work items carry a readable label plus optional detail lines so the
// conversation can group and describe calls without loading their payloads:
//
//   <label>
//   <verb>\t<target>[\t+<added> -<removed>]
//
// Verbs: read, list, search, edit, run, web, fetch, agent, plan, image.
// Items stored before details existed have only the label line.
const clip = (value, length = 200) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > length ? text.slice(0, length - 1) + '…' : text;
};
const lines = text => text ? String(text).split('\n').length : 0;
export function toolText(label, details = []) {
  return [clip(label, 240), ...details.slice(0, 24).map(([verb, target, stat]) =>
    [verb, clip(target), stat].filter(value => value !== undefined && value !== '').join('\t'))].join('\n');
}
export function diffStat(diff) {
  let added = 0, removed = 0;
  for (const line of String(diff || '').split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return `+${added} -${removed}`;
}

// Claude Code tools: the input names the file, pattern, command or page.
export function claudeToolText(name, input = {}) {
  const value = input && typeof input === 'object' ? input : {};
  const edits = Array.isArray(value.edits) ? value.edits : [];
  const details = {
    Read: () => [['read', value.file_path]],
    Write: () => [['edit', value.file_path, `+${lines(value.content)} -0`]],
    Edit: () => [['edit', value.file_path, `+${lines(value.new_string)} -${lines(value.old_string)}`]],
    MultiEdit: () => [['edit', value.file_path, `+${edits.reduce((sum, edit) => sum + lines(edit?.new_string), 0)} -${edits.reduce((sum, edit) => sum + lines(edit?.old_string), 0)}`]],
    NotebookEdit: () => [['edit', value.notebook_path]],
    Grep: () => [['search', value.pattern]],
    Glob: () => [['search', value.pattern]],
    LS: () => [['list', value.path]],
    Bash: () => [['run', value.command]],
    WebSearch: () => [['web', value.query]],
    WebFetch: () => [['fetch', value.url]],
    Task: () => [['agent', value.description]],
    Agent: () => [['agent', value.description]],
    TodoWrite: () => [['plan', Array.isArray(value.todos) ? `${value.todos.length} items` : '']],
  }[name];
  return toolText(name, (details?.() || []).filter(([, target]) => target));
}

// Codex app-server items: commands carry parsed actions (read/list/search),
// patches carry their changed paths and diffs.
export function codexToolText(item) {
  if (item.type === 'commandExecution') {
    const actions = Array.isArray(item.commandActions) ? item.commandActions : [];
    const exploring = actions.length && actions.every(action => action?.type && action.type !== 'unknown');
    return toolText(`Command · ${item.command}`, exploring ? actions.map(action =>
      action.type === 'read' ? ['read', action.path || action.name]
      : action.type === 'listFiles' ? ['list', action.path || '.']
      : ['search', action.query || action.command]) : []);
  }
  if (item.type === 'fileChange') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    return toolText(`Changed ${changes.length} files`, changes.map(change => {
      const kind = change?.kind?.type || change?.kind;
      const stat = kind === 'add' ? `+${lines(change.diff)} -0` : kind === 'delete' ? `+0 -${lines(change.diff)}` : diffStat(change?.diff);
      return ['edit', change?.path, stat];
    }));
  }
  if (item.type === 'mcpToolCall') return toolText(`${item.server} · ${item.tool}`);
  if (item.type === 'dynamicToolCall') return toolText([item.namespace, item.tool].filter(Boolean).join(' · ') || item.type);
  if (item.type === 'webSearch') return toolText('webSearch', [['web', item.query || item.action?.query]].filter(([, target]) => target));
  if (item.type === 'imageView') return toolText('imageView', [['image', item.path]].filter(([, target]) => target));
  return toolText(item.type);
}
