import test from 'node:test';
import assert from 'node:assert/strict';
import {readArchive} from '../src/archive.ts';
import {fixtureEntries, fixtureEpub, zip} from './fixture.mjs';
import {passageSchema, passageContent, bookRoute} from '../src/model.ts';
import {validateIntegrationCard} from '../../integrations/src/bundled.ts';
test('stored and deflated EPUBs preserve original chapter bytes', async () => {
  for (const compress of [true, false]) {
    const entries = fixtureEntries(), files = await readArchive(new Blob([zip(entries, compress)]));
    for (const [name, source] of Object.entries(entries)) assert.equal(new TextDecoder().decode(files[name]), source);
  }
});
test('rejects corrupt, encrypted, traversal and expansion-limit archives', async () => {
  await assert.rejects(readArchive(new Blob(['oops'])), /valid EPUB/);
  const corrupt = fixtureEpub(); corrupt[35] ^= 1;
  await assert.rejects(readArchive(new Blob([corrupt])));
  await assert.rejects(readArchive(new Blob([zip({...fixtureEntries(), '../escape': 'bad'})])), /path/);
  await assert.rejects(readArchive(new Blob([zip({...fixtureEntries(), 'META-INF/encryption.xml': '<encrypted/>'})])), /Encrypted/);
  const oversized = fixtureEpub(), directory = oversized.readUInt32LE(oversized.length - 6); oversized.writeUInt32LE(200 * 1024 * 1024, directory + 24);
  await assert.rejects(readArchive(new Blob([oversized])), /limits/);
});
test('passages validate locations, preserve unknown integrations and match only valid routes', () => {
  const passage = {bookId: 'a'.repeat(64), location: {href: 'EPUB/chapter0.xhtml', element: 4, offset: 0.2}};
  assert.deepEqual(validateIntegrationCard(passageContent(passage)).data, passage);
  assert.throws(() => passageSchema.parse({...passage, location: {...passage.location, offset: 9}}));
  assert.throws(() => validateIntegrationCard(JSON.stringify({integrationId: 'hydra.epub', version: 1, data: {}})));
  assert.equal(validateIntegrationCard(JSON.stringify({integrationId: 'future.reader', version: 2, data: {}})).version, 2);
  assert.equal(bookRoute('hydra-books://library'), 'library'); assert.equal(bookRoute('hydra-books://garbage'), undefined);
  assert.equal(bookRoute('hydra-books://library/highlights'), 'library/highlights'); assert.equal(bookRoute('hydra-books://library/other'), undefined);
});
