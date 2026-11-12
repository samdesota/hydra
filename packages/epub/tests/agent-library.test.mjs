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
  assert.deepEqual(context.tools.map(tool => tool.name), ['import_epub', 'list_highlights']);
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

test('browser-mirrored highlights are readable by agents with book and text filters', async t => {
  const directory = await mkdtemp('/tmp/hydra-agent-highlights-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  const library = await openAgentEpubLibrary(directory);
  const context = library.context('session', new AbortController().signal, {folders: []});
  const url = new URL('https://agent.invalid/epubs/highlights');
  const read = async input => JSON.parse((await context.call('list_highlights', input)).content[0].text);
  assert.deepEqual(await read({}), {total: 0, highlights: []});
  const bookA = 'a'.repeat(64), bookB = 'b'.repeat(64);
  const record = (id, bookId, book, text, note, created) => ({id, bookId, book, author: 'Ada', chapter: 'One', text, note, color: 'green', created, updated: created});
  await library.request(['highlights'], {replace: true, highlights: [record('h1aaaaaa', bookA, 'Attention', 'The quiet shore', '', 1000)]}, url);
  await library.request(['highlights'], {replace: false, highlights: [record('h2bbbbbb', bookB, 'Maps', 'A map of small things', 'Remember this', 2000)]}, url);
  const all = await read({});
  assert.equal(all.total, 2);
  assert.deepEqual(all.highlights.map(item => item.id), ['h2bbbbbb', 'h1aaaaaa']);
  assert.equal(all.highlights[0].note, 'Remember this'); assert.equal(all.highlights[0].book, 'Maps');
  assert.equal(all.highlights[0].created, new Date(2000).toISOString());
  assert.equal('note' in all.highlights[1], false);
  assert.deepEqual((await read({book: 'attention'})).highlights.map(item => item.id), ['h1aaaaaa']);
  assert.deepEqual((await read({book: bookB})).highlights.map(item => item.id), ['h2bbbbbb']);
  assert.deepEqual((await read({query: 'remember'})).highlights.map(item => item.id), ['h2bbbbbb']);
  assert.equal((await read({limit: 1})).highlights.length, 1);
  // A replacing snapshot removes highlights deleted in the browser.
  await library.request(['highlights'], {replace: true, highlights: [record('h2bbbbbb', bookB, 'Maps', 'A map of small things', 'Edited', 2000)]}, url);
  assert.deepEqual((await read({})).highlights.map(item => item.note), ['Edited']);
  await assert.rejects(library.request(['highlights'], {replace: true, highlights: [{id: 'x'}]}, url), /Invalid highlight/);
  assert.equal((await read({})).total, 1);
  // The mirror is not mistaken for a staged EPUB import.
  assert.deepEqual(await library.request([], undefined, new URL('https://agent.invalid/epubs')), []);
});
