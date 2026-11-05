import assert from 'node:assert/strict';
import {test} from 'node:test';
import {trackpadGesture, type TrackpadFrame} from '../src/trackpad-gesture';
import {defaultViewport} from '../src/viewport';

const frame = (x: number, y: number, span: number): TrackpadFrame => ({command: true, cancelled: false,
  anchor: {x: 200, y: 150}, touches: [{id: 'a', x: x - span / 2, y}, {id: 'b', x: x + span / 2, y}]});

test('equal finger movement pans immediately without zoom at a constant gain', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  assert.equal(gesture.wheel(), false, 'hosts without raw touches retain native input');
  gesture.update(frame(0, 0, 100), view);
  assert.equal(gesture.wheel(), true, 'raw contact owns both native pan and pinch');
  assert.deepEqual(gesture.update(frame(20, -10, 100), view), {zoom: 1, pan: {x: 80, y: -40}});
});

test('30% zoom dead zone preserves pan and crosses both boundaries continuously', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  gesture.update(frame(0, 0, 100), view);
  for (const span of [70, 80, 90, 100, 110, 120, 130]) {
    assert.deepEqual(gesture.update(frame(20, -10, span), view), {zoom: 1, pan: {x: 80, y: -40}});
  }
  for (const [span, expected] of [[130.001, 130.001 / 130], [69.999, 69.999 / 70], [150, 150 / 130], [50, 50 / 70]]) {
    const next = gesture.update(frame(0, 0, span), view)!;
    assert.ok(Math.abs(next.zoom - expected) < 1e-10);
    assert.ok(Math.abs((200 - next.pan.x) / next.zoom - 200) < 1e-10);
    assert.ok(Math.abs((150 - next.pan.y) / next.zoom - 150) < 1e-10);
    assert.deepEqual(gesture.update(frame(0, 0, 100), next), view, 'returning fingers restores original zoom');
  }
});

test('combined transform preserves the world point under the translated anchor', () => {
  const gesture = trackpadGesture(), view = {zoom: .8, pan: {x: 40, y: -20}};
  gesture.update(frame(50, 50, 100), view);
  const next = gesture.update(frame(80, 70, 150), view)!;
  assert.ok(Math.abs(next.zoom - .8 * 1.5 / 1.3) < 1e-10);
  assert.ok(Math.abs((320 - next.pan.x) / next.zoom - (200 - view.pan.x) / view.zoom) < 1e-10);
  assert.ok(Math.abs((230 - next.pan.y) / next.zoom - (150 - view.pan.y) / view.zoom) < 1e-10);
  assert.deepEqual(gesture.update(frame(50, 50, 100), next), view);
});

test('result is independent of intermediate frames and duplicate wheel callbacks', () => {
  const direct = trackpadGesture(), stepped = trackpadGesture(), view = defaultViewport();
  direct.update(frame(0, 0, 100), view); stepped.update(frame(0, 0, 100), view);
  let next = view;
  for (const [x, span] of [[20, 110], [30, 100], [40, 500], [50, 10]]) {
    assert.equal(stepped.wheel(), true);
    next = stepped.update(frame(x, 20, span), next)!;
    assert.equal(stepped.wheel(), true);
  }
  assert.deepEqual(stepped.update(frame(60, 30, 150), next), direct.update(frame(60, 30, 150), view));
  assert.deepEqual(stepped.update(frame(0, 0, 100), next), view, 'zoom limits do not lose the original reference');
});

test('touch order and rotation do not change scale; replaced contacts rebase', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  gesture.update(frame(0, 0, 100), view);
  const swapped = frame(10, 0, 100); swapped.touches.reverse();
  const next = gesture.update(swapped, view)!;
  assert.deepEqual(next, {zoom: 1, pan: {x: 40, y: 0}});
  assert.deepEqual(gesture.update({...frame(0, 0, 100), touches: [{id:'a',x:10,y:-50},{id:'b',x:10,y:50}]}, next), next);
  const replacement = frame(200, 100, 200); replacement.touches[1].id = 'c';
  assert.deepEqual(gesture.update(replacement, next), next, 'new finger never causes a jump');
});

test('cancel, modifier release, invalid geometry, and finger changes restart tracking', () => {
  for (const interruption of [{cancelled: true}, {command: false}, {touches: []}, {touches: [{x: 0, y: 0}]},
    {touches: [{x: 0, y: 0}, {x: 0, y: 0}]}, {touches: [{x: NaN, y: 0}, {x: 10, y: 0}]}]) {
    const gesture = trackpadGesture(), view = defaultViewport();
    gesture.update(frame(0, 0, 100), view);
    assert.equal(gesture.update({...frame(0, 0, 100), ...interruption}, view), undefined);
    assert.equal(gesture.tracking, false);
    assert.equal(gesture.wheel(), false);
    assert.deepEqual(gesture.update(frame(200, 200, 200), view), view);
  }
});
