import assert from 'node:assert/strict';
import {test} from 'node:test';
import {gestureOwner} from '../src/gesture-owner';

test('background ownership persists across cards until all fingers lift', () => {
  const owner = gestureOwner();
  assert.equal(owner.update(1, false, () => true), false);
  assert.equal(owner.update(2, false, () => false), true);
  assert.equal(owner.update(2, false, () => false), true);
  owner.update(0, false, () => false);
  assert.equal(owner.update(2, false, () => false), false);
});

test('card gestures cannot become board gestures by crossing the background or double tapping', () => {
  const owner = gestureOwner();
  for (let tap = 0; tap < 2; tap++) {
    assert.equal(owner.update(2, false, () => false), false);
    assert.equal(owner.update(2, false, () => true), false);
    owner.update(0, false, () => true);
  }
});

test('cancellation blocks reacquisition until release', () => {
  const owner = gestureOwner();
  owner.update(2, false, () => true);
  owner.cancel();
  assert.equal(owner.update(2, false, () => true), false);
  owner.update(0, false, () => true);
  assert.equal(owner.update(2, false, () => true), true);
  assert.equal(owner.update(2, true, () => true), false);
});

test('three-finger mode activates only with exactly three contacts', () => {
  const owner = gestureOwner();
  assert.equal(owner.update(2, false, () => true, 3), false, 'two fingers never own the board');
  assert.equal(owner.update(3, false, () => false, 3), true, 'ownership was decided at first contact');
  assert.equal(owner.update(4, false, () => true, 3), false);
  owner.update(0, false, () => true, 3);
  assert.equal(owner.update(3, false, () => false, 3), false, 'card-start contacts stay with content');
});
