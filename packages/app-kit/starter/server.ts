import {hydb, text} from '@438d/hydb';
import {ddl, data, defineMigration} from '@438d/hydb/node';
import {hyapp} from '@438d/hyapp';
import {defineApp, appPrincipal} from '@hydra/app-kit/server';
import {schema, notes, reads, saveInput, deleteInput} from './model.ts';

const factory = hyapp.commandFactory({principal: appPrincipal, defaultPolicy: [hydb.writePolicy(appPrincipal).allowAll(notes)]});
export default defineApp({
  schema,
  // Version 1 had only titles. This ordered migration also runs when upgrading
  // an existing installation; new installations start with the final schema.
  migrations: [defineMigration({id: '0001-note-body', steps: [
    ddl.addColumn('notes', 'body', text()),
    data(async database => {for await (const row of database.scan('notes')) await database.update('notes', [row.id as string], {body: ''});}),
    ddl.changeColumn('notes', 'body', text(), text().notNull()),
  ]})],
  reads, readPolicies: [hydb.readPolicy(appPrincipal).allowAll(notes)],
  commands: hyapp.commandRegistry({
    saveNote: factory.define({input: saveInput, async server({transaction}, input) {
      if (await transaction.get(notes, [input.id])) await transaction.update(notes, [input.id], {title: input.title, body: input.body});
      else await transaction.insert(notes, input);
    }}),
    deleteNote: factory.define({input: deleteInput, async server({transaction}, {id}) {await transaction.delete(notes, [id]);}}),
  }),
  assets: {authorize: principal => principal.userId === 'local'},
});
