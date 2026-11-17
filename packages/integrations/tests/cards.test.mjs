import test from 'node:test';
import assert from 'node:assert/strict';
import {integrationCardContent, integrationCardKind, parseIntegrationCard} from '../src/registry.ts';
import {integrationCardDefinition, validateIntegrationCard} from '../src/bundled.ts';
import {highlightCardContent, passageContent} from '../../epub/src/model.ts';

const bookId = 'b'.repeat(64), location = {href: 'EPUB/chapter1.xhtml', element: 3, offset: 0.25};
const highlight = {id: 'abcdef0123456789', bookId, href: location.href, start: 10, end: 42, text: 'Fear of blushing is easy to cure.', color: 'green', note: 'Private note', location, created: 1, updated: 2};

test('cards without a kind keep their existing format and default kind', () => {
  const content = passageContent({bookId, location});
  assert.equal(JSON.parse(content).kind, undefined);
  assert.equal(integrationCardKind(validateIntegrationCard(content)), 'default');
  assert.equal(integrationCardContent({integrationId: 'hydra.epub', kind: 'default', version: 1, data: {bookId, location}}), content);
});
test('integrations register several card kinds with their own validation and size', () => {
  const content = highlightCardContent(highlight), value = validateIntegrationCard(content);
  assert.equal(value.kind, 'highlight');
  // The note lives with the highlight, never in the card.
  assert.deepEqual(value.data, {bookId, highlightId: highlight.id, text: highlight.text, color: 'green', location});
  assert.deepEqual(integrationCardDefinition(value), {...integrationCardDefinition(value), width: 340, height: 160});
  assert.throws(() => validateIntegrationCard(JSON.stringify({integrationId: 'hydra.epub', kind: 'highlight', version: 1, data: {bookId, location}})));
  assert.throws(() => parseIntegrationCard(JSON.stringify({integrationId: 'hydra.epub', kind: 'Bad Kind', version: 1, data: {}})));
});
test('unknown kinds are preserved for a readable fallback', () => {
  const value = validateIntegrationCard(JSON.stringify({integrationId: 'hydra.epub', kind: 'future', version: 1, data: {anything: true}}));
  assert.equal(integrationCardDefinition(value), undefined);
  assert.equal(integrationCardDefinition({integrationId: 'hydra.epub', kind: 'toString'}), undefined);
});
