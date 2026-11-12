import test from 'node:test';
import assert from 'node:assert/strict';
import {updateReadTurns, hasUnreadTurn} from '../ui/tab-attention-state.ts';

const board = {id: 'board', sessions: ['one', 'two']};
const conversation = {id: 'conversation', sessions: ['one']};
const tabs = [board, conversation];
test('historical results start read; unseen completions mark both tab types independently', () => {
  let read = updateReadTurns({}, tabs, {one: 3}, 'other');
  assert.equal(hasUnreadTurn(read, board, {one: 3}), false);
  const completed = {one: 4};
  read = updateReadTurns(read, tabs, completed, 'other');
  assert.equal(hasUnreadTurn(read, board, completed), true);
  assert.equal(hasUnreadTurn(read, conversation, completed), true);
  read = updateReadTurns(read, tabs, completed, 'conversation');
  assert.equal(hasUnreadTurn(read, conversation, completed), false);
  assert.equal(hasUnreadTurn(read, board, completed), true);
  read = updateReadTurns(read, tabs, completed, 'board');
  assert.equal(hasUnreadTurn(read, board, completed), false);
});
test('visible completions stay read, and multiple board sessions aggregate', () => {
  let read = updateReadTurns({}, tabs, {}, 'other');
  read = updateReadTurns(read, tabs, {one: 1}, 'board');
  assert.equal(hasUnreadTurn(read, board, {one: 1}), false);
  assert.equal(hasUnreadTurn(read, conversation, {one: 1}), true);
  read = updateReadTurns(read, tabs, {one: 1, two: 1}, 'other');
  assert.equal(hasUnreadTurn(read, board, {one: 1, two: 1}), true);
});
test('saved markers survive reload and detect completions between activity polls', () => {
  const read = JSON.parse(JSON.stringify(updateReadTurns({}, tabs, {one: 1}, 'other')));
  const next = updateReadTurns(read, tabs, {one: 3}, 'other');
  assert.equal(hasUnreadTurn(next, board, {one: 3}), true);
  assert.deepEqual(updateReadTurns(next, [conversation], {one: 3}, 'other'), {conversation: {one: 1}});
});
