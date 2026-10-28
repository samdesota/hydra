import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cardSchema, resizeCard, emptyBoard, boardIdFromUrl, boardUrl, parseBoard, serializeBoard, previewUrl, type Card} from '../src/model';
const markdown = (): Card => ({id: crypto.randomUUID(), kind: 'markdown', content: '# Hello', x: 10, y: 20, width: 340, height: 300});
test('portable board roundtrip includes images and code, and rejects broken assets', () => {
  const board = emptyBoard();
  const asset = {id: crypto.randomUUID(), name: 'image.png', data: 'data:image/png;base64,AAAA'};
  board.assets.push(asset);
  board.cards.push(markdown(), {...markdown(), kind: 'code', content: '<button>Hello</button>'}, {...markdown(), kind: 'image', assetId: asset.id});
  assert.deepEqual(parseBoard(serializeBoard(board)), board);
  assert.equal(boardIdFromUrl(boardUrl(board.id)), board.id);
  assert.equal(boardIdFromUrl('https://example.com'), undefined);
  assert.equal(boardIdFromUrl('hydra-whiteboard://invalid'), undefined);
  assert.throws(() => serializeBoard({...board, assets: []}), /Image asset/);
  assert.throws(() => serializeBoard({...board, cards: [board.cards[0], board.cards[0]]}), /Duplicate/);
  assert.throws(() => serializeBoard({...board, assets: [{...asset, data: 'data:image/svg+xml;base64,AAAA'}]}));
});
test('code preview policy precedes user content and disables networking and child frames', () => {
  const code = '<script>parent.document.body.textContent="bad"</script>';
  const url = previewUrl(code);
  assert.ok(url.startsWith('data:text/html;charset=utf-8,'));
  const document = decodeURIComponent(url.split(',').slice(1).join(','));
  assert.ok(document.indexOf('Content-Security-Policy') < document.indexOf(code));
  for (const policy of ["connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'"]) assert.ok(document.includes(policy));
});

test('exported conversations retain geometry and title without local session access', () => {
  const board = emptyBoard(), sessionId = crypto.randomUUID();
  board.cards.push({...markdown(), kind: 'conversation', sessionId, content: 'Launch discussion'});
  const exported = parseBoard(serializeBoard(board));
  assert.equal(exported.cards[0].sessionId, undefined);
  assert.equal(exported.cards[0].content, 'Launch discussion');
  assert.equal(exported.cards[0].width, board.cards[0].width);
  assert.equal(board.cards[0].sessionId, sessionId);
});

test('notes resize to zero and roundtrip below the old limits; other cards retain their bounds', () => {
  for (const [width, height] of [[100, 50], [0, 0], [0.5, 0.25]]) {
    const board = {...emptyBoard(), cards: [{...markdown(), width, height}]};
    assert.deepEqual(parseBoard(serializeBoard(board)), board);
    assert.deepEqual(resizeCard('markdown', width, height), {width, height});
  }
  assert.deepEqual(resizeCard('markdown', -20, -10), {width: 0, height: 0});
  assert.deepEqual(resizeCard('markdown', 3000, 3000), {width: 2400, height: 2400});
  for (const kind of ['image', 'code', 'conversation'] as const) {
    assert.deepEqual(resizeCard(kind, 0, 0), {width: 220, height: 160});
    assert.equal(cardSchema.safeParse({...markdown(), kind, width: 10}).success, false);
  }
  assert.equal(cardSchema.safeParse({...markdown(), width: -1}).success, false);
});

test('browser cards retain URL and geometry in portable boards', () => {
  const board = emptyBoard();
  board.cards.push({...markdown(), kind: 'browser', content: 'https://example.com/research', width: 640, height: 480});
  assert.deepEqual(parseBoard(serializeBoard(board)), board);
  assert.deepEqual(resizeCard('browser', 10, 10), {width: 220, height: 160});
});

test('browser cards reject executable and malformed saved URLs', () => {
  for (const content of ['javascript:alert(1)', 'data:text/html,test', 'not a URL'])
    assert.equal(cardSchema.safeParse({...markdown(), kind: 'browser', content}).success, false);
});
