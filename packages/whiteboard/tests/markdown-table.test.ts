import assert from 'node:assert/strict';
import test from 'node:test';
import {EditorState, TextSelection, type Command} from 'prosemirror-state';
import {history, undo, redo} from 'prosemirror-history';
import {parser, serializer} from '../src/markdown-schema';
import {addTableRow, backspaceTableRow, changeColumn, removeTableRow, tableCell} from '../src/markdown-table';

const source = '# Title\n\n| A | B | C |\n| :--- | :---: | ---: |\n| one | **two** | three |\n| four | five | six |\n\nAfter';
function selected(text: string, markdown = source) {
  const doc = parser.parse(markdown);
  let position = 0;
  doc.descendants((node, pos) => {
    if (['table_cell', 'table_header'].includes(node.type.name) && node.textContent === text) position = pos + 1;
  });
  assert.ok(position);
  return EditorState.create({doc, selection: TextSelection.create(doc, position), plugins: [history()]});
}
function run(state: EditorState, command: Command) {
  let result = state;
  assert.ok(command(state, tr => {result = result.apply(tr);}));
  result.doc.check();
  assert.deepEqual(parser.parse(serializer.serialize(result.doc)).toJSON(), result.doc.toJSON());
  return result;
}
function rows(state: EditorState) {
  const result: string[][] = [];
  tableCell(state.selection.$from)!.table.descendants(node => {
    if (node.type.name === 'table_row') {
      const cells: string[] = [];
      node.forEach(cell => cells.push(cell.textContent));
      result.push(cells);
    }
  });
  return result;
}

test('add and remove columns preserve contents, alignment, and undo/redo', () => {
  const original = selected('two');
  let state = run(original, changeColumn('before'));
  assert.deepEqual(rows(state), [['A', '', 'B', 'C'], ['one', '', 'two', 'three'], ['four', '', 'five', 'six']]);
  assert.equal(tableCell(state.selection.$from)!.column, 1);
  assert.equal(state.selection.$from.parent.textContent, '');
  assert.equal(tableCell(state.selection.$from)!.table.firstChild!.firstChild!.child(2).attrs.align, 'center');
  state = run(state, undo);
  assert.deepEqual(state.doc.toJSON(), original.doc.toJSON());
  state = run(state, redo);
  state = run(state, changeColumn('remove'));
  assert.deepEqual(state.doc.toJSON(), original.doc.toJSON());
  state = run(selected('three'), changeColumn('after'));
  assert.deepEqual(rows(state)[1], ['one', 'two', 'three', '']);
  state = run(selected('B'), changeColumn('remove'));
  assert.deepEqual(rows(state), [['A', 'C'], ['one', 'three'], ['four', 'six']]);
  assert.equal(state.doc.firstChild!.textContent, 'Title');
  assert.equal(state.doc.lastChild!.textContent, 'After');
});

test('Enter adds a blank row below without splitting or erasing the current cell', () => {
  const original = selected('two');
  const state = run(original, addTableRow);
  assert.deepEqual(rows(state), [['A', 'B', 'C'], ['one', 'two', 'three'], ['', '', ''], ['four', 'five', 'six']]);
  assert.equal(tableCell(state.selection.$from)!.column, 1);
  assert.equal(tableCell(state.selection.$from)!.row, 1);
  assert.equal(state.selection.$from.parent.attrs.align, 'center');
  assert.deepEqual(run(state, undo).doc.toJSON(), original.doc.toJSON());
  assert.deepEqual(rows(run(selected('six'), addTableRow)).at(-1), ['', '', '']);
});

test('Enter in a header inserts the first body row, including header-only and nested tables', () => {
  assert.deepEqual(rows(run(selected('B'), addTableRow))[1], ['', '', '']);
  const source = '> | Header |\n> | --- |';
  const state = run(selected('Header', source), addTableRow);
  assert.deepEqual(rows(state), [['Header'], ['']]);
  assert.equal(state.selection.$from.parent.type.name, 'table_cell');
  assert.equal(changeColumn('remove')(state), false, 'keep at least one column');
  assert.deepEqual(rows(run(state, changeColumn('after'))), [['Header', ''], ['', '']]);
});

test('table commands leave ordinary text to existing editor commands', () => {
  const state = EditorState.create({doc: parser.parse('Paragraph')});
  assert.equal(addTableRow(state), false);
  assert.equal(changeColumn('before')(state), false);
});


test('remove row targets a body row from any column and preserves the header', () => {
  const original = selected('two');
  let state = run(original, removeTableRow);
  assert.deepEqual(rows(state), [['A', 'B', 'C'], ['four', 'five', 'six']]);
  assert.equal(state.selection.$from.parent.textContent, 'five');
  assert.deepEqual(run(state, undo).doc.toJSON(), original.doc.toJSON());
  assert.deepEqual(run(run(state, undo), redo).doc.toJSON(), state.doc.toJSON());
  state = run(state, removeTableRow);
  assert.deepEqual(rows(state), [['A', 'B', 'C']]);
  assert.equal(state.selection.$from.parent.type.name, 'table_header');
  assert.equal(removeTableRow(state), false);
  assert.equal(state.doc.lastChild!.textContent, 'After');
  assert.deepEqual(rows(run(state, addTableRow)), [['A', 'B', 'C'], ['', '', '']]);
});

test('Backspace removes a body row only from an empty first cell with a caret', () => {
  const source = '| A | B |\n| --- | --- |\n| | Other contents |\n| Last | |';
  const secondCell = selected('Other contents', source);
  const pos = secondCell.selection.from - 2;
  const state = secondCell.apply(secondCell.tr.setSelection(TextSelection.create(secondCell.doc, pos)));
  assert.equal(state.selection.$from.parent.content.size, 0);
  assert.equal(tableCell(state.selection.$from)!.column, 0);
  const removed = run(state, backspaceTableRow);
  assert.deepEqual(rows(removed), [['A', 'B'], ['Last', '']]);
  assert.deepEqual(run(removed, undo).doc.toJSON(), state.doc.toJSON());
  assert.equal(backspaceTableRow(selected('Last', source)), false, 'nonempty first cell');
  assert.equal(backspaceTableRow(selected('', source)), false, 'empty later column');
  assert.equal(backspaceTableRow(selected('', '| | B |\n| --- | --- |')), false, 'empty header cell');
  const range = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos, secondCell.selection.from + 1)));
  assert.equal(backspaceTableRow(range), false, 'do not delete a row for a text selection');
});
