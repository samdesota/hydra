import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createViewportStore, defaultViewport, fitViewport} from '../src/viewport';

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
    '{"pan":{"x":0,"y":0},"zoom":0}', '{"pan":{"x":0,"y":0},"zoom":3}',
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


test('fit centers cards at 100% and contains oversized groups below 25%', () => {
  assert.deepEqual(fitViewport({x: 100, y: -50, width: 400, height: 300}, 1000, 800),
    {zoom: 1, pan: {x: 200, y: 300}});
  for (const rect of [{x: -200, y: 500, width: 6000, height: 400}, {x: 50, y: -800, width: 400, height: 6000}]) {
    const view = fitViewport(rect, 1000, 800);
    assert.ok(view.zoom < .25);
    assert.ok(rect.width * view.zoom <= 968 && rect.height * view.zoom <= 768);
    assert.equal(view.pan.x + (rect.x + rect.width / 2) * view.zoom, 500);
    assert.equal(view.pan.y + (rect.y + rect.height / 2) * view.zoom, 400);
  }
});

test('combined transform follows a moving anchor and pans at both zoom limits', async () => {
  const {transformViewport} = await import('../src/viewport');
  const view = {pan: {x: -40, y: 70}, zoom: .8};
  const anchor = {x: 240, y: 190};
  const move = {x: 30, y: -20};
  for (const scale of [1, 1.5, .01, 100]) {
    const next = transformViewport(view, scale, anchor, move);
    assert.ok(next.zoom >= .25 && next.zoom <= 2);
    assert.ok(Math.abs((anchor.x + move.x - next.pan.x) / next.zoom - (anchor.x - view.pan.x) / view.zoom) < 1e-9);
    assert.ok(Math.abs((anchor.y + move.y - next.pan.y) / next.zoom - (anchor.y - view.pan.y) / view.zoom) < 1e-9);
  }
});

test('center content fits every card and group, and ignores empty boards', async () => {
  const {fitContent} = await import('../src/viewport');
  assert.equal(fitContent([], 1000, 800), undefined);
  assert.deepEqual(fitContent([{x: 5000, y: 4000, width: 200, height: 100}, {x: 5300, y: 4100, width: 100, height: 200}], 1000, 800),
    fitViewport({x: 5000, y: 4000, width: 400, height: 300}, 1000, 800));
});

test('center shortcut matches physical Shift-1 only', async () => {
  const {isCenterShortcut} = await import('../src/viewport');
  const key = {code: 'Digit1', shiftKey: true, metaKey: false, ctrlKey: false, altKey: false};
  assert.ok(isCenterShortcut(key));
  for (const change of [{shiftKey: false}, {metaKey: true}, {ctrlKey: true}, {altKey: true}, {code: 'Digit2'}])
    assert.ok(!isCenterShortcut({...key, ...change}));
});
