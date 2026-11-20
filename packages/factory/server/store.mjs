import {hydb, text} from '@438d/hydb';
import {openStorage, ddl, defineMigration} from '@438d/hydb/node';
import {hyapp} from '@438d/hyapp';
import {z} from 'zod';
import {schema, tasks, counters, inputs, taskQuery, sessions, implementationRuns, reviews} from '../src/model.ts';

// Keep the first migration's historical table shape as new columns are added.
const originalSessions = ddl.addTable(sessions).description;
const sessionsV1 = {...originalSessions, columns: originalSessions.columns.filter(column => !['activity', 'completedTurn', 'readTurn'].includes(column.name))};

export async function openStore(directory) {
  // LMDB with a bounded history window. A legacy file database in this
  // directory is migrated on first open and its hydb.data is kept for rollback.
  const storage = await openStorage({schema, directory, migrations: [
    defineMigration({id: '0001-sessions', steps: [ddl.addTable(sessionsV1)]}),
    defineMigration({id: '0002-agent-activity', steps: [ddl.addColumn('sessions', 'activity', text())]}),
    defineMigration({id: '0003-implementation-reviews', steps: [ddl.addTable(implementationRuns), ddl.addTable(reviews)]}),
    defineMigration({id: '0004-session-unread', steps: [ddl.addColumn('sessions', 'completedTurn', text()), ddl.addColumn('sessions', 'readTurn', text())]}),
  ], gcIntervalMs: 10 * 60_000,
  onGarbageCollection: ({error}) => {if (error) console.error('[factory] Storage garbage collection failed:', error);},
  onLegacyMigration: report => console.log(`[factory] Migrated ${report.import.commits} commits to LMDB`)});
  const database = await hydb.database({schema, storage});
  const principal = z.object({scope: z.literal('local')});
  const writes = hydb.writePolicy(principal);
  const factory = hyapp.commandFactory({principal, defaultPolicy: [writes.allowAll(tasks), writes.allowAll(counters), writes.allowAll(sessions), writes.allowAll(implementationRuns), writes.allowAll(reviews)]});
  const readPolicies = [hydb.readPolicy(principal).allowAll(tasks), hydb.readPolicy(principal).allowAll(counters), hydb.readPolicy(principal).allowAll(sessions), hydb.readPolicy(principal).allowAll(implementationRuns), hydb.readPolicy(principal).allowAll(reviews)];
  async function update(transaction, input, values) {
    const current = await transaction.get(tasks, [input.id]);
    if (!current) throw new Error('This task no longer exists.');
    if (current.revision !== input.revision) throw new Error('This task changed in another window. Close and reopen it before saving.');
    await transaction.update(tasks, [input.id], {...values, revision: current.revision + 1, updatedAt: new Date().toISOString()});
  }
  const registry = hyapp.commandRegistry({
    markSessionRead: factory.define({input: inputs.markSessionRead, async server({transaction}, {id, turnId}) {
      const session = await transaction.get(sessions, [id]);
      if (!session) throw new Error('Session not found.');
      // A delayed acknowledgement must never clear a newer completion.
      if (session.completedTurn === turnId && session.readTurn !== turnId) await transaction.update(sessions, [id], {readTurn: turnId});
    }}),
    createTask: factory.define({input: inputs.createTask, async server({transaction}, {id, ...fields}) {
      // Client-generated identity also makes a repeated create safe after a lost response.
      if (await transaction.get(tasks, [id])) return;
      const counter = await transaction.get(counters, ['task']);
      const number = (counter?.value ?? 0) + 1;
      if (counter) await transaction.update(counters, ['task'], {value: number});
      else await transaction.insert(counters, {id: 'task', value: number});
      const now = new Date().toISOString();
      await transaction.insert(tasks, {id, ...fields, number, labels: [...new Set(fields.labels)], archived: false, revision: 1, createdAt: now, updatedAt: now});
    }}),
    updateTask: factory.define({input: inputs.updateTask, async server({transaction}, {id, revision, ...fields}) {
      await update(transaction, {id, revision}, {...fields, labels: [...new Set(fields.labels)]});
    }}),
    moveTask: factory.define({input: inputs.moveTask, async server({transaction}, input) {
      await update(transaction, input, {status: input.status});
    }}),
    archiveTask: factory.define({input: inputs.archiveTask, async server({transaction}, input) {
      await update(transaction, input, {archived: input.archived});
    }}),
  });
  // Migrate legacy statuses before serving clients, including archived tasks.
  const replacements = new Map([['backlog', 'todo'], ['in_progress', 'ready_to_build']]);
  const legacyTasks = (await database.fetch(taskQuery)).filter(task => replacements.has(task.status));
  if (legacyTasks.length) {
    try {
      await database.transact({principalSchema: principal, principal: {scope: 'local'}, defaultPolicy: [writes.allowAll(tasks), writes.allowAll(counters), writes.allowAll(sessions), writes.allowAll(implementationRuns), writes.allowAll(reviews)]}, async transaction => {
        for (const task of legacyTasks) await update(transaction, task, {status: replacements.get(task.status)});
      });
    } catch (error) {await database.close(); throw error;}
  }
  const gateway = hyapp.gateway({database, principal, registry, readPolicies});
  return {transact: callback => database.transact({principalSchema: principal, principal: {scope: 'local'}, defaultPolicy: [writes.allowAll(tasks), writes.allowAll(counters), writes.allowAll(sessions), writes.allowAll(implementationRuns), writes.allowAll(reviews)]}, callback), database, gateway, session: gateway.forPrincipal({scope: 'local'}), close: () => database.close()};
}
