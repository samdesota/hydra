import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {openStore, events} from '../server/store.mjs';
import {configureAgentEventWake, configureAgentTransport, watch} from '../src/client.ts';

test('committed event inserts notify their sessions; rolled-back ones do not', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hydra-agent-events-'));
  const store = await openStore(directory);
  t.after(async () => {await store.close(); await rm(directory, {recursive: true, force: true});});
  const notified = [];
  const stop = store.onEvents(id => notified.push(id));
  await store.transact(async tx => {
    for (const sequence of [1, 2]) await tx.insert(events, {id: `a-${sequence}`, sessionId: 'a', sequence, data: {}});
    await tx.insert(events, {id: 'b-1', sessionId: 'b', sequence: 1, data: {}});
  });
  assert.deepEqual(notified.sort(), ['a', 'b']);
  await assert.rejects(store.transact(async tx => {
    await tx.insert(events, {id: 'c-1', sessionId: 'c', sequence: 1, data: {}});
    throw new Error('abort');
  }), /abort/);
  assert.deepEqual(notified.sort(), ['a', 'b']);
  stop();
  // Paged reads stay correct through the (sessionId, sequence) index.
  for (let sequence = 3; sequence <= 12; sequence++) await store.transact(tx => tx.insert(events, {id: `a-${sequence}`, sessionId: 'a', sequence, data: {}}));
  assert.deepEqual((await store.listEvents('a', 9)).map(event => event.sequence), [10, 11, 12]);
  assert.deepEqual((await store.listEvents('b', 0)).map(event => event.sequence), [1]);
});

test('watch reads on pushed notices and stops polling once push is confirmed', async () => {
  let stored = [], reads = 0;
  configureAgentTransport({async request(requestPath) {
    reads++;
    const after = Number(new URL(requestPath, 'http://x').searchParams.get('after'));
    return stored.filter(event => event.sequence > after);
  }});
  const listeners = new Set();
  let live = false;
  configureAgentEventWake({live: () => live, subscribe(id, listener) {listeners.add(listener); return () => listeners.delete(listener);}});
  const received = [], abort = new AbortController();
  const watching = watch('s', 0, abort.signal, event => received.push(event.sequence));
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  // Before confirmation it polls at the old cadence.
  await wait(400);
  assert.ok(reads >= 3, `polled ${reads} times`);
  live = true; await wait(200);
  const settled = reads; await wait(500);
  assert.equal(reads, settled, 'no reads without a notice');
  stored = [{sequence: 1, type: 'session', title: 'x'}];
  for (const listener of listeners) listener();
  await wait(50);
  assert.deepEqual(received, [1]);
  abort.abort(); await watching;
  assert.equal(listeners.size, 0, 'watch unsubscribes');
});
