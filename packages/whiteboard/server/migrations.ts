import {id, text, json} from '@438d/hydb';
import {ddl, data, defineMigration} from '@438d/hydb/node';
import {placements, assets, groups} from '../src/schema.ts';
import {parseBoard} from '../src/model.ts';
import {boardRecords, metadata} from '../src/records.ts';

// Each step is durable and resumable. Keep the old document until the complete
// conversion has committed; the original commits also remain in HyDB history.
export const migrations = [defineMigration({id: '0001-whiteboard-placements', steps: [
  ddl.addColumn('whiteboards', 'whiteboardId', id()),
  ddl.addColumn('whiteboards', 'title', text()),
  ddl.addColumn('whiteboards', 'emoji', text()),
  ddl.addColumn('whiteboards', 'cardIds', json<string[]>()),
  ddl.addColumn('whiteboards', 'assetIds', json<string[]>()),
  ddl.addColumn('whiteboards', 'groupIds', json<string[]>()),
  ddl.addTable(placements), ddl.addTable(assets), ddl.addTable(groups),
  data(async database => {
    for await (const row of database.scan('whiteboards')) {
      const board = parseBoard(String(row.document));
      if (board.id !== row.id) throw new Error('Whiteboard document identity mismatch');
      await database.update('whiteboards', [board.id], metadata(board));
      for (const record of boardRecords(board)) {
        if (record.table !== 'boards') await database.insert({placements: 'whiteboardPlacements', assets: 'whiteboardAssets', groups: 'whiteboardGroups'}[record.table], record.row);
      }
    }
  }),
  ddl.changeColumn('whiteboards', 'whiteboardId', id(), id().notNull()),
  ddl.changeColumn('whiteboards', 'title', text(), text().notNull()),
  ddl.changeColumn('whiteboards', 'cardIds', json<string[]>(), json<string[]>().notNull()),
  ddl.changeColumn('whiteboards', 'assetIds', json<string[]>(), json<string[]>().notNull()),
  ddl.dropColumn('whiteboards', 'document', text().notNull()),
]})];
