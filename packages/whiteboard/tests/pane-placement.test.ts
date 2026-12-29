import assert from 'node:assert/strict';
import {test} from 'node:test';
import {panePlacement} from '../src/pane-placement';

const center = {x: 100, y: -50};

test('a new pane defaults to 520x576 centered on the pointer', () => {
  assert.deepEqual(panePlacement(center), {x: -160, y: -338, width: 520, height: 576});
});

test('dragging in any direction resizes around a fixed center', () => {
  for (const [dx, dy] of [[300, 200], [-300, 200], [300, -200], [-300, -200]])
    assert.deepEqual(panePlacement(center, {x: center.x + dx, y: center.y + dy}), {x: -200, y: -250, width: 600, height: 400});
});

test('size limits keep the pane centered', () => {
  assert.deepEqual(panePlacement(center, center), {x: -60, y: -170, width: 320, height: 240});
  assert.deepEqual(panePlacement(center, {x: 9000, y: 9000}), {x: -1100, y: -1250, width: 2400, height: 2400});
});
