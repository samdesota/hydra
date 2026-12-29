import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {access, mkdir, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {z} from 'zod';
const exec = promisify(execFile);

export const commitSchema = z.string().regex(/^[0-9a-f]{40}$/);
const stateSchema = z.object({commits: z.array(commitSchema).min(1), checkedAt: z.number()});
// Snapshots kept per registry, so one approved a moment ago can still be
// installed after its branch has moved.
const KEEP = 5;

async function fetchFolder(options, signal) {
  const env = {...process.env}; delete env.NODE_OPTIONS;
  // Beside this file in the source and beside the bundled worker in a build.
  const script = fileURLToPath(new URL('./git-fetch.mjs', import.meta.url));
  const {stdout} = await exec(process.execPath, [script, JSON.stringify(options)], {env, signal, timeout: 5 * 60_000}).catch(error => {
    throw new Error(error.killed ? 'Downloading the repository took too long.' : 'Could not download the repository.', {cause: error});
  });
  const reply = JSON.parse(stdout);
  if (reply.error) throw new Error(reply.error);
  return commitSchema.parse(reply.commit);
}

// Snapshots of registry folders in public Git repositories:
// `<directory>/<registry>/<commit>/` plus a `state.json` naming the newest one.
// Only `refresh` uses the network, so reading the catalog works offline.
export function createRemoteRegistries({directory, signal, changed = () => {}}) {
  const folder = registry => path.join(directory, createHash('sha256').update(JSON.stringify([registry.repo, registry.branch ?? null, registry.path])).digest('hex').slice(0, 24));
  const refreshing = new Map(), errors = new Map(), attempts = new Map();
  const load = target => readFile(path.join(target, 'state.json'), 'utf8').then(text => stateSchema.parse(JSON.parse(text))).catch(() => undefined);
  async function update(registry, target) {
    const state = await load(target), known = state?.commits[0];
    const present = known && await access(path.join(target, known)).then(() => true, () => false);
    const commit = await fetchFolder({url: registry.repo, branch: registry.branch, folder: registry.path, destination: target, ...(present ? {known} : {})}, signal);
    const commits = [commit, ...(state?.commits || []).filter(value => value !== commit)].slice(0, KEEP);
    await mkdir(target, {recursive: true});
    const file = path.join(target, 'state.json');
    await writeFile(file + '.tmp', JSON.stringify({commits, checkedAt: Date.now()})); await rename(file + '.tmp', file);
    for (const name of await readdir(target)) if (name !== 'state.json' && !commits.includes(name)) await rm(path.join(target, name), {recursive: true, force: true});
  }
  return {
    async status(registry) {
      const target = folder(registry), state = await load(target);
      return {commit: state?.commits[0] ?? null, checkedAt: state?.checkedAt ?? null, refreshing: refreshing.has(target), ...(errors.has(target) ? {error: errors.get(target)} : {})};
    },
    async snapshot(registry, commit) {
      const target = folder(registry), state = await load(target);
      if (!state?.commits.includes(commit)) throw new Error('This copy of the registry is no longer available. Refresh and try again.');
      return path.join(target, commit);
    },
    lastAttempt: registry => attempts.get(folder(registry)) ?? 0,
    // Never rejects: a failure is part of the status and the last snapshot stays.
    refresh(registry) {
      const target = folder(registry);
      if (!refreshing.has(target)) {
        attempts.set(target, Date.now());
        refreshing.set(target, update(registry, target).then(() => {errors.delete(target);}, error => {errors.set(target, error instanceof Error ? error.message : String(error));})
          .finally(() => {refreshing.delete(target); changed();}));
      }
      return refreshing.get(target);
    },
  };
}
