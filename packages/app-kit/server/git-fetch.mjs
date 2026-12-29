// Downloads one folder of a public Git repository at the tip of a branch. Runs
// as its own process (remote-registry.mjs), so unpacking never holds up the
// worker, and needs no Git on the computer. Prints one line of JSON:
// {commit} when `<destination>/<commit>` holds the folder, or {error}.
//   node git-fetch.mjs '{"url", "branch"?, "folder", "destination", "known"?}'
import fs from 'node:fs';
import {mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import git from 'isomorphic-git';
import {remoteUrl} from './remote-url.mjs';

const MAX_DOWNLOAD = 256 * 1024 * 1024, MAX_FILES = 4096, MAX_SIZE = 64 * 1024 * 1024;

let downloaded = 0;
async function* limited(body) {
  for await (const chunk of body || []) {
    downloaded += chunk.length;
    if (downloaded > MAX_DOWNLOAD) throw new Error('The repository is too large to download.');
    yield chunk;
  }
}
// Redirects (a renamed repository, for example) must stay on allowed addresses.
const http = {async request({url, method = 'GET', headers = {}, body}) {
  const chunks = [];
  for await (const chunk of body || []) chunks.push(chunk);
  const payload = chunks.length ? Buffer.concat(chunks) : undefined;
  for (let hop = 0; hop < 5; hop++) {
    const response = await fetch(url, {method, headers, body: payload, redirect: 'manual'});
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) return {url, method, statusCode: response.status, statusMessage: response.statusText, headers: Object.fromEntries(response.headers), body: limited(response.body)};
    await response.body?.cancel();
    const next = new URL(location, url);
    remoteUrl(next.origin + next.pathname);
    url = next.href;
  }
  throw new Error('The repository redirects too many times.');
}};

async function resolve(url, branch) {
  const ref = branch ? `refs/heads/${branch}` : 'HEAD';
  const refs = await git.listServerRefs({http, url, prefix: ref});
  const found = refs.find(value => value.ref === ref);
  if (!found) throw new Error(branch ? `The repository has no branch named ${branch}.` : 'The repository is empty.');
  return found.oid;
}
async function download({url, branch, folder, destination}) {
  await mkdir(destination, {recursive: true, mode: 0o700});
  const temporary = await mkdtemp(path.join(destination, 'partial-'));
  try {
    const gitdir = path.join(temporary, 'git'), output = path.join(temporary, 'files');
    await git.init({fs, gitdir, bare: true});
    const {fetchHead: commit} = await git.fetch({fs, http, gitdir, url, ...(branch ? {ref: `refs/heads/${branch}`} : {}), depth: 1, singleBranch: true, tags: false});
    const cache = {};
    let files = 0, size = 0;
    async function write(oid, filepath, target) {
      const {tree} = await git.readTree({fs, gitdir, cache, oid, ...(filepath ? {filepath} : {})});
      await mkdir(target, {recursive: true, mode: 0o700});
      for (const entry of tree) {
        // Names come from the repository: never let one leave its folder.
        if (!entry.path || /[/\\\0]/.test(entry.path) || ['.', '..', '.git'].includes(entry.path.toLowerCase())) throw new Error(`Unsupported file name in the registry: ${entry.path}`);
        const file = path.join(target, entry.path);
        if (entry.type === 'tree') {await write(entry.oid, undefined, file); continue;}
        if (entry.type !== 'blob' || entry.mode === '120000') continue; // Links and submodules are left out.
        const {blob} = await git.readBlob({fs, gitdir, cache, oid: entry.oid});
        size += blob.length;
        if (++files > MAX_FILES || size > MAX_SIZE) throw new Error('The registry folder is too large.');
        await writeFile(file, blob);
      }
    }
    await write(commit, folder, output).catch(error => {
      throw error.code === 'NotFoundError' || error.code === 'ObjectTypeError' ? new Error(`The repository has no folder named ${folder}.`) : error;
    });
    // Complete or absent: a snapshot folder is never half written.
    await rm(path.join(destination, commit), {recursive: true, force: true});
    await rename(output, path.join(destination, commit));
    return commit;
  } finally {await rm(temporary, {recursive: true, force: true});}
}
function explain(error) {
  const status = error?.data?.statusCode;
  if (status === 401 || status === 403 || status === 404) return 'The repository was not found, or it is private. Only public repositories can be used.';
  if (error instanceof TypeError && error.message === 'fetch failed') return 'Could not reach the repository. Check the address and your connection.';
  return error instanceof Error ? error.message : String(error);
}
try {
  const options = JSON.parse(process.argv[2]), url = remoteUrl(options.url);
  const tip = await resolve(url, options.branch);
  console.log(JSON.stringify({commit: tip === options.known ? tip : await download({...options, url})}));
} catch (error) {
  console.log(JSON.stringify({error: explain(error)}));
}
