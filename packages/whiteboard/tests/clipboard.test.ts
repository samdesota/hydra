import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EditorState, NodeSelection, TextSelection} from 'prosemirror-state';
import {history, undo} from 'prosemirror-history';
import {boardClipboardSchema, cloneCards, copyCards} from '../src/clipboard';
import {emptyBoard, type Card} from '../src/model';
import {imageSource, markdownImage} from '../src/markdown-image';
import {parser, schema, serializer} from '../src/markdown-schema';
import {pasteMarkdown} from '../src/markdown-insert';
import {applyChange} from '../src/schema';

const card = (content: string, x = 20): Card => ({id: crypto.randomUUID(), kind: 'markdown', content, x, y: 30, width: 300, height: 200});
test('clipboard snapshots full selections, remaps shared assets and groups, and preserves relative layout', () => {
  const board = emptyBoard(), assetId = crypto.randomUUID();
  board.assets = [{id: assetId, name: 'photo.png', data: 'data:image/png;base64,AAAA'}];
  board.cards = [card(markdownImage({assetId, width: 42})), {...card('https://example.com', 420), kind: 'browser'},
    {...card('widget', 800), kind: 'code', files: [{path: 'photo.png', assetId}]}, card('Unselected')];
  board.groups = [{id: crypto.randomUUID(), title: 'Pair', cardIds: board.cards.slice(0, 2).map(card => card.id)}];
  const copied = copyCards(board, board.cards.slice(0, 3).map(card => card.id));
  board.cards[0].content = 'Changed after copy';
  const cloned = cloneCards(copied, {x: 100, y: 150});
  assert.equal(cloned.cards.length, 3);
  assert.equal(cloned.cards[1].x - cloned.cards[0].x, 400);
  assert.deepEqual(cloned.cards.map(card => card.y), [150, 150, 150]);
  assert.ok(cloned.cards.every(card => !board.cards.some(original => original.id === card.id)));
  assert.equal(cloned.cards[1].content, 'https://example.com');
  assert.equal(cloned.cards[0].content, markdownImage({assetId: cloned.assets[0].id, width: 42}));
  assert.equal(cloned.cards[2].files![0].assetId, cloned.assets[0].id);
  assert.deepEqual(cloned.groups![0].cardIds, cloned.cards.slice(0, 2).map(card => card.id));
  assert.notEqual(cloneCards(copied, {x: 100, y: 150}).cards[0].id, cloned.cards[0].id);
  assert.equal(copyCards(board, [board.cards[1].id]).board.groups?.length, 0);
  const target = emptyBoard();
  const pasted = applyChange(target, {type: 'insertSelection', id: target.id, selection: cloned});
  assert.equal(pasted.cards.length, 3);
  assert.throws(() => applyChange(pasted, {type: 'insertSelection', id: target.id, selection: cloned}), /Duplicate/);
  assert.equal(pasted.cards.length, 3);
});
test('clipboard rejects missing assets and unsupported payload versions', () => {
  const board = emptyBoard(); board.cards = [card(markdownImage({assetId: crypto.randomUUID()}))];
  assert.throws(() => copyCards(board, [board.cards[0].id]), /asset is missing/);
  board.cards = [card('Hello')];
  assert.equal(boardClipboardSchema.safeParse({...copyCards(board, [board.cards[0].id]), version: 2}).success, false);
});
test('copying and pasting a selected image duplicates its row with width and alt text; undo restores original', () => {
  const text = markdownImage({assetId: crypto.randomUUID(), width: 45, alt: 'Sweater'});
  let state = EditorState.create({doc: parser.parse(text + '\n\nAfter')!, plugins: [history()]});
  state = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, 1)));
  const copied = serializer.serialize(schema.nodes.doc.create(null, state.selection.content().content));
  state = state.apply(pasteMarkdown(state, copied));
  assert.equal(state.doc.childCount, 3);
  assert.ok(state.doc.child(0).eq(state.doc.child(1)));
  assert.equal(state.doc.child(1).firstChild!.attrs.src, imageSource(/hydra-asset:([^)]*)/.exec(text)![1].split('#')[0], 45));
  assert.equal(state.doc.child(2).textContent, 'After');
  assert.ok(undo(state, tr => {state = state.apply(tr);}));
  assert.equal(serializer.serialize(state.doc), text + '\n\nAfter');
});
test('ordinary selected text still gets replaced when pasting', () => {
  let state = EditorState.create({doc: parser.parse('Hello world')!});
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 6)));
  state = state.apply(pasteMarkdown(state, 'Goodbye'));
  assert.equal(state.doc.textContent, 'Goodbye world');
});
