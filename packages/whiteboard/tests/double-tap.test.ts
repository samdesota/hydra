import assert from 'node:assert/strict';
import {test} from 'node:test';
import {doubleTapGesture} from '../src/double-tap';
import type {TrackpadFrame} from '../src/trackpad-gesture';
const pair = [{id: 'a', x: 0, y: 0}, {id: 'b', x: 50, y: 0}];
const frame = (timestamp: number, touches = pair, extra: Partial<TrackpadFrame> = {}): TrackpadFrame =>
  ({timestamp, touches, command: false, cancelled: false, anchor: {x: 100, y: 100}, ...extra});
const tap = (g: ReturnType<typeof doubleTapGesture>) => {g.update(frame(0)); g.update(frame(70, []));};

test('second contact activates immediately, follows motion, and ends on either finger lifting', () => {
  const g = doubleTapGesture(); tap(g);
  assert.equal(g.update(frame(170)), true);
  assert.equal(g.update(frame(250, pair.map(t => ({...t, x: t.x + 20})))), true);
  assert.equal(g.update(frame(260, [pair[0]])), false);
  assert.equal(g.update(frame(270)), false, 'replacement cannot reactivate');
  assert.equal(g.update(frame(280, [])), false);
  assert.equal(g.update(frame(300)), false, 'third contact begins a new tap');
});
test('staggered fingers and reordered contacts qualify', () => {
  const g = doubleTapGesture();
  g.update(frame(0, [pair[0]])); g.update(frame(30));
  g.update(frame(70, [pair[1]])); g.update(frame(90, []));
  assert.equal(g.update(frame(150, [pair[1]])), false);
  assert.equal(g.update(frame(180, [...pair].reverse())), true);
});
test('scroll, pinch, long contact, slow second tap, and extra fingers do not qualify', () => {
  const sequences = [
    [frame(0), frame(30, pair.map(t => ({...t, x: t.x + 5}))), frame(70, []), frame(150)],
    [frame(0), frame(30, [pair[0], {...pair[1], x: 60}]), frame(70, []), frame(150)],
    [frame(0), frame(200, []), frame(250)],
    [frame(0), frame(70, []), frame(400)],
    [frame(0, [...pair, {id: 'c', x: 80, y: 0}]), frame(70, []), frame(150)],
    [frame(0, [pair[0]]), frame(100), frame(130, []), frame(200)],
  ];
  for (const sequence of sequences) {
    const g = doubleTapGesture();
    for (const f of sequence) assert.equal(g.update(f), false);
  }
});
test('cancellation, reset, Command, invalid timing and replaced contacts clear activation', () => {
  for (const interrupt of [frame(180, pair, {cancelled: true}), frame(180, pair, {command: true}),
    frame(180, pair, {timestamp: undefined}), frame(180, pair, {timestamp: NaN}), frame(100),
    frame(180, [pair[0], {...pair[1], id: 'c'}])]) {
    const g = doubleTapGesture(); tap(g); assert.equal(g.update(frame(150)), true);
    assert.equal(g.update(interrupt), false);
  }
  const g = doubleTapGesture(); tap(g); g.reset(); assert.equal(g.update(frame(150)), false);
});
