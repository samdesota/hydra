import {ddl, defineMigration} from '@438d/hydb/node';
import {text} from '@438d/hydb';

// Shipped migrations are append-only: never edit, reorder or remove one, and
// never refer to the live tables in src/model.ts, whose shape keeps changing.
// See packages/browser/docs/migrations.md.
const column = (name, dataType = 'text', flags = {}) => ({name, dataType, notNull: true, primaryKey: false, ...flags});
const table = (name, columns) => ddl.addTable({name, columns: [column('id', 'id', {primaryKey: true}), ...columns], indexes: []});

export const migrations = [
  defineMigration({id: '0001-sessions', steps: [table('sessions', [column('taskId'), column('kind'), column('state'), column('snapshot', 'json'),
    column('createdAt'), column('updatedAt'), column('endedAt'), column('exitCode', 'integer'), column('error')])]}),
  defineMigration({id: '0002-agent-activity', steps: [ddl.addColumn('sessions', 'activity', text())]}),
  defineMigration({id: '0003-implementation-reviews', steps: [
    table('implementationRuns', [column('taskId'), column('sessionId'), column('state'), column('baseline'), column('context', 'json'),
      column('evidence', 'json'), column('error'), column('createdAt'), column('updatedAt')]),
    table('reviews', [column('taskId'), column('sessionId'), column('state'), column('sourceTree'), column('content', 'json', {notNull: false}),
      column('threadId'), column('stale', 'boolean'), column('error'), column('createdAt'), column('updatedAt')])]}),
  defineMigration({id: '0004-session-unread', steps: [ddl.addColumn('sessions', 'completedTurn', text()), ddl.addColumn('sessions', 'readTurn', text())]}),
];
