import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {hydb, text, integer, json, index} from '@438d/hydb';
import {openNodeStorage, describeSchema, schemaFingerprint} from '@438d/hydb/node';
import {z} from 'zod';
import {openStore, sessions, sessionBoards, sessionApprovals} from '../server/store.mjs';

// The tables as first released, before later migrations changed their indexes.
const turns = hydb.table('agentTurns', {
  id: text().primaryKey(), sessionId: text().notNull(), number: integer().notNull(), prompt: text().notNull(),
  final: text().notNull(), status: text().notNull(), error: text().notNull(), startedAt: integer().notNull(),
  endedAt: integer().notNull(), toolCount: integer().notNull(), finalItemId: text().notNull(),
}, c => [index('turn_session').on(c.sessionId)]);
const work = hydb.table('agentWork', {
  id: text().primaryKey(), sessionId: text().notNull(), turnId: text().notNull(), itemId: text().notNull(),
  position: integer().notNull(), kind: text().notNull(), text: text().notNull(), status: text().notNull(),
  payload: text().notNull(),
}, c => [index('work_turn').on(c.turnId)]);
const events = hydb.table('agentEvents', {
  id: text().primaryKey(), sessionId: text().notNull(), sequence: integer().notNull(), data: json().notNull(),
}, c => [index('event_session').on(c.sessionId)]);

test('upgrades the pre-whiteboard database, preserving conversations and payloads across restarts', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hydra-agent-upgrade-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const schema = hydb.schema({sessions, turns, work, events});
  assert.equal(schemaFingerprint(describeSchema(schema)), '1ca60a9741e284c24184e1e42ee7ce22131c5ec3ebe9ade84395b4b571a1bae6');
  const storage = await openNodeStorage({schema, directory: path.join(directory, 'db')});
  const old = await hydb.database({schema, storage});
  const principal = z.object({scope: z.literal('local')});
  const writes = hydb.writePolicy(principal);
  const session = {id:'session', hostId:'local', provider:'codex', model:'model', folders:['/project'], title:'Saved conversation', createdAt:1, turnCount:1, cursor:1, activeTurn:'', resumeId:'provider-resume-id'};
  const turn = {id:'turn', sessionId:session.id, number:1, prompt:'Saved prompt', final:'Saved answer', status:'complete', error:'', startedAt:1, endedAt:2, toolCount:1, finalItemId:'answer'};
  const item = {id:'item', sessionId:session.id, turnId:turn.id, itemId:'tool', position:1, kind:'tool', text:'Saved tool', status:'complete', payload:'payload'};
  const event = {id:'event', sessionId:session.id, sequence:1, data:{type:'final', text:'Saved answer'}};
  try {
    await old.transact({principalSchema:principal, principal:{scope:'local'}, defaultPolicy:[sessions,turns,work,events].map(table=>writes.allowAll(table))}, async tx => {
      for (const [table,row] of [[sessions,session],[turns,turn],[work,item],[events,event]]) await tx.insert(table,row);
    });
  } finally {await old.close();}
  await mkdir(path.join(directory,'payloads'));
  await writeFile(path.join(directory,'payloads/payload'), 'saved tool payload');
  await writeFile(path.join(directory,'payloads/checkpoint-session'), '["provider checkpoint"]');
  const legacy = await readFile(path.join(directory, 'db/hydb.data'));
  for (let reopen=0; reopen<2; reopen++) {
    const store=await openStore(directory);
    // The file database moves to LMDB on first open; the original stays for rollback.
    assert.deepEqual((await readdir(path.join(directory, 'db'))).filter(name => name !== 'hydb.data.checkpoint').sort(), ['hydb.data', 'lmdb', 'lmdb.migrations.json']);
    assert.ok(legacy.equals(await readFile(path.join(directory, 'db/hydb.data'))));
    try {
      assert.deepEqual(await store.get(sessions,session.id), session);
      assert.deepEqual(await store.listTurns(session.id), [turn]);
      assert.deepEqual(await store.listWork(turn.id), [item]);
      assert.deepEqual(await store.listEvents(session.id,0), [event]);
      assert.deepEqual(await store.checkpoint(session.id), ['provider checkpoint']);
      assert.equal(await readFile(path.join(directory,'payloads/payload'),'utf8'), 'saved tool payload');
      if (!reopen) {
        assert.equal(await store.get(sessionBoards,session.id), null);
        await store.transact(async tx => {
          await tx.insert(sessionBoards,{id:session.id,boardId:'board',cardId:'card'});
          await tx.insert(sessionApprovals,{id:session.id,reviewer:'auto_review'});
        });
      }
      assert.deepEqual(await store.get(sessionBoards,session.id),{id:session.id,boardId:'board',cardId:'card'});
      assert.deepEqual(await store.get(sessionApprovals,session.id),{id:session.id,reviewer:'auto_review'});
    } finally {await store.close();}
  }
});
