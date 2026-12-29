import {id, text, json} from '@438d/hydb';
import {ddl, data, defineMigration} from '@438d/hydb/node';
import {parseBoard} from '../src/model.ts';

// Shipped migrations are append-only: never edit, reorder or remove one, and
// never refer to the live tables in src/schema.ts, whose shape keeps changing.
// See packages/browser/docs/migrations.md.
const key = (name: string) => ({name, dataType: 'id', notNull: true, primaryKey: true});
const contentTable = (name: string) => ddl.addTable({name, columns: [key('whiteboardId'), key('id'), {name: 'data', dataType: 'json', notNull: true, primaryKey: false}], indexes: []});
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

// Each step is durable and resumable. Keep the old document until the complete
// conversion has committed; the original commits also remain in HyDB history.
export const migrations = [defineMigration({id: '0001-whiteboard-placements', steps: [
  ddl.addColumn('whiteboards', 'whiteboardId', id()),
  ddl.addColumn('whiteboards', 'title', text()),
  ddl.addColumn('whiteboards', 'emoji', text()),
  ddl.addColumn('whiteboards', 'cardIds', json<string[]>()),
  ddl.addColumn('whiteboards', 'assetIds', json<string[]>()),
  ddl.addColumn('whiteboards', 'groupIds', json<string[]>()),
  contentTable('whiteboardPlacements'), contentTable('whiteboardAssets'), contentTable('whiteboardGroups'),
  data(async database => {
    for await (const row of database.scan('whiteboards')) {
      const board = parseBoard(String(row.document));
      if (board.id !== row.id) throw new Error('Whiteboard document identity mismatch');
      await database.update('whiteboards', [board.id], {whiteboardId: board.id, title: board.title, emoji: board.emoji ?? null,
        cardIds: board.cards.map(card => card.id), assetIds: board.assets.map(asset => asset.id), groupIds: board.groups?.map(group => group.id) ?? null});
      for (const [table, items] of [['whiteboardPlacements', board.cards], ['whiteboardAssets', board.assets], ['whiteboardGroups', board.groups ?? []]] as const)
        for (const item of items) await database.insert(table, {whiteboardId: board.id, id: item.id, data: plain(item)});
    }
  }),
  ddl.changeColumn('whiteboards', 'whiteboardId', id(), id().notNull()),
  ddl.changeColumn('whiteboards', 'title', text(), text().notNull()),
  ddl.changeColumn('whiteboards', 'cardIds', json<string[]>(), json<string[]>().notNull()),
  ddl.changeColumn('whiteboards', 'assetIds', json<string[]>(), json<string[]>().notNull()),
  ddl.dropColumn('whiteboards', 'document', text().notNull()),
]})];
