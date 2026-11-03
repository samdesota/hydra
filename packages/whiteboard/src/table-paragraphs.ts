import {EditorState, Plugin} from 'prosemirror-state';
import {parser} from './markdown-schema';

// A real paragraph provides a native caret target below every table, including
// newly inserted tables and tables loaded from Markdown with no trailing text.
function missingParagraphs(state: EditorState) {
  const positions: number[] = [];
  state.doc.descendants((node, pos, parent, index) => {
    if (node.type.name === 'table' && parent?.maybeChild(index + 1)?.type.name !== 'paragraph') positions.push(pos + node.nodeSize);
  });
  if (!positions.length) return;
  const tr = state.tr;
  for (const pos of positions.reverse()) tr.insert(pos, state.schema.nodes.paragraph.create());
  return tr;
}

export function parseEditorMarkdown(text: string) {
  const state = EditorState.create({doc: parser.parse(text)});
  return missingParagraphs(state)?.doc || state.doc;
}

export function tableParagraphs() {
  return new Plugin({appendTransaction(_transactions, _previous, state) {
    return missingParagraphs(state);
  }});
}
