import assert from 'node:assert/strict';
import {test} from 'node:test';
import {agentCreateCardSchema, emptyBoard, parseBoard, serializeBoard, type Card} from '../src/model';
import {applyChange} from '../src/schema';
import {linkContent, parseLink, pastedUrl, toBrowserCard, toLinkCard, typedUrl} from '../src/link-card';

const browser = (content = 'https://example.com/article?id=7#part'): Card => ({id: crypto.randomUUID(), kind: 'browser', x: 40, y: 60, width: 520, height: 480, content});

test('pasted text becomes a link only when it is exactly one HTTP(S) URL', () => {
  assert.equal(pastedUrl('  https://example.com/a?b=c  '), 'https://example.com/a?b=c');
  assert.equal(pastedUrl('http://localhost:3000/'), 'http://localhost:3000/');
  for (const text of ['', 'hello world', 'see https://example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'example.com', '{"format":"hydra-whiteboard-selection"}'])
    assert.equal(pastedUrl(text), undefined, text);
  assert.equal(typedUrl('example.com/page'), 'https://example.com/page');
  assert.equal(typedUrl('not a url'), undefined);
});

test('link cards validate their URL and thumbnail, and roundtrip in portable boards', () => {
  const board = emptyBoard(), asset = {id: crypto.randomUUID(), name: 'thumb.png', data: 'data:image/png;base64,AAAA'};
  const link: Card = {id: crypto.randomUUID(), kind: 'link', x: 0, y: 0, width: 320, height: 300, assetId: asset.id,
    content: linkContent({url: 'https://example.com/', title: ' Example ', description: 'A page.'})};
  board.assets.push(asset); board.cards.push(link);
  assert.deepEqual(parseBoard(serializeBoard(board)), board);
  assert.deepEqual(parseLink(link.content), {url: 'https://example.com/', title: 'Example', description: 'A page.'});
  assert.throws(() => parseBoard(JSON.stringify({...board, cards: [{...link, content: linkContent({url: 'https://example.com/'}).replace('https:', 'javascript:')}]})), /HTTP\(S\) URL/);
  assert.throws(() => parseBoard(JSON.stringify({...board, cards: [{...link, content: 'https://example.com'}]})), /Link card content/);
  assert.throws(() => parseBoard(JSON.stringify({...board, assets: []})), /Link thumbnail/);
  assert.ok(agentCreateCardSchema.safeParse({kind: 'link', x: 0, y: 0, width: 320, height: 300, content: link.content}).success);
});

test('converting a browser pane to a web link and back preserves the URL, identity, position and group', () => {
  let board = emptyBoard();
  const pane = browser();
  board = applyChange(board, {type: 'putCard', id: board.id, card: pane});
  const other = crypto.randomUUID();
  board = applyChange(board, {type: 'putCard', id: board.id, card: {...pane, id: other, x: 900}});
  board = applyChange(board, {type: 'putGroup', id: board.id, group: {id: crypto.randomUUID(), title: 'Reading', cardIds: board.cards.map(card => card.id)}});
  const asset = {id: crypto.randomUUID(), name: 'shot.png', data: 'data:image/png;base64,AAAA'};
  board = applyChange(board, {type: 'putCard', id: board.id, asset, card: toLinkCard(pane, {title: 'Article', description: 'About things.'}, asset.id)});
  const link = board.cards.find(card => card.id === pane.id)!;
  assert.equal(link.kind, 'link');
  assert.deepEqual([link.x, link.y], [pane.x, pane.y]);
  assert.equal(parseLink(link.content)?.url, pane.content);
  assert.equal(parseLink(link.content)?.title, 'Article');
  assert.ok(board.assets.some(item => item.id === asset.id));
  board = applyChange(board, {type: 'putCard', id: board.id, card: toBrowserCard(link)});
  const restored = board.cards.find(card => card.id === pane.id)!;
  assert.equal(restored.kind, 'browser');
  assert.equal(restored.content, pane.content);
  assert.deepEqual(board.groups?.[0].cardIds.sort(), [pane.id, other].sort());
  // The inline thumbnail is no longer referenced once the card is a pane again.
  assert.ok(!board.assets.some(item => item.id === asset.id));
  assert.throws(() => toLinkCard(browser('about:blank')), /web pages/);
});
