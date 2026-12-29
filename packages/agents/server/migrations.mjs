import {ddl, defineMigration} from '@438d/hydb/node';

// Shipped migrations are append-only: never edit, reorder or remove one, and
// never refer to the live tables in store.mjs, whose shape keeps changing. Each
// table is written out as it was when its migration shipped.
// See packages/browser/docs/migrations.md.
const column = (name, dataType, flags = {}) => ({name, dataType, notNull: true, primaryKey: false, ...flags});
const id = column('id', 'text', {primaryKey: true});
const table = (name, columns, indexes = []) => ddl.addTable({name, columns: [id, ...columns], indexes});
const index = (name, ...columns) => ({name, unique: false, columns});

export const migrations = [
  defineMigration({id: '0001-session-boards', steps: [table('agentSessionBoards', [column('boardId', 'text'), column('cardId', 'text')])]}),
  defineMigration({id: '0002-connectors', steps: [
    table('agentConnections', [column('connectorId', 'text'), column('email', 'text'), column('state', 'text')]),
    table('agentSessionConnections', [column('connectionIds', 'json')])]}),
  defineMigration({id: '0003-session-approvals', steps: [table('agentSessionApprovals', [column('reviewer', 'text')])]}),
  defineMigration({id: '0004-turn-attachments', steps: [
    table('agentTurnAttachments', [column('sessionId', 'text'), column('files', 'json')], [index('attachment_session', 'sessionId')])]}),
  // Paged reads (`after`/`before` a sequence, position or number) are bounded
  // index ranges instead of reading every row of the session or turn.
  defineMigration({id: '0005-ordered-indexes', steps: [
    ddl.dropIndex('agentTurns', index('turn_session', 'sessionId')), ddl.addIndex('agentTurns', index('turn_session_number', 'sessionId', 'number')),
    ddl.dropIndex('agentWork', index('work_turn', 'turnId')), ddl.addIndex('agentWork', index('work_turn_position', 'turnId', 'position')),
    ddl.dropIndex('agentEvents', index('event_session', 'sessionId')), ddl.addIndex('agentEvents', index('event_session_sequence', 'sessionId', 'sequence'))]}),
  defineMigration({id: '0006-session-efforts', steps: [table('agentSessionEfforts', [column('effort', 'text')])]}),
];
