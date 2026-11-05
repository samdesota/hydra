import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {openAgentEpubLibrary} from '../server/library.mjs';
import {fixtureEpub} from './fixture.mjs';

test('agent imports validate workspace scope and stream staged EPUBs to the library', async t => {
  const directory = await mkdtemp('/tmp/hydra-agent-epub-'), workspace = path.join(directory, 'workspace');
  await mkdir(workspace);
  t.after(() => rm(directory, {recursive: true, force: true}));
  const file = path.join(workspace, 'attention.epub'), bytes = fixtureEpub(); await writeFile(file, bytes);
  const library = await openAgentEpubLibrary(path.join(directory, 'staged'));
  const signal = new AbortController().signal, context = library.context('session', signal, {folders: [workspace]});
  assert.deepEqual(context.tools.map(tool => tool.name), ['import_epub']);
  const result = await context.call('import_epub', {path: file}), imported = JSON.parse(result.content[0].text);
  assert.equal(imported.imported, true); assert.equal(imported.book, 'attention.epub');
  const outside = path.join(directory, 'outside.epub'); await writeFile(outside, bytes);
  await assert.rejects(context.call('import_epub', {path: outside}), /authorized/);
  const pending = await library.request([], undefined, new URL('https://agent.invalid/epubs'));
  assert.equal(pending.length, 1); assert.equal(pending[0].id, imported.id);
  const chunks = []; let offset = 0;
  while (offset < pending[0].size) {
    const chunk = await library.request([imported.id], undefined, new URL(`https://agent.invalid/epubs/${imported.id}?offset=${offset}`));
    chunks.push(Buffer.from(chunk.data, 'base64')); offset = chunk.next;
  }
  assert.deepEqual(Buffer.concat(chunks), bytes);
  await library.request([imported.id, 'complete'], {ok: true}, new URL(`https://agent.invalid/epubs/${imported.id}/complete`));
  assert.deepEqual(await library.request([], undefined, new URL('https://agent.invalid/epubs')), []);
  await assert.rejects(readFile(path.join(directory, 'staged', `${imported.id}.epub`)));
});
