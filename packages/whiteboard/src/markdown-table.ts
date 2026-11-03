import {type Node, type ResolvedPos} from 'prosemirror-model';
import {TextSelection, type Command} from 'prosemirror-state';
import {closeHistory} from 'prosemirror-history';

export type ColumnAction = 'before' | 'after' | 'remove';
export type RowAction = 'add' | 'remove';
export type TableContext = {column: number; columns: number; row: number | null};

export function tableCell($pos: ResolvedPos) {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if (!['table_header', 'table_cell'].includes($pos.node(depth).type.name)) continue;
    const tableDepth = depth - 3;
    if (tableDepth < 1 || $pos.node(tableDepth).type.name !== 'table') return;
    const table = $pos.node(tableDepth);
    return {table, pos: $pos.before(tableDepth), section: $pos.index(tableDepth), row: $pos.index(depth - 2),
      column: $pos.index(depth - 1), columns: table.firstChild!.firstChild!.childCount};
  }
}

function cellPosition(table: Node, sectionIndex: number, rowIndex: number, columnIndex: number) {
  let position = 0;
  table.forEach((section, sectionOffset, s) => section.forEach((row, rowOffset, r) => row.forEach((_cell, cellOffset, c) => {
    if (s === sectionIndex && r === rowIndex && c === columnIndex) position = sectionOffset + rowOffset + cellOffset + 4;
  })));
  return position;
}

export function changeColumn(action: ColumnAction): Command {
  return (state, dispatch) => {
    const cell = tableCell(state.selection.$from);
    if (!cell || (action === 'remove' && cell.columns === 1)) return false;
    const index = cell.column + (action === 'after' ? 1 : 0);
    const sections: Node[] = [];
    cell.table.forEach((section, _offset, sectionIndex) => {
      const rows: Node[] = [];
      section.forEach(row => {
        const cells: Node[] = [];
        row.forEach(child => cells.push(child));
        if (action === 'remove') cells.splice(index, 1);
        else cells.splice(index, 0, state.schema.nodes[sectionIndex === 0 ? 'table_header' : 'table_cell'].create());
        rows.push(row.type.create(row.attrs, cells));
      });
      sections.push(section.type.create(section.attrs, rows));
    });
    const table = cell.table.type.create(cell.table.attrs, sections);
    const column = Math.min(index, table.firstChild!.firstChild!.childCount - 1);
    const tr = closeHistory(state.tr).replaceWith(cell.pos, cell.pos + cell.table.nodeSize, table);
    tr.setSelection(TextSelection.create(tr.doc, cell.pos + cellPosition(table, cell.section, cell.row, column)));
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

export const addTableRow: Command = (state, dispatch) => {
  const cell = tableCell(state.selection.$from);
  if (!cell) return false;
  const header = cell.table.firstChild!.firstChild!;
  const cells: Node[] = [];
  header.forEach(column => cells.push(state.schema.nodes.table_cell.create(column.attrs)));
  const row = state.schema.nodes.table_row.create(null, cells);
  const body = cell.table.child(1);
  const rows: Node[] = [];
  body.forEach(child => rows.push(child));
  const index = cell.section === 0 ? 0 : cell.row + 1;
  rows.splice(index, 0, row);
  const table = cell.table.type.create(cell.table.attrs, [cell.table.firstChild!, body.type.create(body.attrs, rows)]);
  const tr = closeHistory(state.tr).replaceWith(cell.pos, cell.pos + cell.table.nodeSize, table);
  tr.setSelection(TextSelection.create(tr.doc, cell.pos + cellPosition(table, 1, index, cell.column)));
  dispatch?.(tr.scrollIntoView());
  return true;
};

export const removeTableRow: Command = (state, dispatch) => {
  const cell = tableCell(state.selection.$from);
  if (!cell || cell.section === 0) return false;
  const body = cell.table.child(1);
  const rows: Node[] = [];
  body.forEach((row, _offset, index) => {if (index !== cell.row) rows.push(row);});
  const table = cell.table.type.create(cell.table.attrs, [cell.table.firstChild!, body.type.create(body.attrs, rows)]);
  const tr = closeHistory(state.tr).replaceWith(cell.pos, cell.pos + cell.table.nodeSize, table);
  const section = rows.length ? 1 : 0;
  const row = rows.length ? Math.max(0, cell.row - 1) : 0;
  tr.setSelection(TextSelection.create(tr.doc, cell.pos + cellPosition(table, section, row, cell.column)));
  dispatch?.(tr.scrollIntoView());
  return true;
};

export const backspaceTableRow: Command = (state, dispatch) => {
  const cell = tableCell(state.selection.$from);
  if (!state.selection.empty || !cell || cell.section !== 1 || cell.column !== 0 || state.selection.$from.parent.content.size !== 0) return false;
  return removeTableRow(state, dispatch);
};
