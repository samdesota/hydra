import {test} from 'node:test';
import assert from 'node:assert/strict';
import {idleDecision, notificationEvents} from '../src/notification-events.ts';

const session = (activity, state = 'running') => ({id: 's1', taskId: 't1', state, activity});
const run = state => ({id: 'r1', taskId: 't1', sessionId: 's1', state});
const review = state => ({id: 'r1', taskId: 't1', sessionId: 's1', state});
const snap = (sessions = [], runs = [], reviews = []) => ({sessions, runs, reviews});

test('the first snapshot is a baseline and never notifies', () => {
  assert.deepEqual(notificationEvents(undefined, snap([session('idle')], [], [review('ready')])), []);
});

test('a working session that goes idle or waiting notifies', () => {
  assert.deepEqual(notificationEvents(snap([session('working')]), snap([session('idle')])).map(event => event.kind), ['idle']);
  assert.deepEqual(notificationEvents(snap([session('working')]), snap([session('waiting')])).map(event => event.kind), ['waiting']);
  assert.deepEqual(notificationEvents(snap([session('idle')]), snap([session('idle')])), []);
  assert.deepEqual(notificationEvents(snap([session('starting')]), snap([session('idle')])), []);
  assert.deepEqual(notificationEvents(snap([session('working')]), snap([session('idle', 'exited')])), []);
});

test('a finished summary notifies once', () => {
  assert.deepEqual(notificationEvents(snap([], [], [review('generating')]), snap([], [], [review('ready')])).map(event => event.kind), ['summary_ready']);
  assert.deepEqual(notificationEvents(snap([], [], [review('queued')]), snap([], [], [review('failed')])).map(event => event.kind), ['summary_failed']);
  assert.deepEqual(notificationEvents(snap([], [], [review('ready')]), snap([], [], [review('ready')])), []);
  assert.deepEqual(notificationEvents(snap(), snap([], [], [review('ready')])), []);
});

test('idle after submitting an implementation defers to the summary notification', () => {
  assert.equal(idleDecision('s1', snap([session('idle')])), 'notify');
  assert.equal(idleDecision('s1', snap([session('idle')], [run('ready')])), 'notify');
  assert.equal(idleDecision('s1', snap([session('idle')], [run('implementing')])), 'wait');
  assert.equal(idleDecision('s1', snap([session('idle')], [run('reviewing')], [review('queued')])), 'suppress');
  assert.equal(idleDecision('s1', snap([session('idle')], [run('ready')], [review('generating')])), 'suppress');
  assert.equal(idleDecision('s1', snap([session('working')])), 'suppress');
});
