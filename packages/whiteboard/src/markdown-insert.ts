import type {SpellingTarget} from './spelling';
import type {ColumnAction, RowAction, TableContext} from './markdown-table';
import {EditorState, TextSelection} from 'prosemirror-state';
import {closeHistory} from 'prosemirror-history';
import {schema} from './markdown-schema';

export type MarkdownElement = 'paragraph' | 'heading' | 'subheading' | 'bullet_list' | 'ordered_list' | 'blockquote' | 'code_block' | 'horizontal_rule' | 'table';
export type MarkdownInsertion = {element: MarkdownElement; columns?: number; rows?: number};
export type MarkdownControls = {activate(x: number, y: number): void; spelling(x: number, y: number): SpellingTarget | undefined; correct(target: SpellingTarget, value: string): void; insert(value: MarkdownInsertion): void; column(): TableContext | undefined; changeColumn(action: ColumnAction): void; changeRow(action: RowAction): void};

export function insertMarkdown(state: EditorState, value: MarkdownInsertion) {
  const {nodes} = schema;
  const text = (value: string) => schema.text(value);
  const paragraph = (label = '') => nodes.paragraph.create(null, label ? text(label) : null);
  let block;
  switch (value.element) {
    case 'heading': case 'subheading': block = nodes.heading.create({level: value.element === 'heading' ? 1 : 2}, text('Heading')); break;
    case 'bullet_list': case 'ordered_list': block = nodes[value.element].create({tight: true}, nodes.list_item.create(null, paragraph('List item'))); break;
    case 'blockquote': block = nodes.blockquote.create(null, paragraph('Quote')); break;
    case 'code_block': block = nodes.code_block.create(null, text('Code')); break;
    case 'horizontal_rule': block = nodes.horizontal_rule.create(); break;
    case 'table': {
      const columns = Math.max(1, Math.min(8, Math.floor(value.columns || 1)));
      const rows = Math.max(1, Math.min(8, Math.floor(value.rows || 1)));
      const header = nodes.table_row.create(null, Array.from({length: columns}, (_, i) => nodes.table_header.create(null, text(`Column ${i + 1}`))));
      const body = Array.from({length: rows - 1}, () => nodes.table_row.create(null, Array.from({length: columns}, () => nodes.table_cell.create())));
      block = nodes.table.create(null, [nodes.table_head.create(null, header), nodes.table_body.create(null, body)]);
      break;
    }
    default: block = paragraph();
  }
  // Insert after the clicked top-level block, keeping lists and tables intact.
  // An empty paragraph is an insertion placeholder and can be replaced.
  const {$from} = state.selection;
  const current = $from.depth ? $from.node(1) : undefined;
  const empty = current?.type === nodes.paragraph && current.content.size === 0;
  const from = current ? (empty ? $from.before(1) : $from.after(1)) : $from.pos;
  const tr = closeHistory(state.tr).replaceWith(from, empty ? from + current!.nodeSize : from, block);
  let focused = false;
  tr.doc.nodesBetween(from, from + block.nodeSize, (node, pos) => {
    if (focused) return false;
    if (node.isTextblock) {
      tr.setSelection(TextSelection.create(tr.doc, pos + 1, pos + 1 + node.content.size));
      focused = true;
      return false;
    }
  });
  return tr.scrollIntoView();
}
