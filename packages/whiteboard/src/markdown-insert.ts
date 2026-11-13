import type {SpellingTarget} from './spelling';
import type {ColumnAction, RowAction, TableContext} from './markdown-table';
import {EditorState, NodeSelection, TextSelection, type Command} from 'prosemirror-state';
import {closeHistory} from 'prosemirror-history';
import {Slice, type Node} from 'prosemirror-model';
import {imageSource, type MarkdownImage} from './markdown-image';
import {parser, schema} from './markdown-schema';

export type MarkdownElement = 'paragraph' | 'heading' | 'subheading' | 'bullet_list' | 'ordered_list' | 'blockquote' | 'code_block' | 'horizontal_rule' | 'table';
export type MarkdownInsertion = {element: MarkdownElement; columns?: number; rows?: number};
export type MarkdownControls = {activate(x: number, y: number): void; spelling(x: number, y: number): SpellingTarget | undefined; correct(target: SpellingTarget, value: string): void; insert(value: MarkdownInsertion): void; insertImages(images: MarkdownImage[], at?: number): Promise<void>; previewDrop(point?: {x: number; y: number}): number | undefined; column(): TableContext | undefined; changeColumn(action: ColumnAction): void; changeRow(action: RowAction): void};

// Place blocks after the selected top-level block, or at a top-level boundary,
// keeping lists and tables intact. An empty paragraph is a placeholder to replace.
function placeBlocks(state: EditorState, blocks: Node[], at?: number) {
  const empty = (node?: Node | null) => node?.type === schema.nodes.paragraph && node.content.size === 0;
  let from: number, to: number;
  if (at === undefined) {
    const {$from} = state.selection;
    const current = $from.depth ? $from.node(1) : undefined;
    from = to = current ? (empty(current) ? $from.before(1) : $from.after(1)) : $from.pos;
    if (empty(current)) to += current!.nodeSize;
  } else {
    // A concurrent edit may have moved a boundary chosen before an upload finished.
    const $at = state.doc.resolve(Math.min(at, state.doc.content.size));
    from = to = $at.depth ? $at.after(1) : $at.pos;
    const $boundary = state.doc.resolve(from);
    if (empty($boundary.nodeAfter)) to += $boundary.nodeAfter!.nodeSize;
    else if (empty($boundary.nodeBefore)) from -= $boundary.nodeBefore!.nodeSize;
  }
  return {tr: closeHistory(state.tr).replaceWith(from, to, blocks), from};
}

export function insertImages(state: EditorState, images: MarkdownImage[], at?: number) {
  const {paragraph, image} = schema.nodes;
  const blocks = images.map(value => paragraph.create(null, image.create({src: imageSource(value.assetId, value.width), alt: value.alt || null})));
  const {tr, from} = placeBlocks(state, blocks, at);
  const end = from + blocks.reduce((size, block) => size + block.nodeSize, 0);
  if (end === tr.doc.content.size) tr.insert(end, paragraph.create());
  return tr.setSelection(TextSelection.near(tr.doc.resolve(end))).scrollIntoView();
}

// A selected image alone in its row takes the row with it, rather than leaving a blank line.
export const deleteImageRow: Command = (state, dispatch) => {
  const {selection, doc} = state;
  if (!(selection instanceof NodeSelection) || selection.node.type !== schema.nodes.image) return false;
  const {$from} = selection;
  if ($from.depth !== 1 || $from.parent.childCount !== 1 || doc.childCount === 1) return false;
  dispatch?.(state.tr.delete($from.before(), $from.after()).scrollIntoView());
  return true;
};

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
  const {tr, from} = placeBlocks(state, [block]);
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

// Pasting with an image selected inserts a new row instead of replacing the original.
export function pasteMarkdown(state: EditorState, text: string) {
  const doc = parser.parse(text)!;
  if (state.selection instanceof NodeSelection && state.selection.node.type === schema.nodes.image) {
    const blocks: Node[] = []; doc.forEach(node => blocks.push(node));
    const {tr, from} = placeBlocks(state, blocks);
    return tr.setSelection(TextSelection.near(tr.doc.resolve(from + doc.content.size))).scrollIntoView();
  }
  return closeHistory(state.tr).replaceSelection(new Slice(doc.content, 0, 0)).scrollIntoView();
}
