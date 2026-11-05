import assert from 'node:assert/strict';
import {test} from 'node:test';
import {layoutMindmap, mindmapSchema, removeBranch, type Mindmap} from '../src/mindmap';
import {emptyBoard, parseBoard, serializeBoard, cardSchema} from '../src/model';
const root = {id: 'root', label: 'Central idea', parent: null};
const tree: Mindmap = {nodes: [root, ...Array.from({length: 6}, (_, i) => ({id: `b${i}`, label: `Branch ${i}`, parent: 'root'})), {id: 'leaf', label: 'Leaf', parent: 'b0'}]};
test('mindmaps reject missing parents, duplicate roots and cycles, and roundtrip', () => {
  for (const nodes of [[], [root, root], [root, {id: 'x', label: '', parent: 'missing'}], [root, {id: 'x', label: '', parent: 'y'}, {id: 'y', label: '', parent: 'x'}]]) assert.equal(mindmapSchema.safeParse({nodes}).success, false);
  const board = emptyBoard(); board.cards.push({id: crypto.randomUUID(), kind: 'mindmap', content: JSON.stringify(tree), x: 0, y: 0, width: 400, height: 300});
  assert.deepEqual(parseBoard(serializeBoard(board)), board);
  assert.equal(cardSchema.safeParse({...board.cards[0], content: '{}'}).success, false);
  assert.deepEqual(removeBranch(tree, 'b0').nodes.map(n => n.id), ['root', 'b1', 'b2', 'b3', 'b4', 'b5']);
});
test('radial layout is deterministic and separates balanced, uneven and deep trees', () => {
  for (const fixture of [tree, {nodes: [root, ...Array.from({length: 100}, (_, i) => ({id: `n${i}`, label: 'Long label '.repeat(10), parent: i < 50 ? 'root' : 'n0'}))]}, {nodes: [root, ...Array.from({length: 199}, (_, i) => ({id: `n${i}`, label: '', parent: i ? `n${i - 1}` : 'root'}))]}]) {
    const layout = layoutMindmap(fixture);
    assert.deepEqual(layout, layoutMindmap(fixture));
    assert.equal(layout.nodes[0].x, layout.width / 2); assert.equal(layout.nodes[0].y, layout.height / 2);
    for (const a of layout.nodes) for (const b of layout.nodes) if (a.id !== b.id) assert.ok(Math.abs(a.x - b.x) >= (a.width + b.width) / 2 || Math.abs(a.y - b.y) >= (a.height + b.height) / 2 + 32, `${a.id} overlaps ${b.id}`);
  }
  const layout = layoutMindmap(tree);
  assert.ok(layout.nodes.some(n => n.x < layout.width / 2)); assert.ok(layout.nodes.some(n => n.x > layout.width / 2));
  assert.ok(layout.nodes.some(n => n.y < layout.height / 2)); assert.ok(layout.nodes.some(n => n.y > layout.height / 2));
});
