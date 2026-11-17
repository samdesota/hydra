import assert from 'node:assert/strict';
import {test} from 'node:test';
import {coastStep, coastTime, trackpadGesture, type TrackpadFrame} from '../src/trackpad-gesture';
import {defaultViewport} from '../src/viewport';

const frame = (x: number, y: number, span: number): TrackpadFrame => ({command: true, cancelled: false,
  anchor: {x: 200, y: 150}, touches: [{id: 'a', x: x - span / 2, y}, {id: 'b', x: x + span / 2, y}]});

test('equal finger movement pans immediately without zoom at a constant gain', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  assert.equal(gesture.wheel(), false, 'hosts without raw touches retain native input');
  gesture.update(frame(0, 0, 100), view);
  assert.equal(gesture.wheel(), true, 'raw contact owns both native pan and pinch');
  assert.deepEqual(gesture.update(frame(20, -10, 100), view), {zoom: 1, pan: {x: 130, y: -65}});
});

test('15% zoom dead zone preserves pan and crosses both boundaries continuously', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  gesture.update(frame(0, 0, 100), view);
  for (const span of [85, 90, 100, 110, 115]) {
    assert.deepEqual(gesture.update(frame(20, -10, span), view), {zoom: 1, pan: {x: 130, y: -65}});
  }
  for (const [span, expected] of [[115.001, 115.001 / 115], [84.999, 84.999 / 85], [150, 150 / 115], [50, 50 / 85]]) {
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
  assert.ok(Math.abs(next.zoom - .8 * 1.5 / 1.15) < 1e-10);
  assert.ok(Math.abs((395 - next.pan.x) / next.zoom - (200 - view.pan.x) / view.zoom) < 1e-10);
  assert.ok(Math.abs((280 - next.pan.y) / next.zoom - (150 - view.pan.y) / view.zoom) < 1e-10);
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
  assert.deepEqual(next, {zoom: 1, pan: {x: 65, y: 0}});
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

const timed = (x: number, timestamp: number): TrackpadFrame => ({...frame(x, 0, 100), timestamp});

test('fling measures the final movement and ignores a pause before lifting', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  for (const [x, time] of [[0, 0], [100, 200], [110, 210], [120, 220]]) gesture.update(timed(x, time), view);
  assert.deepEqual(gesture.fling(225), {x: 6.5, y: 0}, 'one point per millisecond at a gain of 6.5');
  assert.equal(gesture.fling(300), undefined);
});

test('fling needs real movement and does not span replaced contacts', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  assert.equal(gesture.fling(0), undefined);
  gesture.update(timed(0, 0), view);
  assert.equal(gesture.fling(1), undefined);
  gesture.update(timed(10, 10), view);
  const replaced = timed(500, 20); replaced.touches[1].id = 'c';
  gesture.update(replaced, view);
  assert.equal(gesture.fling(21), undefined, 'a contact swap is not velocity');
  gesture.reset();
  assert.equal(gesture.fling(21), undefined);
});

test('coast distance is independent of the frame rate', () => {
  const run = (elapsed: number) => {
    let velocity = {x: 2, y: -1}, x = 0, y = 0;
    for (let time = 0; time < 960; time += elapsed) {
      const next = coastStep(velocity, elapsed);
      velocity = next.velocity; x += next.travel.x; y += next.travel.y;
    }
    return {x, y};
  };
  const fine = run(4), coarse = run(32);
  assert.ok(Math.abs(fine.x - coarse.x) < 1e-9 && Math.abs(fine.y - coarse.y) < 1e-9);
  assert.ok(Math.abs(fine.x - 2 * coastTime * (1 - Math.exp(-960 / coastTime))) < 1e-9);
});

const background = (x: number, y: number, span: number, timestamp?: number): TrackpadFrame => ({...frame(x, y, span), confirmed: false, timestamp});

test('background contacts wait for intent and then start without a jump', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  assert.deepEqual(gesture.update(background(0, 0, 100), view), view);
  assert.equal(gesture.confirmed, false);
  assert.deepEqual(gesture.update(background(5, 3, 104), view), view, 'small drift and brushes do not move the board');
  assert.deepEqual(gesture.update(background(12, 0, 100), view), view, 'crossing the threshold rebases instead of jumping');
  assert.equal(gesture.confirmed, true);
  assert.deepEqual(gesture.update(background(22, 0, 100), view), {zoom: 1, pan: {x: 65, y: 0}});
});

test('a recognized native scroll confirms from the latest contact geometry', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  gesture.update(background(0, 0, 100), view);
  gesture.update(background(4, 0, 100), view);
  assert.equal(gesture.wheel(), true, 'native events are consumed while contacts are tracked');
  assert.equal(gesture.confirmed, true);
  assert.deepEqual(gesture.update(background(6, 0, 100), view), {zoom: 1, pan: {x: 13, y: 0}});
});

test('unconfirmed contacts never fling', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  gesture.update(background(0, 0, 100, 0), view);
  gesture.update(background(4, 0, 100, 10), view);
  assert.equal(gesture.fling(15), undefined);
});

const trio = (x: number, y: number, span: number, moving = ['a', 'b', 'c']): TrackpadFrame => ({command: true, confirmed: false, cancelled: false, fingers: 3,
  anchor: {x: 200, y: 150}, touches: [{id: 'a', x: -span / 2, y: 0}, {id: 'b', x: span / 2, y: 0}, {id: 'c', x: 0, y: span / 2}]
    .map(touch => moving.includes(touch.id) ? {...touch, x: touch.x + x, y: touch.y + y} : touch)});

test('three-finger gestures pan and zoom from the centroid and spread', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  assert.equal(gesture.update({...frame(0, 0, 100), confirmed: false, fingers: 3}, view), undefined, 'two contacts are not a three-finger gesture');
  gesture.update(trio(0, 0, 100), view);
  gesture.update(trio(4, 0, 100), view);
  assert.equal(gesture.confirmed, true);
  assert.deepEqual(gesture.update(trio(14, 0, 100), view), {zoom: 1, pan: {x: 65, y: 0}});
  const zoomed = gesture.update(trio(4, 0, 200), view)!;
  assert.ok(Math.abs(zoomed.zoom - 2 / 1.15) < 1e-10);
});

test('a stationary finger keeps a three-finger contact unconfirmed', () => {
  const gesture = trackpadGesture(), view = defaultViewport();
  gesture.update(trio(0, 0, 100), view);
  assert.deepEqual(gesture.update(trio(30, 0, 100, ['a', 'b']), view), view);
  assert.equal(gesture.confirmed, false);
});
