// Conversations saved at every released migration, upgraded straight to current.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {hydb} from '@438d/hydb';
import {backups, historicalStores} from '../../app-kit/tests/historical-store.ts';
import {connections, events, migrations, openStore, schema, sessionApprovals, sessionBoards, sessionConnections, sessionEfforts, sessions, turnAttachments, turns, work} from '../server/store.mjs';

// Append a line for each new migration. Never change one: it is what users have.
const released = [
  [null, '1ca60a9741e284c24184e1e42ee7ce22131c5ec3ebe9ade84395b4b571a1bae6'],
  ['0001-session-boards', '205bcca857422d0339919cbb9ab815c2fb5e753a033b553e905cb1179b8dbf3a'],
  ['0002-connectors', '3563d478c7b83b8bfb6b5012c686820cfaaf051c4e5e93fe14cf18a9a1849259'],
  ['0003-session-approvals', 'ef020f2e090720cd2c7304a4bb2d0cc05586a15bdb2a3175a3a03964481cd808'],
  ['0004-turn-attachments', '7bd6125dc480bc9661f1707d0994c761e866523e98ebd9af648759ee214227a6'],
  ['0005-ordered-indexes', '25f9839f8671c24197e1cf3f08cbae55655970646bdb8f9a694ecadc00627603'],
  ['0006-session-efforts', 'a33877150053dde10f6fa6ab6d12edad0a57cfc4c24f48e21050122274a40dfd'],
];
const stores = historicalStores(schema, migrations);
const tables = {agentSessions: sessions, agentTurns: turns, agentWork: work, agentEvents: events, agentSessionBoards: sessionBoards, agentConnections: connections,
  agentSessionConnections: sessionConnections, agentSessionApprovals: sessionApprovals, agentTurnAttachments: turnAttachments, agentSessionEfforts: sessionEfforts};
const rows = {
  agentSessions: [{id: 's1', hostId: 'local', provider: 'codex', model: 'm', folders: ['/project'], title: 'Saved', createdAt: 1, turnCount: 2, cursor: 2, activeTurn: '', resumeId: 'r1'}],
  agentTurns: [1, 2].map(number => ({id: `t${number}`, sessionId: 's1', number, prompt: `Prompt ${number}`, final: 'Answer', status: 'completed', error: '', startedAt: number, endedAt: number, toolCount: 1, finalItemId: 'i1'})),
  agentWork: [1, 2].map(position => ({id: `w${position}`, sessionId: 's1', turnId: 't1', itemId: `i${position}`, position, kind: 'tool', text: 'Tool', status: 'completed', payload: ''})),
  agentEvents: [1, 2].map(sequence => ({id: `e${sequence}`, sessionId: 's1', sequence, data: {type: 'final', text: `Event ${sequence}`}})),
  agentSessionBoards: [{id: 's1', boardId: 'b1', cardId: 'c1'}],
  agentConnections: [{id: 'a1', connectorId: 'google', email: 'me@example.test', state: 'connected'}],
  agentSessionConnections: [{id: 's1', connectionIds: ['a1']}],
  agentSessionApprovals: [{id: 's1', reviewer: 'auto_review'}],
  agentTurnAttachments: [{id: 't2', sessionId: 's1', files: [{id: '00000000-0000-4000-8000-000000000001', name: 'a.txt', size: 1}]}],
  agentSessionEfforts: [{id: 's1', effort: 'high'}],
};

test('released migrations are unchanged', () => {
  assert.deepEqual(stores.map(store => [store.id, store.fingerprint]), released);
  assert.deepEqual(Object.keys(rows).sort(), [...stores.at(-1).tables].sort(), 'Every table has fixture rows');
});
for (const old of stores) for (const engine of ['file', 'lmdb']) test(`upgrades ${engine} data from ${old.id ?? 'the first release'}`, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hydra-agents-history-')), db = path.join(directory, 'db');
  t.after(() => rm(directory, {recursive: true, force: true}));
  const saved = await old.create(db, engine, rows);
  for (let open = 0; open < 2; open++) {
    const store = await openStore(directory);
    try {
      for (const [name, table] of Object.entries(tables))
        assert.deepEqual((await store.database.fetch(hydb.query(table).many())).sort((a, b) => a.id.localeCompare(b.id)), saved[name] ?? [], name);
      // These read through the indexes that 0005 replaced.
      assert.deepEqual((await store.listTurns('s1')).map(turn => turn.number), [2, 1]);
      assert.deepEqual((await store.listWork('t1', 1)).map(item => item.position), [2]);
      assert.deepEqual((await store.listEvents('s1', 1)).map(event => event.sequence), [2]);
    } finally {await store.close();}
  }
  assert.deepEqual(await backups(db), engine === 'lmdb' ? ['lmdb.backup'] : []);
});
