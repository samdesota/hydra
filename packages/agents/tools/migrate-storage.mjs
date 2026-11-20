#!/usr/bin/env node
// Moves a Hydra profile's HyDB file databases (Agents/db, Agents/whiteboards and
// each installed app's db) to LMDB ahead of launch, so the first launch of a
// build using openStorage does not migrate on startup.
//
//   node packages/agents/tools/migrate-storage.mjs --profile <dir> [--dry-run <scratch>] [--backup <dir>]
//
// Live mode requires Hydra to be closed. It clones every hydb.data (APFS
// copy-on-write) into the backup directory with SHA-256 checksums before
// migrating. Migration never modifies hydb.data, which stays for rollback:
// delete the new lmdb/ directory to return to it with an older build.
// --dry-run clones each database into <scratch> and migrates the clone there,
// leaving the profile untouched; use it while Hydra is running.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {copyFile, constants, lstat, mkdir, readFile, readdir, stat, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {defaultRetention, migrateFileStorage, openStorage} from '@438d/hydb/node';
import {linkHostPackages, hostModulesDirectory} from '../../app-kit/tools/dependencies.mjs';
import {schema as agentsSchema, migrations as agentsMigrations} from '../server/store.mjs';
import {schema as whiteboardSchema} from '../../whiteboard/src/schema.ts';
import {migrations as whiteboardMigrations} from '../../whiteboard/server/migrations.ts';

const {values} = parseArgs({options: {profile: {type: 'string'}, 'dry-run': {type: 'string'}, backup: {type: 'string'}}});
if (!values.profile) throw new Error('Usage: migrate-storage.mjs --profile <dir> [--dry-run <scratch>] [--backup <dir>]');
const profile = path.resolve(values.profile), agents = path.join(profile, 'Default', 'Agents');
const dryRun = values['dry-run'] && path.resolve(values['dry-run']);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const exists = file => stat(file).then(() => true, error => {if (error.code === 'ENOENT') return false; throw error;});
const sha256 = async file => {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
};
const seconds = start => `${((performance.now() - start) / 1000).toFixed(1)}s`;
const size = file => execFileSync('du', ['-sh', file]).toString().split('\t')[0].trim();

if (!dryRun) {
  // A running browser or worker would keep writing the file database.
  const processes = execFileSync('ps', ['-axww', '-o', 'pid=,command=']).toString().split('\n')
    .filter(line => line.includes(profile) && !line.includes('migrate-storage.mjs')
      // Detached terminal hosts outlive Hydra to keep sessions alive; they never open HyDB.
      && !line.includes('--hydra-terminal-host'));
  if (processes.length) throw new Error(`Close Hydra first; these processes use the profile:\n${processes.join('\n')}`);
}

async function appDefinition(id, scratch) {
  const record = JSON.parse(await readFile(path.join(agents, 'apps', 'registry', `${id}.json`), 'utf8'));
  const installed = path.join(agents, 'apps', 'packages', record.revision);
  // Load a copy whose host packages resolve to this tool's HyDB: schemas use
  // module-local symbols. The installed package is never modified.
  const copy = path.join(scratch, 'apps', id), modules = path.join(copy, 'node_modules');
  await mkdir(modules, {recursive: true});
  await copyFile(path.join(installed, 'server.mjs'), path.join(copy, 'server.mjs'));
  const own = path.join(installed, 'node_modules'), info = await lstat(own).catch(() => undefined);
  if (info?.isDirectory()) for (const name of await readdir(own)) await symlink(path.join(own, name), path.join(modules, name));
  await linkHostPackages(modules, hostModulesDirectory());
  const {default: definition} = await import(pathToFileURL(path.join(copy, 'server.mjs')).href);
  return {name: `app ${record.manifest?.name ?? id}`, schema: definition.schema, migrations: definition.migrations};
}

const scratch = dryRun ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.logs', `migrate-storage-${stamp}`);
const targets = [
  {name: 'agents', directory: path.join(agents, 'db'), schema: agentsSchema, migrations: agentsMigrations},
  {name: 'whiteboards', directory: path.join(agents, 'whiteboards'), schema: whiteboardSchema, migrations: whiteboardMigrations},
];
const instances = path.join(agents, 'apps', 'instances');
for (const id of await readdir(instances).catch(() => [])) {
  if (!await exists(path.join(instances, id, 'db', 'hydb.data'))) continue;
  if (!await exists(path.join(agents, 'apps', 'registry', `${id}.json`))) {console.log(`skip ${id}: no registry record`); continue;}
  targets.push({...await appDefinition(id, scratch), directory: path.join(instances, id, 'db')});
}

const backup = !dryRun && path.resolve(values.backup ?? path.join(profile, '..', 'backups', `lmdb-cutover-${stamp}`));
const results = [];
for (const target of targets) {
  const source = path.join(target.directory, 'hydb.data');
  if (await exists(path.join(target.directory, 'lmdb'))) {console.log(`${target.name}: already LMDB, skipped`); continue;}
  if (!await exists(source)) {console.log(`${target.name}: no hydb.data, skipped`); continue;}
  const relative = path.relative(profile, target.directory);
  let sourceDirectory = target.directory, destination = path.join(target.directory, 'lmdb');
  if (dryRun) {
    sourceDirectory = path.join(dryRun, relative);
    destination = path.join(sourceDirectory, 'lmdb');
    await mkdir(sourceDirectory, {recursive: true});
    await copyFile(source, path.join(sourceDirectory, 'hydb.data'), constants.COPYFILE_FICLONE);
  } else {
    const copy = path.join(backup, relative, 'hydb.data');
    await mkdir(path.dirname(copy), {recursive: true});
    await copyFile(source, copy, constants.COPYFILE_FICLONE);
    const digest = await sha256(source);
    if (await sha256(copy) !== digest) throw new Error(`Backup checksum mismatch for ${source}`);
    await writeFile(path.join(path.dirname(copy), 'hydb.data.sha256'), `${digest}  hydb.data\n`);
    console.log(`${target.name}: backed up to ${copy}`);
  }
  console.log(`${target.name}: migrating ${size(path.join(sourceDirectory, 'hydb.data'))}…`);
  const start = performance.now();
  const report = await migrateFileStorage({sourceDirectory, destinationDirectory: destination, schema: target.schema,
    migrations: target.migrations, retention: defaultRetention});
  const migrated = seconds(start);
  const reopened = performance.now();
  const storage = await openStorage({schema: target.schema, directory: sourceDirectory, migrations: target.migrations});
  await storage.close();
  const opened = seconds(reopened);
  // The import verified each table's full scan on the main branch.
  const rows = Object.fromEntries(report.import.queries.find(query => query.branch === 'main').results
    .filter(result => result.query.endsWith(':all') && result.query.split(':').length === 2)
    .map(result => [result.query.slice(0, -':all'.length), result.rows]));
  results.push({database: target.name, before: size(path.join(sourceDirectory, 'hydb.data')), after: size(destination),
    commits: report.import.commits, migrate: migrated, reopen: opened});
  console.log(`${target.name}: done in ${migrated}; rows ${JSON.stringify(rows)}`);
}
console.table(results);
console.log(dryRun ? `Dry run complete in ${dryRun}; the profile was not modified.`
  : `Migrated. Backups: ${backup}. Each original hydb.data is kept; delete its lmdb/ directory to roll back.`);
