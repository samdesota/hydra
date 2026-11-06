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

import {marked, type Tokens} from 'marked';
import {addMarkdownImage, imageSource, markdownAssetIds, markdownImage, parseImageSource} from '../src/markdown-image';
import {deleteImageRow, insertImages} from '../src/markdown-insert';
import {NodeSelection} from 'prosemirror-state';
import {parseEditorMarkdown} from '../src/table-paragraphs';
import {cardAssetIds, type Card} from '../src/model';

const assetId = '6f1d2c3b-4a5e-4f60-8a7b-1c2d3e4f5a6b';
test('image references round-trip widths and reject other sources', () => {
  assert.equal(imageSource(assetId), `hydra-asset:${assetId}`);
  assert.deepEqual(parseImageSource(imageSource(assetId, 60)), {assetId, width: 60});
  assert.equal(parseImageSource(imageSource(assetId, 3))?.width, 10);
  for (const source of ['https://example.com/a.png', 'data:image/png;base64,AAAA', 'hydra-asset:nope']) assert.equal(parseImageSource(source), undefined);
});
test('Markdown images survive the editor round trip with width and escaped alt text', () => {
  const source = `Intro\n\n${markdownImage({assetId, alt: 'Soup [v2]\nphoto', width: 40})}\n\nAfter`;
  const doc = parser.parse(source), image = doc.child(1).firstChild!;
  assert.equal(image.type.name, 'image');
  assert.equal(image.attrs.alt, 'Soup [v2] photo');
  assert.deepEqual(parseImageSource(image.attrs.src), {assetId, width: 40});
  assert.deepEqual(parser.parse(serializer.serialize(doc)).toJSON(), doc.toJSON());
});
test('the read-only renderer receives asset references intact', () => {
  const paragraph = marked.lexer(markdownImage({assetId, alt: 'Soup', width: 40}))[0] as Tokens.Paragraph;
  const image = paragraph.tokens[0] as Tokens.Image;
  assert.equal(image.text, 'Soup');
  assert.deepEqual(parseImageSource(image.href), {assetId, width: 40});
});
test('agent image placement keeps existing text and separates rows', () => {
  const row = `![Soup](hydra-asset:${assetId})`;
  assert.equal(addMarkdownImage('Recipe\n', {assetId, alt: 'Soup'}), `Recipe\n\n${row}`);
  assert.equal(addMarkdownImage('\nRecipe', {assetId, alt: 'Soup'}, 'start'), `${row}\n\nRecipe`);
  assert.equal(addMarkdownImage('', {assetId, alt: 'Soup'}), row);
});
test('image rows insert after the block, at drop boundaries, and leave a caret below', () => {
  const rows = (state: EditorState) => Array.from({length: state.doc.childCount}, (_, i) => state.doc.child(i).firstChild?.type.name === 'image' ? 'image' : state.doc.child(i).textContent);
  const doc = parser.parse('Before\n\nAfter');
  const state = EditorState.create({doc, selection: TextSelection.create(doc, 3)});
  const selected = state.apply(insertImages(state, [{assetId, alt: 'One'}]));
  assert.deepEqual(rows(selected), ['Before', 'image', 'After']);
  assert.equal(selected.selection.$from.parent.textContent, 'After');
  const dropped = state.apply(insertImages(state, [{assetId}, {assetId}], 0));
  assert.deepEqual(rows(dropped), ['image', 'image', 'Before', 'After']);
  const end = state.apply(insertImages(state, [{assetId}], doc.content.size));
  assert.deepEqual(rows(end), ['Before', 'After', 'image', '']);
  assert.equal(end.selection.$from.parent.content.size, 0);
  const empty = EditorState.create({doc: parser.parse('')});
  assert.deepEqual(rows(empty.apply(insertImages(empty, [{assetId}], 0))), ['image', '']);
  assert.equal(parseEditorMarkdown(`![a](${imageSource(assetId)})`).childCount, 2);
});
test('deleting a selected image removes its row but keeps text beside it', () => {
  const remove = (source: string, pos: number) => {
    const doc = parser.parse(source);
    let state = EditorState.create({doc, selection: NodeSelection.create(doc, pos)});
    const handled = deleteImageRow(state, tr => {state = state.apply(tr);});
    return {handled, text: serializer.serialize(state.doc)};
  };
  const row = markdownImage({assetId, alt: 'Soup'});
  assert.deepEqual(remove(`Before\n\n${row}\n\nAfter`, 9), {handled: true, text: 'Before\n\nAfter'});
  assert.equal(remove(`${row} caption`, 1).handled, false);
  assert.equal(remove(row, 1).handled, false);
});
test('Markdown cards count their image references as in use', () => {
  const card = {id: crypto.randomUUID(), kind: 'markdown', x: 0, y: 0, width: 300, height: 200, content: `![a](${imageSource(assetId, 50)}) ![b](${imageSource(assetId)})`} as Card;
  assert.deepEqual(markdownAssetIds(card.content), [assetId]);
  assert.deepEqual(cardAssetIds(card), [assetId]);
  assert.deepEqual(cardAssetIds({...card, kind: 'code'}), []);
});
