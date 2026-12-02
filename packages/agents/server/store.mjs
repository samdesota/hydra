import {hydb, text, integer, json, index} from '@438d/hydb';
import {openStorage, ddl, defineMigration} from '@438d/hydb/node';
import {z} from 'zod';
import {mkdir, readFile, writeFile, rename, open, rm, stat, appendFile} from 'node:fs/promises';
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
}, c => [index('turn_session_number').on(c.sessionId, c.number)]);
export const work = hydb.table('agentWork', {
  id: text().primaryKey(), sessionId: text().notNull(), turnId: text().notNull(), itemId: text().notNull(),
  position: integer().notNull(), kind: text().notNull(), text: text().notNull(), status: text().notNull(),
  payload: text().notNull(),
}, c => [index('work_turn_position').on(c.turnId, c.position)]);
export const events = hydb.table('agentEvents', {
  id: text().primaryKey(), sessionId: text().notNull(), sequence: integer().notNull(), data: json().notNull(),
}, c => [index('event_session_sequence').on(c.sessionId, c.sequence)]);
export const sessionBoards = hydb.table('agentSessionBoards', {id: text().primaryKey(), boardId: text().notNull(), cardId: text().notNull()});
export const sessionApprovals = hydb.table('agentSessionApprovals', {id: text().primaryKey(), reviewer: text().notNull()});
// Reasoning effort for the next turns; empty means the provider's default.
export const sessionEfforts = hydb.table('agentSessionEfforts', {id: text().primaryKey(), effort: text().notNull()});
export const connections = hydb.table('agentConnections', {id: text().primaryKey(), connectorId: text().notNull(), email: text().notNull(), state: text().notNull()});
export const sessionConnections = hydb.table('agentSessionConnections', {id: text().primaryKey(), connectionIds: json().notNull()});
// Files the user attached to a turn's prompt. The bytes live outside the database
// (see attachmentPath); rows keep only metadata. Duplicated sessions share them.
export const turnAttachments = hydb.table('agentTurnAttachments', {id: text().primaryKey(), sessionId: text().notNull(), files: json().notNull()},
  c => [index('attachment_session').on(c.sessionId)]);
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024, MAX_ATTACHMENTS = 10;
const ATTACHMENT_PAGE = 256 * 1024;
export const attachmentFileName = name => name.replace(/[\u0000-\u001f\u007f/\\:]/g, '_').replace(/^\.+/, '').trim().slice(0, 200) || 'file';
export const schema = hydb.schema({sessions, turns, work, events, sessionBoards, connections, sessionConnections, sessionApprovals, sessionEfforts, turnAttachments});
export const migrations = [defineMigration({id: '0001-session-boards', steps: [ddl.addTable(sessionBoards)]}),
  defineMigration({id: '0002-connectors', steps: [ddl.addTable(connections), ddl.addTable(sessionConnections)]}),
  defineMigration({id: '0003-session-approvals', steps: [ddl.addTable(sessionApprovals)]}),
  defineMigration({id: '0004-turn-attachments', steps: [ddl.addTable(turnAttachments)]}),
  // Paged reads (`after`/`before` a sequence, position or number) are bounded
  // index ranges instead of reading every row of the session or turn.
  defineMigration({id: '0005-ordered-indexes', steps: [
    ddl.dropIndex('agentTurns', {name: 'turn_session', unique: false, columns: ['sessionId']}), ddl.addIndex(turns, 'turn_session_number'),
    ddl.dropIndex('agentWork', {name: 'work_turn', unique: false, columns: ['turnId']}), ddl.addIndex(work, 'work_turn_position'),
    ddl.dropIndex('agentEvents', {name: 'event_session', unique: false, columns: ['sessionId']}), ddl.addIndex(events, 'event_session_sequence')]}),
  defineMigration({id: '0006-session-efforts', steps: [ddl.addTable(sessionEfforts)]})];
const principal = z.object({scope: z.literal('local')});
const writes = hydb.writePolicy(principal);
export async function openStore(directory) {
  await mkdir(directory, {recursive: true, mode: 0o700});
  const payloadDirectory = path.join(directory, 'payloads');
  await mkdir(payloadDirectory, {recursive: true, mode: 0o700});
  const attachmentDirectory = path.join(directory, 'attachments'), staging = path.join(attachmentDirectory, '.staging');
  // Uploads never span a worker restart, so anything staged earlier was abandoned.
  await rm(staging, {recursive: true, force: true});
  await mkdir(staging, {recursive: true, mode: 0o700});
  // LMDB with a bounded history window. A legacy file database in db/ is
  // migrated on first open and its hydb.data is kept for rollback.
  const storage = await openStorage({schema, directory: path.join(directory, 'db'), migrations, gcIntervalMs: 10 * 60_000,
    onGarbageCollection: ({error}) => {if (error) console.error('[agents] Storage garbage collection failed:', error);},
    onLegacyMigration: report => console.log(`[agents] Migrated ${report.import.commits} commits to LMDB`)});
  const database = await hydb.database({schema, storage});
  // Listeners learn which sessions gained events once those events are committed,
  // so conversation pages can read them without polling.
  const eventListeners = new Set();
  const transact = async callback => {
    const appended = new Set();
    const result = await database.transact({principalSchema: principal, principal: {scope: 'local'},
      defaultPolicy: [sessions, turns, work, events, sessionBoards, sessionApprovals, sessionEfforts, connections, sessionConnections, turnAttachments].map(table => writes.allowAll(table))},
      tx => callback(new Proxy(tx, {get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== 'insert') return typeof value === 'function' ? value.bind(target) : value;
        return (table, row) => {if (table === events) appended.add(row.sessionId); return value.call(target, table, row);};
      }})));
    for (const sessionId of appended) for (const listener of eventListeners) {
      try {listener(sessionId);} catch (error) {console.error('[agents] Event listener failed:', error);}
    }
    return result;
  };
  const get = (table, id) => database.fetch(hydb.query(table).where(r => r.id.eq(id)).one());
  const safeName = id => {if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid payload ID'); return path.join(payloadDirectory, id);};
  const uuid = id => {if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new Error('Invalid attachment ID.'); return id;};
  const attachmentPath = file => path.join(attachmentDirectory, uuid(file.id), attachmentFileName(file.name));
  // Turn rows stay unchanged; attachments are joined in wherever turns are returned.
  async function withAttachments(rows) {
    return Promise.all(rows.map(async turn => {
      const row = await get(turnAttachments, turn.id);
      return row ? {...turn, attachments: row.files} : turn;
    }));
  }
  return {
    directory, database, transact, get, withAttachments, attachmentPath,
    onEvents(listener) {eventListeners.add(listener); return () => eventListeners.delete(listener);},
    attachmentDirectories: async sessionId => (await database.fetch(hydb.query(turnAttachments).where(r => r.sessionId.eq(sessionId)).many()))
      .flatMap(row => row.files.map(file => path.dirname(attachmentPath(file)))),
    // Uploads arrive as sequential base64 pages over the bridge and are staged
    // until a turn claims them.
    async stageAttachment(id, offset, data) {
      const file = path.join(staging, uuid(id));
      const size = offset ? await stat(file).then(info => info.size, () => -1) : 0;
      if (size !== offset) throw new Error('Invalid attachment upload offset.');
      const bytes = Buffer.from(data, 'base64');
      if (offset + bytes.length > MAX_ATTACHMENT_BYTES) throw new Error(`Attachments must be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MiB.`);
      if (offset) await appendFile(file, bytes); else await writeFile(file, bytes, {mode: 0o600});
      return {size: offset + bytes.length};
    },
    async claimAttachment(file) {
      const source = path.join(staging, uuid(file.id)), target = attachmentPath(file);
      const existing = await stat(target).catch(() => undefined);
      if (existing) return existing.size;
      const {size} = await stat(source).catch(() => {throw new Error(`${file.name} was not uploaded. Attach it again.`);});
      await mkdir(path.dirname(target), {recursive: true, mode: 0o700});
      await rename(source, target);
      return size;
    },
    async readAttachment(file, offset = 0) {
      const handle = await open(attachmentPath(file), 'r');
      try {
        const {size} = await handle.stat();
        const buffer = Buffer.alloc(Math.min(ATTACHMENT_PAGE, Math.max(0, size - offset)));
        const {bytesRead} = await handle.read(buffer, 0, buffer.length, offset);
        return {base64: buffer.subarray(0, bytesRead).toString('base64'), next: offset + bytesRead, size};
      } finally {await handle.close();}
    },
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
    listTurns: async (id, before = Number.MAX_SAFE_INTEGER) => withAttachments(await database.fetch(hydb.query(turns)
      .where(r => r.sessionId.eq(id).and(r.number.lt(before))).orderBy(r => r.number.desc()).limit(30).many())),
    // Every turn of a session, oldest first, for transcript reads.
    sessionTurns: id => database.fetch(hydb.query(turns).where(r => r.sessionId.eq(id)).orderBy(r => r.number.asc()).many()),
    listWork: (id, after = 0) => database.fetch(hydb.query(work)
      .where(r => r.turnId.eq(id).and(r.position.gt(after))).orderBy(r => r.position.asc()).limit(100).many()),
    listEvents: (id, after) => database.fetch(hydb.query(events)
      .where(r => r.sessionId.eq(id).and(r.sequence.gt(after))).orderBy(r => r.sequence.asc()).limit(100).many()),
    close: () => database.close(),
  };
}
