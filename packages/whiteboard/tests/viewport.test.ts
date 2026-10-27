import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createViewportStore, defaultViewport} from '../src/viewport';

test('viewport roundtrips across store lifetimes, isolates boards, and persists reset', () => {
  const data = new Map<string, string>();
  const storage = () => ({getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => {data.set(key, value);}});
  const store = createViewportStore(storage);
  const first = {pan: {x: -123.5, y: 456}, zoom: 1.44};
  const second = {pan: {x: 50, y: -60}, zoom: .25};
  assert.deepEqual(store.read('a'), defaultViewport());
  store.write('a', first); store.write('b', second);
  const reopened = createViewportStore(storage);
  assert.deepEqual(reopened.read('a'), first);
  assert.deepEqual(reopened.read('b'), second);
  reopened.read('a').pan.x = 999;
  assert.deepEqual(reopened.read('a'), first);
  reopened.write('a', defaultViewport());
  assert.deepEqual(createViewportStore(storage).read('a'), defaultViewport());
  assert.deepEqual(createViewportStore(storage).read('b'), second);
});

test('invalid persisted viewports safely use the default', () => {
  for (const raw of ['{', 'null', '{}', '42', '{"pan":{"x":null,"y":0},"zoom":1}',
    '{"pan":{"x":0,"y":0},"zoom":0.1}', '{"pan":{"x":0,"y":0},"zoom":3}',
    '{"pan":{"x":1e400,"y":0},"zoom":1}']) {
    const store = createViewportStore(() => ({getItem: () => raw, setItem() {}}));
    assert.deepEqual(store.read('a'), defaultViewport(), raw);
  }
});

test('unavailable storage retains the latest viewport in memory and rejects invalid writes', () => {
  const store = createViewportStore(() => {throw new Error('Storage unavailable');});
  assert.deepEqual(store.read('a'), defaultViewport());
  const view = {pan: {x: -20, y: 30}, zoom: 2};
  store.write('a', view);
  store.write('a', {...view, zoom: NaN});
  store.write('a', {...view, pan: {x: Infinity, y: 0}});
  assert.deepEqual(store.read('a'), view);
  view.pan.x = 99;
  assert.equal(store.read('a').pan.x, -20);
});
