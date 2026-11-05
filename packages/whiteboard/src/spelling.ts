import type {Node} from 'prosemirror-model';
import type {EditorState} from 'prosemirror-state';
import {closeHistory} from 'prosemirror-history';

export type SpellingTarget = {word: string; context: string; from: number; to: number; doc: Node};
export type {SpellingCheck} from '../../agents/src/spelling-target';
export function spellingTarget(doc: Node, pos: number): SpellingTarget | undefined {
  const resolved = doc.resolve(pos), parent = resolved.parent;
  if (!parent.isTextblock || parent.type.spec.code) return;
  const text = parent.textBetween(0, parent.content.size, '', '\ufffc');
  for (const match of text.matchAll(/[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/gu)) {
    const start = match.index, end = start + match[0].length;
    if (resolved.parentOffset < start || resolved.parentOffset >= end || match[0].length > 100) continue;
    const from = resolved.start() + start, to = resolved.start() + end;
    let code = false;
    doc.nodesBetween(from, to, node => {if (node.marks.some(mark => mark.type.spec.code)) code = true;});
    if (code) return;
    return {word: match[0], context: text.slice(Math.max(0, start - 180), end + 180), from, to, doc};
  }
}
export function replaceSpelling(state: EditorState, target: SpellingTarget, correction: string) {
  if (state.doc !== target.doc || !/^[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*$/u.test(correction) || correction.length > 100) return;
  return closeHistory(state.tr).insertText(correction, target.from, target.to);
}
