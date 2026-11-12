import {hydb, text, integer, json, index} from '@438d/hydb';
import {openNodeStorage, ddl, defineMigration} from '@438d/hydb/node';
import {z} from 'zod';
import {mkdir, readFile, writeFile, rename, open} from 'node:fs/promises';
import path from 'node:path';

export const sessions = hydb.table('agentSessions', {
  id: text().primaryKey(), hostId: text().notNull(), provider: text().notNull(), model: text().notNull(),
  folders: json().notNull(), title: text().notNull(), createdAt: integer().notNull(),
  turnCount: integer().notNull(), cursor: integer().notNull(), activeTurn: text().notNull(), resumeId: text().notNull(),
});
export const turns = hydb.table('agentTurns', {
  id: text().primaryKey(), sessionId: text().notNull(), number: integer().notNull(), prompt: text().notNull(),
  final: text().notNull(), status: text().notNull(), error: text().notNull(), startedAt: integer().notNull(),
  endedAt: integer().notNull(), toolCount: integer().notNull(), finalItemId: text().notNull(),
}, c => [index('turn_session').on(c.sessionId)]);
export const work = hydb.table('agentWork', {
  id: text().primaryKey(), sessionId: text().notNull(), turnId: text().notNull(), itemId: text().notNull(),
  position: integer().notNull(), kind: text().notNull(), text: text().notNull(), status: text().notNull(),
  payload: text().notNull(),
}, c => [index('work_turn').on(c.turnId)]);
export const events = hydb.table('agentEvents', {
  id: text().primaryKey(), sessionId: text().notNull(), sequence: integer().notNull(), data: json().notNull(),
}, c => [index('event_session').on(c.sessionId)]);
export const sessionBoards = hydb.table('agentSessionBoards', {id: text().primaryKey(), boardId: text().notNull(), cardId: text().notNull()});
export const sessionApprovals = hydb.table('agentSessionApprovals', {id: text().primaryKey(), reviewer: text().notNull()});
export const connections = hydb.table('agentConnections', {id: text().primaryKey(), connectorId: text().notNull(), email: text().notNull(), state: text().notNull()});
export const sessionConnections = hydb.table('agentSessionConnections', {id: text().primaryKey(), connectionIds: json().notNull()});
const schema = hydb.schema({sessions, turns, work, events, sessionBoards, connections, sessionConnections, sessionApprovals});
const migrations = [defineMigration({id: '0001-session-boards', steps: [ddl.addTable(sessionBoards)]}),
  defineMigration({id: '0002-connectors', steps: [ddl.addTable(connections), ddl.addTable(sessionConnections)]}),
  defineMigration({id: '0003-session-approvals', steps: [ddl.addTable(sessionApprovals)]})];
const principal = z.object({scope: z.literal('local')});
const writes = hydb.writePolicy(principal);
export async function openStore(directory) {
  await mkdir(directory, {recursive: true, mode: 0o700});
  const payloadDirectory = path.join(directory, 'payloads');
  await mkdir(payloadDirectory, {recursive: true, mode: 0o700});
  const storage = await openNodeStorage({schema, directory: path.join(directory, 'db'), migrations});
  const database = await hydb.database({schema, storage});
  const transact = callback => database.transact({principalSchema: principal, principal: {scope: 'local'},
    defaultPolicy: [sessions, turns, work, events, sessionBoards, sessionApprovals, connections, sessionConnections].map(table => writes.allowAll(table))}, callback);
  const get = (table, id) => database.fetch(hydb.query(table).where(r => r.id.eq(id)).one());
  const safeName = id => {if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid payload ID'); return path.join(payloadDirectory, id);};
  return {
    directory, database, transact, get,
    async payload(id, data) {
      const file = safeName(id);
      await writeFile(file + '.tmp', JSON.stringify(data, null, 2), {mode: 0o600});
      await rename(file + '.tmp', file);
    },
    async readPayload(id, offset = 0) {
      const file = await open(safeName(id), 'r');
      try {
        const {size} = await file.stat();
        const buffer = Buffer.alloc(Math.min(65536, Math.max(0, size - offset)));
        const {bytesRead} = await file.read(buffer, 0, buffer.length, offset);
        // Base64 preserves UTF-8 characters split across byte pages.
        return {base64: buffer.subarray(0, bytesRead).toString('base64'), next: offset + bytesRead, size};
      } finally {await file.close();}
    },
    async checkpoint(id, value) {
      if (value !== undefined) return this.payload('checkpoint-' + id, value);
      return JSON.parse(await readFile(safeName('checkpoint-' + id), 'utf8').catch(e => {if (e.code === 'ENOENT') return '[]'; throw e;}));
    },
    async completedSessions() {
      const rows = await database.fetch(hydb.query(turns).where(r => r.status.eq('completed'))
        .select(r => ({sessionId: r.sessionId, number: r.number})).many());
      const completed = {};
      for (const row of rows) completed[row.sessionId] = Math.max(completed[row.sessionId] || 0, row.number);
      return completed;
    },
    activeSessions: async () => (await database.fetch(hydb.query(sessions).where(r => r.activeTurn.ne('')).many())).map(row => row.id),
    listSessions: () => database.fetch(hydb.query(sessions).orderBy(r => r.createdAt.desc()).limit(100).many()),
    listTurns: (id, before = Number.MAX_SAFE_INTEGER) => database.fetch(hydb.query(turns)
      .where(r => r.sessionId.eq(id).and(r.number.lt(before))).orderBy(r => r.number.desc()).limit(30).many()),
    listWork: (id, after = 0) => database.fetch(hydb.query(work)
      .where(r => r.turnId.eq(id).and(r.position.gt(after))).orderBy(r => r.position.asc()).limit(100).many()),
    listEvents: (id, after) => database.fetch(hydb.query(events)
      .where(r => r.sessionId.eq(id).and(r.sequence.gt(after))).orderBy(r => r.sequence.asc()).limit(100).many()),
    close: () => database.close(),
  };
}
