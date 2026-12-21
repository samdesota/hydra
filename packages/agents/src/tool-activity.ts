import type {Work} from './types';

// Tool text is a label line, optionally followed by `verb\ttarget[\t+a -d]`
// detail lines (see adapters/tool-text.mjs). Older items have only the label.
export type Category = 'explore' | 'edit' | 'run' | 'web' | 'fetch' | 'board-read' | 'board-edit' | 'agent' | 'plan' | 'image' | 'other';
type Detail = {verb: string; target: string; added: number; removed: number};
export type Call = {item: Work; category: Category; label: string; details: Detail[]};

const activities: [RegExp, Category][] = [
  [/^(web_?search|web_run)$/i, 'web'],
  [/^(web_?fetch)$/i, 'fetch'],
  [/^(read_whiteboard|read_whiteboard_card|read_whiteboard_conversation|read_whiteboard_browser_page|view_whiteboard_image)$/i, 'board-read'],
  [/^((create|update|delete)_whiteboard_card|add_whiteboard_markdown_image)$/i, 'board-edit'],
  [/^(read|read_file|readfile|glob|grep|ls|search_files|list_files|list_directory)$/i, 'explore'],
  [/^(edit|write|multiedit|notebookedit|write_file|edit_file|apply_patch|fileChange)$/i, 'edit'],
  [/^(bash|shell|exec_command|write_stdin|commandExecution)$/i, 'run'],
  [/^(agent|task|spawn_agent|send_message|wait_agent|collabAgentToolCall|subAgentActivity)$/i, 'agent'],
  [/^(todowrite|todoread|update_plan|plan)$/i, 'plan'],
  [/^(view_image|image|imageView)$/i, 'image'],
];
const verbCategory: Record<string, Category> = {read: 'explore', list: 'explore', search: 'explore', edit: 'edit', run: 'run', web: 'web', fetch: 'fetch', agent: 'agent', plan: 'plan', image: 'image'};
const toolName = (label: string) => label.split(' · ').at(-1)!.split(/__|\./).at(-1)!;
const readable = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim() || 'tool';
const basename = (target: string) => /^[\w.-]*\//.test(target) || target.startsWith('/') ? target.split('/').filter(Boolean).at(-1) || target : target;

export function describeTool(item: Work): Call {
  const [label, ...rest] = item.text.split('\n');
  const details = rest.map(line => {
    const [verb, target = '', stat = ''] = line.split('\t');
    const [, added = '0', removed = '0'] = /^\+(\d+) -(\d+)$/.exec(stat) || [];
    return {verb, target, added: Number(added), removed: Number(removed)};
  }).filter(detail => verbCategory[detail.verb]);
  let category: Category = 'other';
  if (details.length) {
    const kinds = new Set(details.map(detail => verbCategory[detail.verb]));
    category = kinds.size === 1 ? [...kinds][0] : 'other';
  } else if (label.startsWith('Command · ')) category = 'run';
  else if (/^Changed \d+ files$/.test(label)) category = 'edit';
  else category = activities.find(([pattern]) => pattern.test(toolName(label)))?.[1] || 'other';
  return {item, category, label, details};
}

export function toolState(status: string, turnRunning: boolean) {
  const normalized = status.replace(/[_ -]/g, '').toLowerCase();
  if (['failed', 'error'].includes(normalized)) return 'failed';
  if (['interrupted', 'cancelled', 'canceled', 'declined', 'stopped'].includes(normalized)) return 'stopped';
  if (['running', 'inprogress', 'pending', 'started'].includes(normalized)) return turnRunning ? 'active' : 'stopped';
  if (['completed', 'complete', 'success', 'succeeded'].includes(normalized)) return 'complete';
  return 'unknown';
}

// What a call touched, for chips and the expanded row.
export function callTargets(call: Call) {
  if (call.details.length) return call.details.map(detail => detail.verb === 'search' || detail.verb === 'run' || detail.verb === 'web' || detail.verb === 'fetch' || detail.verb === 'agent' || detail.verb === 'plan' ? detail.target : basename(detail.target));
  if (call.label.startsWith('Command · ')) return [call.label.slice('Command · '.length)];
  return [];
}
export function diffStat(calls: Call[]) {
  const edits = calls.flatMap(call => call.details).filter(detail => detail.verb === 'edit');
  return edits.length ? {added: edits.reduce((sum, edit) => sum + edit.added, 0), removed: edits.reduce((sum, edit) => sum + edit.removed, 0)} : undefined;
}

// One phrase per kind of activity, counted, in order of first appearance:
// "Read 3 files, searched for 2 patterns, ran a command". The kind that is
// still running reads in the present tense.
const plural = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`;
export function activitySummary(calls: Call[], turnRunning: boolean) {
  type Part = {key: string; done: string; doing: string; active: boolean};
  const parts = new Map<string, Part & {count: number; names: Set<string>}>();
  const add = (key: string, active: boolean, phrase: (count: number, names: Set<string>) => [string, string], name = '') => {
    const part = parts.get(key) || {key, done: '', doing: '', active: false, count: 0, names: new Set<string>()};
    part.count++; if (name) part.names.add(name);
    part.active ||= active;
    [part.done, part.doing] = phrase(part.count, part.names);
    parts.set(key, part);
  };
  const detail = (verb: string, target: string, active: boolean, call: Call) => {
    if (verb === 'read') add('read', active, (count, names) => [`read ${plural(names.size || count, 'file')}`, `reading ${plural(names.size || count, 'file')}`], target);
    else if (verb === 'search') add('search', active, count => [`searched for ${plural(count, 'pattern')}`, `searching for ${plural(count, 'pattern')}`]);
    else if (verb === 'list') add('list', active, count => [`listed ${plural(count, 'folder')}`, `listing ${plural(count, 'folder')}`]);
    else if (verb === 'edit') add('edit', active, (count, names) => [`edited ${plural(names.size || count, 'file')}`, `editing ${plural(names.size || count, 'file')}`], target);
    else if (verb === 'run') add('run', active, count => [count === 1 ? 'ran a command' : `ran ${count} commands`, count === 1 ? 'running a command' : `running ${count} commands`]);
    else add(call.category, active, phrases(call.category, call.label));
  };
  for (const call of calls) {
    const active = toolState(call.item.status, turnRunning) === 'active';
    const name = toolName(call.label).toLowerCase();
    if (call.details.length) for (const item of call.details) detail(item.verb, item.target, active, call);
    else if (call.category === 'explore') detail(/grep|glob|search/.test(name) ? 'search' : /^ls$|list/.test(name) ? 'list' : 'read', '', active, call);
    else if (call.category === 'run') detail('run', '', active, call);
    else add(call.category === 'other' ? 'other:' + name : call.category, active, phrases(call.category, call.label));
  }
  const text = [...parts.values()].map(part => part.active ? part.doing : part.done).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
function phrases(category: Category, label: string): (count: number) => [string, string] {
  return count => {
    switch (category) {
      case 'explore': return [`read ${plural(count, 'file')}`, `reading ${plural(count, 'file')}`];
      case 'edit': return [`edited ${plural(count, 'file')}`, `editing ${plural(count, 'file')}`];
      case 'run': return [count === 1 ? 'ran a command' : `ran ${count} commands`, count === 1 ? 'running a command' : `running ${count} commands`];
      case 'web': return ['searched the web', 'searching the web'];
      case 'fetch': return [`read ${plural(count, 'web page')}`, `reading ${plural(count, 'web page')}`];
      case 'board-read': return ['read the board', 'reading the board'];
      case 'board-edit': return ['edited the board', 'editing the board'];
      case 'agent': return ['worked with agents', 'working with agents'];
      case 'plan': return ['updated the plan', 'updating the plan'];
      case 'image': return [count === 1 ? 'viewed an image' : `viewed ${count} images`, 'viewing images'];
      default: return [`used ${readable(toolName(label))}`, `using ${readable(toolName(label))}`];
    }
  };
}
// The heading for one call when its step is expanded.
export function callLabel(call: Call, turnRunning: boolean) {
  return activitySummary([call], turnRunning);
}

// A step is one piece of thinking plus the tool calls it led to.
//  - Empty or redacted thinking adds nothing and never splits a step.
//  - Consecutive thinking with no calls between merges into one step.
//  - Commentary, automatic reviews and other visible items end the step.
//  - Adjacent steps that only read, search or list merge, so short
//    think-then-read loops become one "Read 6 files, …" step.
// Step ids come from their first item, so open steps stay open as work streams.
export type Step = {type: 'step'; id: string; parts: Work[]; thoughts: Work[]; calls: Call[]};
export type Entry = Step | {type: 'item'; id: string; item: Work};
export function timeline(work: Work[]): Entry[] {
  const entries: Entry[] = [];
  let step: Step | undefined;
  const open = (item: Work) => {step = {type: 'step', id: item.id, parts: [], thoughts: [], calls: []}; entries.push(step); return step;};
  for (const item of work) {
    if (item.kind === 'thinking') {
      if (!item.text.trim()) continue;
      const current = step && !step.calls.length ? step : open(item);
      current.thoughts.push(item); current.parts.push(item);
    } else if (item.kind === 'tool') {
      const current = step || open(item);
      current.calls.push(describeTool(item)); current.parts.push(item);
    } else {
      step = undefined;
      entries.push({type: 'item', id: item.id, item});
    }
  }
  const exploring = (entry: Entry) => entry.type === 'step' && entry.calls.length > 0 && entry.calls.every(call => call.category === 'explore');
  return entries.reduce<Entry[]>((merged, entry) => {
    const previous = merged.at(-1);
    if (previous?.type === 'step' && entry.type === 'step' && exploring(previous) && exploring(entry)) {
      merged[merged.length - 1] = {...previous, parts: [...previous.parts, ...entry.parts], thoughts: [...previous.thoughts, ...entry.thoughts], calls: [...previous.calls, ...entry.calls]};
    } else merged.push(entry);
    return merged;
  }, []);
}

// Codex summaries open with a bold heading; Claude thinking is prose, so its
// first sentence stands in. Steps show their most recent heading.
const plain = (text: string) => text.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
export function thoughtTitle(text: string) {
  const headings = [...text.matchAll(/(?:^|\n)\s*\*\*(.+?)\*\*\s*(?:\n|$)/g)].map(match => plain(match[1])).filter(Boolean);
  if (headings.length) return headings.at(-1)!;
  const first = plain(text).split(/(?<=[.!?])\s/)[0] || '';
  return first.length > 90 ? first.slice(0, 89).trimEnd() + '…' : first;
}
export function stepTitle(step: Step) {
  for (const thought of [...step.thoughts].reverse()) {
    const title = thoughtTitle(thought.text);
    if (title) return title;
  }
  return '';
}
// Thinking text without its leading heading, which the step already shows.
// A single sentence that is already the title has no body.
export function thoughtBody(text: string) {
  const body = text.replace(/^\s*\*\*(.+?)\*\*\s*(?:\n+|$)/, '').trim();
  if (body !== text.trim()) return body;
  // Prose thinking: its first sentence is the title, so the body starts after it.
  const first = /^\s*[^\n]*?[.!?](?=\s|$)/.exec(body)?.[0] || '';
  return first && plain(first) === thoughtTitle(text) ? body.slice(first.length).trim() : body;
}
