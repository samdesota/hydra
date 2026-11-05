import assert from 'node:assert/strict';
import test from 'node:test';
import {parser, serializer} from '../src/markdown-schema';

const source = '# Clothes\n\nA paragraph with **emphasis**.\n\n| Item | Works | Stops |\n| :--- | :---: | ---: |\n| Corduroy | **Like it** | `a\\|b` |\n| Shirt | [Link](https://example.com) | Escaped \\| pipe |\n\n## Questions\n\n- Combine outfits\n- Check sizing';
test('tables and surrounding Markdown survive serialization and edits', () => {
  const doc = parser.parse(source);
  assert.deepEqual(Array.from({length: doc.childCount}, (_, i) => doc.child(i).type.name), ['heading', 'paragraph', 'table', 'heading', 'bullet_list']);
  const table = doc.child(2);
  assert.equal(table.child(1).childCount, 2);
  assert.equal(table.child(0).child(0).child(1).attrs.align, 'center');
  assert.equal(table.child(1).child(0).child(2).textContent, 'a|b');
  assert.deepEqual(parser.parse(serializer.serialize(doc)).toJSON(), doc.toJSON());
  const edited = parser.parse(source.replace('A paragraph', 'An edited paragraph'));
  assert.deepEqual(parser.parse(serializer.serialize(edited)).child(2).toJSON(), table.toJSON());
});
test('empty cells, header-only tables, and literal HTML roundtrip safely', () => {
  for (const source of ['| A | B |\n| --- | --- |', '| A | B |\n| --- | --- |\n| | <script>alert(1)</script> |']) {
    const doc = parser.parse(source);
    assert.equal(doc.firstChild?.type.name, 'table');
    assert.deepEqual(parser.parse(serializer.serialize(doc)).toJSON(), doc.toJSON());
  }
});
test('ordinary pipes remain paragraphs without a valid table delimiter', () => {
  assert.equal(parser.parse('A | B\nNot a table').firstChild?.type.name, 'paragraph');
});

import {EditorState, TextSelection} from 'prosemirror-state';
import {history, undo} from 'prosemirror-history';
import {insertMarkdown, type MarkdownElement} from '../src/markdown-insert';

test('grid dimensions include the header and insertions preserve surrounding blocks', () => {
  const doc = parser.parse('Before\n\nAfter');
  const state = EditorState.create({doc, selection: TextSelection.create(doc, 3), plugins: [history()]});
  const inserted = state.apply(insertMarkdown(state, {element: 'table', columns: 4, rows: 3}));
  assert.equal(inserted.doc.child(0).textContent, 'Before');
  assert.equal(inserted.doc.child(2).textContent, 'After');
  const table = inserted.doc.child(1);
  assert.equal(table.child(0).firstChild?.childCount, 4);
  assert.equal(table.child(1).childCount, 2);
  assert.equal(inserted.selection.$from.parent.type.name, 'table_header');
  assert.equal(inserted.doc.textBetween(inserted.selection.from, inserted.selection.to), 'Column 1');
  assert.deepEqual(parser.parse(serializer.serialize(inserted.doc)).toJSON(), inserted.doc.toJSON());
  let undone = inserted;
  assert.ok(undo(inserted, tr => {undone = inserted.apply(tr);}));
  assert.deepEqual(undone.doc.toJSON(), doc.toJSON());
  const another = inserted.apply(insertMarkdown(inserted, {element: 'table', columns: 1, rows: 1}));
  assert.equal(another.doc.child(2).type.name, 'table', 'inserting within a table adds a sibling');
  assert.equal(another.doc.child(2).child(1).childCount, 0);
});

test('menu elements replace empty paragraphs and serialize as Markdown', () => {
  for (const element of ['paragraph', 'heading', 'subheading', 'bullet_list', 'ordered_list', 'blockquote', 'code_block', 'horizontal_rule', 'table'] as MarkdownElement[]) {
    const state = EditorState.create({doc: parser.parse('')});
    const inserted = state.apply(insertMarkdown(state, {element, columns: 2, rows: 2}));
    assert.equal(inserted.doc.childCount, 1, element);
    assert.deepEqual(parser.parse(serializer.serialize(inserted.doc)).toJSON(), inserted.doc.toJSON(), element);
  }
});

import {spellingTarget, replaceSpelling} from '../src/spelling';
test('spelling replaces only the clicked occurrence, preserves marks and supports undo', () => {
  const doc = parser.parse('A **volenteer**, another volenteer.');
  const state = EditorState.create({doc, plugins: [history()]});
  const target = spellingTarget(doc, 5)!;
  assert.equal(target.word, 'volenteer');
  const edited = state.apply(replaceSpelling(state, target, 'volunteer')!);
  assert.equal(serializer.serialize(edited.doc), 'A **volunteer**, another volenteer.');
  assert.equal(replaceSpelling(edited, target, 'volunteer'), undefined);
  let undone = edited;
  assert.ok(undo(edited, tr => {undone = edited.apply(tr);}));
  assert.deepEqual(undone.doc.toJSON(), doc.toJSON());
  assert.equal(replaceSpelling(state, target, 'two words'), undefined);
});
test('spelling skips punctuation and code; supports Unicode and apostrophes', () => {
  const doc = parser.parse("élève can't, `volenteer`\n\n```\nvolenteer\n```");
  assert.equal(spellingTarget(doc, 2)?.word, 'élève');
  assert.equal(spellingTarget(doc, 9)?.word, "can't");
  assert.equal(spellingTarget(doc, 12), undefined);
  assert.equal(spellingTarget(doc, 16), undefined);
  let codePos = 0;
  doc.descendants((node, pos) => {if (node.type.name === 'code_block') codePos = pos + 2;});
  assert.equal(spellingTarget(doc, codePos), undefined);
});
