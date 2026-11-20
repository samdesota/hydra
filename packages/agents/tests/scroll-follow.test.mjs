import assert from 'node:assert/strict';
import test from 'node:test';
import {scrollFollower} from '../src/scroll-follow.ts';

// A scroll container whose scroll events, like the browser's, arrive after the
// position changes. Content height grows as an agent streams.
function fixture(t) {
  let frames = [];
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame;});
  const listeners = {};
  let top = 0;
  const root = {
    scrollHeight: 2000, clientHeight: 500,
    get scrollTop() {return top;},
    set scrollTop(value) {top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));},
    addEventListener: (type, listener) => {listeners[type] = listener;},
    removeEventListener: type => {delete listeners[type];},
  };
  const flush = () => {const pending = frames; frames = []; for (const callback of pending) callback(); fire('scroll');};
  const fire = (type, event = {}) => listeners[type]?.({target: null, ...event});
  // The reader moves the view; the browser reports it with a scroll event.
  const scroll = value => {root.scrollTop = value; fire('scroll');};
  const max = () => root.scrollHeight - root.clientHeight;
  return {root, flush, fire, scroll, max, listeners};
}

test('an opened conversation shows its latest output', t => {
  const {root, flush, max} = fixture(t);
  const follower = scrollFollower(root);
  follower.follow(); flush();
  assert.equal(root.scrollTop, max());
  root.scrollHeight += 300; follower.follow(); flush();
  assert.equal(root.scrollTop, max(), 'Keeps up while the page settles');
});

test('a new turn follows its first 300px of response, then holds', t => {
  const {root, flush, max} = fixture(t);
  const follower = scrollFollower(root);
  let generated = 0;
  const stream = amount => {generated += amount; root.scrollHeight += amount; follower.follow(); flush();};
  follower.followTurn(() => generated); flush();
  stream(100);
  assert.equal(root.scrollTop, max());
  stream(150);
  assert.equal(root.scrollTop, max());
  assert.equal(follower.following(), true);
  stream(200);
  assert.equal(root.scrollTop, max() - 150, 'Stops with exactly 300px of the response in view');
  assert.equal(follower.following(), false);
  const held = root.scrollTop;
  stream(1000);
  assert.equal(root.scrollTop, held);
});

test('reaching the bottom does not re-attach, and toBottom jumps once', t => {
  const {root, flush, scroll, max} = fixture(t);
  const follower = scrollFollower(root);
  let generated = 0;
  follower.followTurn(() => generated);
  generated = 2000; root.scrollHeight += 2000; follower.follow(); flush();
  scroll(max());
  root.scrollHeight += 400; follower.follow(); flush();
  assert.equal(root.scrollTop, max() - 400, 'New output does not pull the reader along');
  follower.toBottom();
  assert.equal(root.scrollTop, max());
  root.scrollHeight += 400; follower.follow(); flush();
  assert.equal(root.scrollTop, max() - 400, 'The jump happens once');
});

test('reports whether more output lies below', t => {
  const {root, flush, scroll, max} = fixture(t);
  const reports = [];
  const follower = scrollFollower(root, {moreBelow: more => reports.push(more)});
  follower.follow(); flush();
  scroll(100);
  follower.toBottom();
  assert.deepEqual(reports, [false, true, false]);
  root.scrollHeight += 50; follower.follow(); flush();
  assert.deepEqual(reports, [false, true, false, true]);
  assert.ok(root.scrollTop < max());
});

test('upward gestures stop a new turn from following', t => {
  for (const gesture of [
    ({fire}) => fire('wheel', {deltaY: -4}),
    ({fire}) => {fire('touchstart', {touches: [{clientY: 100}]}); fire('touchmove', {touches: [{clientY: 106}]});},
    ({fire}) => fire('keydown', {key: 'PageUp'}),
    ({scroll, root}) => scroll(root.scrollTop - 3),
  ]) {
    const context = fixture(t), {root, flush, max} = context;
    const follower = scrollFollower(root);
    follower.followTurn(() => 0); flush();
    root.scrollHeight += 100; follower.follow();
    gesture(context); flush();
    assert.equal(follower.following(), false);
    assert.ok(root.scrollTop < max());
  }
});

test('arrow keys in the composer and shrinking content do not release', t => {
  const {root, flush, fire, max} = fixture(t);
  const follower = scrollFollower(root);
  follower.followTurn(() => 0); flush();
  fire('keydown', {key: 'ArrowUp', target: {closest: () => ({})}});
  assert.equal(follower.following(), true);
  root.scrollHeight -= 200; root.scrollTop = root.scrollTop; fire('scroll');
  assert.equal(follower.following(), true, 'Work folding away clamps the view, which is not the reader scrolling up');
  assert.equal(root.scrollTop, max());
});

test('dispose removes listeners', t => {
  const {root, listeners} = fixture(t);
  scrollFollower(root).dispose();
  assert.deepEqual(Object.keys(listeners), []);
});
