import {constants} from 'node:fs';
import {cp, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {openStorage, type OpenStorageOptions} from '@438d/hydb/node';

const exists = (file: string) => stat(file).then(() => true, (error: NodeJS.ErrnoException) => {if (error.code === 'ENOENT') return false; throw error;});
// HyDB compares schema fingerprints before it writes anything.
const schemaMismatch = (error: unknown) => error instanceof TypeError && error.message.startsWith('Storage schema does not match the supplied schema');

/** Saved by a later Hydra. Opening it again cannot help; an update can. */
export class NewerStorageError extends Error {
  name = 'NewerStorageError';
}

/**
 * Opens one of Hydra's own stores (packages/browser/docs/migrations.md) and
 * records which migrations it has. When this build brings different ones, the
 * closed database is first cloned to `lmdb.backup`, which replaces the previous
 * backup once they succeed. A database from a newer Hydra is refused with a
 * clear error and left as it is.
 */
export async function openMigratedStorage({name, ...options}: OpenStorageOptions & {name: string}) {
  const file = (suffix: string) => path.join(options.directory, 'lmdb' + suffix);
  const newer = (cause?: unknown) => new NewerStorageError(`Your ${name} were saved by a newer version of Hydra. Update Hydra to open them. Nothing was changed.`, {cause});
  const record = file('.migrations.json'), backup = file('.backup'), pending = file('.backup-pending'), partial = file('.backup-partial');
  const ids = (options.migrations ?? []).map(migration => migration.id);
  const applied: unknown = await readFile(record, 'utf8').then(JSON.parse).catch(() => undefined); // Unknown: back up.
  // A new store has nothing to lose, and HyDB keeps a legacy hydb.data itself.
  const saved = await exists(file(''));
  if (saved && Array.isArray(applied) && applied.some(id => !ids.includes(id))) throw newer();
  const upgrading = saved && JSON.stringify(applied) !== JSON.stringify(ids);
  // After a failed or interrupted attempt the database may be half migrated, so
  // its retry keeps the clone made before the first one.
  if (upgrading && !await exists(pending)) {
    await rm(partial, {recursive: true, force: true});
    await cp(file(''), partial, {recursive: true, mode: constants.COPYFILE_FICLONE});
    await rename(partial, pending);
  }
  let storage;
  try {storage = await openStorage(options);}
  catch (error) {
    if (!saved || !schemaMismatch(error)) throw error;
    await rm(pending, {recursive: true, force: true});
    throw newer(error);
  }
  try {
    if (upgrading) {
      await rm(backup, {recursive: true, force: true});
      await rename(pending, backup);
    } else await rm(pending, {recursive: true, force: true});
    if (JSON.stringify(applied) !== JSON.stringify(ids)) {
      await writeFile(record + '.tmp', JSON.stringify(ids), {mode: 0o600}); await rename(record + '.tmp', record);
    }
    return storage;
  } catch (error) {await storage.close(); throw error;}
}
