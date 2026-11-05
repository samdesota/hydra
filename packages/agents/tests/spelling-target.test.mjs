import test from 'node:test';
import assert from 'node:assert/strict';
import {hasSpellingMarker, markedSpellingSelection} from '../src/spelling-target.ts';

test('generic spelling adapter requires an existing native marker', () => {
  const range = {startContainer: {ownerDocument: {}}, toString: () => 'volenteer', commonAncestorContainer: {textContent: 'I could volenteer at the park'}};
  assert.equal(hasSpellingMarker(range), false, 'old builds fail closed');
  assert.equal(markedSpellingSelection(range, () => {}), undefined);
  range.startContainer.ownerDocument.hydraHasSpellingMarker = candidate => {assert.equal(candidate, range); return false;};
  assert.equal(markedSpellingSelection(range, () => {}), undefined, 'unmarked text cannot start a request');
  range.startContainer.ownerDocument.hydraHasSpellingMarker = () => true;
  let replaced;
  const selection = markedSpellingSelection(range, value => {replaced = value;});
  assert.equal(selection.word, 'volenteer');
  assert.equal(selection.context, 'I could volenteer at the park');
  selection.replace('volunteer');
  assert.equal(replaced, 'volunteer', 'replacement belongs to the consuming editor');
});
