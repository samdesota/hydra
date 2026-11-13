export type DiffLine = {text: string; kind: string; old: string; new: string; hunk: number};
export function patchLines(patch: string): DiffLine[] {
  let oldLine = 0, newLine = 0, hunk = -1;
  return patch.split('\n').map(text => {
    const match = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (match) {oldLine = Number(match[1]); newLine = Number(match[2]); hunk++; return {text, kind: 'hunk', old: '', new: '', hunk};}
    const kind = hunk >= 0 && text.startsWith('+') ? 'add' : hunk >= 0 && text.startsWith('-') ? 'remove' : 'context';
    const numbered = hunk >= 0 && /^[ +\-]/.test(text);
    return {text, kind, old: numbered && kind !== 'add' ? String(oldLine++) : '', new: numbered && kind !== 'remove' ? String(newLine++) : '', hunk};
  });
}
export function diffRange(patch: string, side: 'old' | 'new', start: number, end = start): DiffLine[] {
  const lines = patchLines(patch), selected = new Set<number>();
  const change = (index: number) => ['add', 'remove'].includes(lines[index]?.kind) || lines[index]?.text.startsWith('\\ No newline');
  lines.forEach((line, index) => {
    const number = Number(line[side]);
    if (!number || number < start || number > end) return;
    selected.add(index);
    // Keep both sides of a replacement together, even when the agent selected
    // only the new-side range. Never splice or rewrite the stored patch text.
    if (change(index)) {
      for (let i = index - 1; i >= 0 && change(i); i--) selected.add(i);
      for (let i = index + 1; i < lines.length && change(i); i++) selected.add(i);
    }
  });
  const result: DiffLine[] = []; let previous = -2, hunk = -1;
  for (const index of [...selected].sort((a, b) => a - b)) {
    const line = lines[index];
    if (line.hunk !== hunk) {
      const header = lines.find(row => row.hunk === line.hunk && row.kind === 'hunk');
      if (header) result.push(header);
      hunk = line.hunk;
    } else if (index !== previous + 1) result.push({text: '…', kind: 'hunk', old: '', new: '', hunk});
    result.push(line); previous = index;
  }
  return result;
}
/** Added and removed line counts for one file's patch (binary patches count as 0/0). */
export function diffStat(patch: string): {added: number; removed: number} {
  let added = 0, removed = 0;
  for (const line of patchLines(patch)) {if (line.kind === 'add') added++; else if (line.kind === 'remove') removed++;}
  return {added, removed};
}
