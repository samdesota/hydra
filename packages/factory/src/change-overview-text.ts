import type {ChangeOverview} from './model.ts';

/** Shortens a file's directory to its first and last two segments: `packages/…/ui/css/`. */
export function shortDirectory(file: string) {
  const parts = file.split('/').slice(0, -1);
  return !parts.length ? '' : (parts.length > 3 ? [parts[0], '…', ...parts.slice(-2)] : parts).join('/') + '/';
}

/** Text handed to the implementing agent for the selected weaknesses. */
export function weaknessPrompt(items: ChangeOverview['weaknesses']) {
  const indent = (text: string) => text.trim().split('\n').map(line => '   ' + line).join('\n');
  return 'Please address these issues from the change overview:\n\n' + items.map((item, index) => {
    const files = item.references.map(ref => ref.path + (ref.line ? `:${ref.line}` : '')).join(', ');
    return `${index + 1}. [${item.kind === 'defect' ? 'Defect' : 'Risk'}] ${item.title}\n${indent(item.body)}${files ? `\n   Files: ${files}` : ''}`;
  }).join('\n\n') + '\n';
}
