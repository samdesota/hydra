// Rebuilds a store exactly as an earlier Hydra left it, from the migration chain.
// Each step's schema fingerprint is pinned by the store's own test, so editing a
// shipped migration fails there instead of silently changing these databases.
import {readdir} from 'node:fs/promises';
import {hydb, id, text, integer, json, boolean, index, storageMutation} from '@438d/hydb';
import {deriveMigrationFingerprints, describeSchema, openNodeStorage, openStorage, schemaFingerprint, type TableDescription} from '@438d/hydb/node';

const types: Record<string, () => any> = {id, text, integer, json, boolean};
function historicalTable({name, columns, indexes}: TableDescription): any {
  const build = Object.fromEntries(columns.map(column => {
    let value = types[column.dataType]!();
    if (column.primaryKey) value = value.primaryKey(); else if (column.notNull) value = value.notNull();
    return [column.name, value];
  }));
  if (indexes.some(item => item.unique)) throw new Error('Unique indexes are not rebuilt yet.');
  return hydb.table(name, build, ((c: any) => indexes.map(item => (index(item.name) as any).on(...item.columns.map(column => c[column])))) as any);
}
export type Rows = Record<string, Record<string, unknown>[]>;
export type HistoricalStore = {id: string | null; fingerprint: string; tables: string[]; create(directory: string, engine: 'file' | 'lmdb', rows: Rows): Promise<Rows>};
/** The base schema and then each migration's result, oldest first. */
export function historicalStores(schema: any, migrations: readonly any[]): HistoricalStore[] {
  return deriveMigrationFingerprints(schema, migrations).map(node => {
    const tables = Object.fromEntries(node.description.map(table => [table.name, historicalTable(table)]));
    const old = hydb.schema(tables) as any;
    if (schemaFingerprint(describeSchema(old)) !== node.fingerprint) throw new Error(`Could not rebuild the schema of ${node.migrationId ?? 'the first release'}`);
    return {id: node.migrationId, fingerprint: node.fingerprint, tables: Object.keys(tables),
      /** Saves the given rows, limited to the tables and columns that existed; returns what was saved. */
      async create(directory, engine, rows) {
        const saved = Object.fromEntries(node.description.map(table => [table.name, (rows[table.name] ?? []).map(row =>
          Object.fromEntries(table.columns.map(column => [column.name, row[column.name] ?? null])))]));
        const storage = await (engine === 'file' ? openNodeStorage : openStorage)({schema: old, directory});
        await storage.commit({expectedHead: await storage.head(), mutations: Object.entries(saved).flatMap(([name, values]) => values.map(row => storageMutation.insert(tables[name], row as any)))} as any);
        await storage.close();
        return saved;
      }};
  });
}
/** Hydra's backup folders beside a store. */
export const backups = async (directory: string) => (await readdir(directory)).filter(name => name.startsWith('lmdb.backup')).sort();
