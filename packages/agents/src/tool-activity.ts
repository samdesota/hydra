import type {Work} from './types';

const activities: [RegExp, string, string][] = [
  [/^(web_?search|web_run)$/i, 'Searching the web', 'Searched the web'],
  [/^(web_?fetch)$/i, 'Reading web pages', 'Read web pages'],
  [/^(read_whiteboard|read_whiteboard_card|view_whiteboard_image)$/i, 'Reading the board', 'Read the board'],
  [/^((create|update|delete)_whiteboard_card|add_whiteboard_markdown_image)$/i, 'Editing the board', 'Edited the board'],
  [/^(read|read_file|readfile)$/i, 'Reading files', 'Read files'],
  [/^(glob|grep|search_files|list_files|list_directory)$/i, 'Searching files', 'Searched files'],
  [/^(edit|write|multiedit|notebookedit|write_file|edit_file|apply_patch|fileChange)$/i, 'Editing files', 'Edited files'],
  [/^(bash|shell|exec_command|write_stdin|commandExecution)$/i, 'Running a command', 'Ran a command'],
  [/^(agent|task|spawn_agent|send_message|wait_agent)$/i, 'Working with agents', 'Worked with agents'],
  [/^(todowrite|todoread|update_plan)$/i, 'Updating the plan', 'Updated the plan'],
  [/^(view_image|image)$/i, 'Viewing images', 'Viewed images'],
];
export function activityLabel(text: string, active: boolean) {
  if (text.startsWith('Command · ')) return active ? 'Running a command' : 'Ran a command';
  if (/^Changed \d+ files$/.test(text)) return active ? 'Editing files' : 'Edited files';
  const name = text.split(' · ').at(-1)!.split(/__|\./).at(-1)!;
  const match = activities.find(([pattern]) => pattern.test(name));
  if (match) return match[active ? 1 : 2];
  const readable = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim() || 'tool';
  return `${active ? 'Using' : 'Used'} ${readable}`;
}
export function toolState(status: string, turnRunning: boolean) {
  const normalized = status.replace(/[_ -]/g, '').toLowerCase();
  if (['failed', 'error'].includes(normalized)) return 'failed';
  if (['interrupted', 'cancelled', 'canceled', 'declined', 'stopped'].includes(normalized)) return 'stopped';
  if (['running', 'inprogress', 'pending', 'started'].includes(normalized)) return turnRunning ? 'active' : 'stopped';
  if (['completed', 'complete', 'success', 'succeeded'].includes(normalized)) return 'complete';
  return 'unknown';
}
// IDs, rather than freshly allocated group objects, keep disclosures mounted
// when a streamed item updates or another call is appended to the group.
export function timelineGroups(work: Work[]) {
  const groups: {id: string; items: Work[]}[] = [];
  for (const item of work) {
    const previous = groups.at(-1);
    if (item.kind === 'tool' && previous?.items[0].kind === 'tool') previous.items.push(item);
    else groups.push({id: item.id, items: [item]});
  }
  return groups;
}
export function groupLabel(items: Work[], turnRunning: boolean) {
  const active = items.some(item => toolState(item.status, turnRunning) === 'active');
  return [...new Set(items.map(item => activityLabel(item.text, active)))].map((label, index) => index ? label[0].toLowerCase() + label.slice(1) : label).join(', ');
}
