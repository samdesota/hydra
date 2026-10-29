import assert from 'node:assert/strict';
import test from 'node:test';
import {readDraft, writeDraft} from '../src/draft.ts';

function storage(t, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
}

test('drafts stay isolated by conversation and clearing one preserves the other', t => {
  const values = new Map();
  storage(t, {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  });
  writeDraft('first', 'First draft');
  writeDraft('second', 'Second draft');
  assert.equal(readDraft('first'), 'First draft');
  assert.equal(readDraft('second'), 'Second draft');
  writeDraft('first', '');
  assert.equal(readDraft('first'), '');
  assert.equal(readDraft('second'), 'Second draft');
});

test('unavailable draft storage does not prevent the conversation from working', t => {
  storage(t, {
    getItem() {throw Error('Storage unavailable');},
    setItem() {throw Error('Quota exceeded');},
    removeItem() {throw Error('Storage unavailable');},
  });
  assert.equal(readDraft('first'), '');
  assert.doesNotThrow(() => writeDraft('first', 'Draft'));
  assert.doesNotThrow(() => writeDraft('first', ''));
});
