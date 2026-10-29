import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, realpath, writeFile, rm, symlink} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {openStore, sessions, turns} from '../server/store.mjs';
import {createService} from '../server/service.mjs';
import {openBoardStore} from '../../whiteboard/server/store.ts';
import {emptyBoard} from '../../whiteboard/src/model.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const json = result => JSON.parse(result.content[0].text);
for (const attached of [false, true]) test(`whiteboard workspace supports local attachments and resume (attached folder: ${attached})`, async t => {
  const directory = await realpath(await mkdtemp('/tmp/hydra-attachment-workspace-'));
  const store = await openStore(path.join(directory, 'agents'));
  const boards = await openBoardStore(path.join(directory, 'boards'));
  const sessionId = randomUUID(), board = emptyBoard(), cardId = randomUUID();
  board.cards.push({id: cardId, sessionId, kind: 'conversation', content: '', x: 0, y: 0, width: 400, height: 300});
  await boards.request({type: 'import', input: {version: 1, revision: 0, boards: [board]}});
  const binding = {boardId: board.id, cardId};
  const selected = path.join(directory, 'selected'); await mkdir(selected);
  const folders = attached ? [selected] : [];
  const workspace = path.join(store.directory, 'empty', sessionId);
  const outside = path.join(directory, 'outside.png'); await writeFile(outside, png);
  let runs = 0, digest;
  const adapters = {codex: {async *run({session, cwd, whiteboard}) {
    runs++;
    assert.deepEqual(session.folders, [...folders, workspace]);
    assert.equal(cwd, attached ? selected : workspace);
    assert.ok(whiteboard.overview.includes(JSON.stringify(workspace)));
    const filename = path.join(workspace, 'original.png');
    if (runs === 1) {
      await writeFile(filename, png);
      await symlink(outside, path.join(workspace, 'escape.png'));
    }
    for (const filename of [outside, path.join(workspace, 'escape.png')])
      await assert.rejects(whiteboard.call('import_whiteboard_file', {path: filename}), /authorized/);
    const imported = json(await whiteboard.call('import_whiteboard_file', {path: filename}));
    if (runs === 1) digest = imported.sha256;
    else assert.equal(imported.sha256, digest);
    const assetId = imported.assetId;
    const image = json(await whiteboard.call('create_whiteboard_card', {kind: 'image', assetId, content: 'Original', x: 500, y: 0, width: 300, height: 200}));
    assert.equal((await whiteboard.call('view_whiteboard_image', {id: image.id})).content[1].data, png.toString('base64'));
    yield {type: 'final', text: 'Imported'};
  }}};
  let service = await createService(store, adapters, boards.readBoard, boards.mutateCard, boards);
  t.after(async () => {await service.close(); await store.close(); await boards.close(); await rm(directory, {recursive: true, force: true});});
  async function settled(id) {
    for (let i = 0; i < 200; i++) {
      const turn = await store.get(turns, id);
      if (turn?.status !== 'running') {assert.equal(turn.status, 'completed', turn.error); return;}
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Turn did not settle');
  }
  const first = randomUUID();
  await service.create({sessionId, id: first, provider: 'codex', model: '', folders, prompt: 'Import image', whiteboard: binding});
  await settled(first);
  assert.deepEqual((await store.get(sessions, sessionId)).folders, folders);
  assert.ok(!(await store.listWork(first)).some(item => item.kind === 'approval'));
  await service.close();
  service = await createService(store, adapters, boards.readBoard, boards.mutateCard, boards);
  const second = randomUUID(); await service.send(sessionId, {id: second, prompt: 'Reuse image'}); await settled(second);
  assert.equal(runs, 2);
});
