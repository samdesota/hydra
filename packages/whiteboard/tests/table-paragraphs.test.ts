import assert from 'node:assert/strict';
import test from 'node:test';
import {EditorState, TextSelection} from 'prosemirror-state';
import {history, undo, redo} from 'prosemirror-history';
import {insertMarkdown} from '../src/markdown-insert';
import {parser, serializer} from '../src/markdown-schema';
import {parseEditorMarkdown, tableParagraphs} from '../src/table-paragraphs';

const table = '| Item | Notes |\n| --- | --- |\n| Shirt | Blue |';
const state = (text: string) => EditorState.create({doc: parseEditorMarkdown(text), plugins: [history(), tableParagraphs()]});

test('loaded tables have a paragraph below, without duplicating existing paragraphs', () => {
  const doc = parseEditorMarkdown(table);
  assert.equal(doc.childCount, 2);
  assert.equal(doc.lastChild?.type.name, 'paragraph');
  assert.equal(doc.lastChild?.content.size, 0);
  assert.equal(serializer.serialize(doc).trim(), serializer.serialize(parser.parse(table)).trim());
  const withText = parseEditorMarkdown(table + '\n\nExisting text');
  assert.equal(withText.childCount, 2);
  assert.equal(withText.lastChild?.textContent, 'Existing text');
  const beforeHeading = parseEditorMarkdown(table + '\n\n## Next');
  assert.equal(beforeHeading.child(1).type.name, 'paragraph');
  assert.equal(beforeHeading.child(2).type.name, 'heading');
  const nested = parseEditorMarkdown(table.split('\n').map(line => '> ' + line).join('\n'));
  assert.equal(nested.firstChild?.lastChild?.type.name, 'paragraph');
});

test('inserting a table adds a caret target and undo/redo restores it as one change', () => {
  let current = state('');
  const original = current.doc;
  current = current.apply(insertMarkdown(current, {element: 'table', columns: 2, rows: 2}));
  assert.equal(current.doc.childCount, 2);
  assert.equal(current.doc.lastChild?.type.name, 'paragraph');
  assert.equal(current.selection.$from.parent.type.name, 'table_header');
  assert.ok(undo(current, tr => {current = current.apply(tr);}));
  assert.deepEqual(current.doc.toJSON(), original.toJSON());
  assert.ok(redo(current, tr => {current = current.apply(tr);}));
  assert.equal(current.doc.childCount, 2);
  assert.equal(current.doc.lastChild?.type.name, 'paragraph');
});

test('typing below a table survives Markdown save/reload and keeps table content intact', () => {
  let current = state(table);
  const original = current.doc.firstChild!.toJSON();
  const start = current.doc.firstChild!.nodeSize + 1;
  current = current.apply(current.tr.setSelection(TextSelection.create(current.doc, start)));
  current = current.apply(current.tr.insertText('Notes below the table'));
  const restored = parseEditorMarkdown(serializer.serialize(current.doc));
  assert.equal(restored.childCount, 2);
  assert.deepEqual(restored.firstChild!.toJSON(), original);
  assert.equal(restored.lastChild!.textContent, 'Notes below the table');
  current = current.apply(current.tr.delete(start, start + 'Notes below the table'.length));
  assert.equal(current.doc.lastChild?.type.name, 'paragraph');
  assert.equal(current.apply(current.tr).doc.childCount, 2, 'repeated transactions do not add blank paragraphs');
});
