import {dropMemberships, groupBounds, intersects, selectionRect} from '../src/selection';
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


test('app cards persist their installation identity and reject website URLs', () => {
  const board = emptyBoard();
  board.cards.push({...markdown(), kind: 'app', content: 'hydra-app://app-notebook', width: 900, height: 760});
  assert.deepEqual(parseBoard(serializeBoard(board)), board);
  for (const content of ['http://127.0.0.1:4310', 'https://example.com', 'hydra-app://../escape', 'hydra-app://app-notebook?path=/private'])
    assert.equal(cardSchema.safeParse({...board.cards[0], content}).success, false);
  // The URL may carry the app's in-app route so the card reopens on that screen.
  assert.equal(cardSchema.safeParse({...board.cards[0], content: 'hydra-app://app-notebook/notes/42?view=edit'}).success, true);
  assert.equal(cardSchema.safeParse({...board.cards[0], content: 'hydra-app://app-notebook//evil.example'}).success, false);
});

test('groups roundtrip, validate membership, and preserve legacy serialization', () => {
  const board = emptyBoard();
  board.cards = [0, 1].map(i => ({id: crypto.randomUUID(), kind: 'markdown', x: i * 300, y: 40, width: 200, height: 150, content: ''}));
  const legacy = JSON.stringify(board);
  assert.equal(JSON.stringify(parseBoard(legacy)), legacy);
  board.groups = [{id: crypto.randomUUID(), title: 'Ideas', cardIds: board.cards.map(card => card.id)}];
  assert.deepEqual(parseBoard(serializeBoard(board)), board);
  assert.throws(() => parseBoard(JSON.stringify({...board, groups: [...board.groups!, {...board.groups![0], id: crypto.randomUUID()}]})), /group member/);
  assert.throws(() => parseBoard(JSON.stringify({...board, cards: []})), /group member/);
});

test('selection handles reversed drags and group frames follow all member edges', () => {
  const rect = selectionRect({x: 200, y: 250}, {x: -100, y: -50});
  assert.deepEqual(rect, {x: -100, y: -50, width: 300, height: 300});
  assert.equal(intersects(rect, {x: 190, y: 240, width: 200, height: 100}), true);
  assert.equal(intersects(rect, {x: 201, y: 0, width: 200, height: 100}), false);
  assert.deepEqual(groupBounds([{x: -100, y: 20, width: 200, height: 100}, {x: 300, y: -80, width: 250, height: 200}]),
    {x: -120, y: -128, width: 690, height: 268});
});

test('drops accept partial overlap and resolve overlapping groups consistently', () => {
  const frame = {id: 'large', x: 0, y: 0, width: 300, height: 300};
  const card = {id: 'card', x: 0, y: 0, width: 100, height: 100};
  assert.deepEqual(dropMemberships([card], [frame]), [{cardId: 'card', groupId: 'large'}]);
  assert.deepEqual(dropMemberships([{...card, x: 201}], [frame]), [{cardId: 'card', groupId: 'large'}]);
  assert.deepEqual(dropMemberships([{...card, y: -1}], [frame]), [{cardId: 'card', groupId: 'large'}]);
  assert.deepEqual(dropMemberships([{...card, x: 300}], [frame]), []);
  assert.deepEqual(dropMemberships([{...card, y: -100}], [frame]), []);
  assert.deepEqual(dropMemberships([{...card, x: 301}], [frame]), []);
  assert.deepEqual(dropMemberships([card], [frame, {...frame, id: 'small', width: 100, height: 100}]), [{cardId: 'card', groupId: 'small'}]);
});

test('emoji icons roundtrip while legacy boards remain unchanged and invalid icons are rejected', () => {
  const board = emptyBoard();
  assert.deepEqual(parseBoard(serializeBoard(board)), board);
  for (const emoji of ['🍕', '👩🏽‍🍳', '🇺🇸', '1️⃣', '']) {
    assert.equal(parseBoard(serializeBoard({...board, emoji})).emoji, emoji);
  }
  for (const emoji of ['hello', '🍕🍕', '<script>', 'a'.repeat(100)]) {
    assert.throws(() => parseBoard(JSON.stringify({...board, emoji})));
  }
});
