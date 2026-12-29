import {execFile, spawn} from 'node:child_process';
import {createServer} from 'node:http';
import path from 'node:path';
import {promisify} from 'node:util';
const exec = promisify(execFile);
const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com'};
export const git = async (cwd, ...args) => (await exec('git', args, {cwd, env})).stdout.trim();
export async function commitAll(directory, message = 'Change') {
  await git(directory, 'add', '-A'); await git(directory, 'commit', '-qm', message);
  return git(directory, 'rev-parse', 'HEAD');
}
/** Serves the repositories in `root` over HTTP with Git's own backend. */
export async function serveGit(root) {
  const requests = [], redirects = new Map();
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost'); requests.push(`${request.method} ${url.pathname}`);
    const first = url.pathname.split('/')[1];
    if (redirects.has(first)) return void response.writeHead(301, {location: redirects.get(first) + request.url.slice(first.length + 1)}).end();
    const backend = spawn('git', ['http-backend'], {env: {...env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method, CONTENT_TYPE: request.headers['content-type'] || '', CONTENT_LENGTH: request.headers['content-length'] || '', GIT_PROTOCOL: request.headers['git-protocol'] || ''}});
    request.pipe(backend.stdin); backend.stdin.on('error', () => {});
    let head = Buffer.alloc(0), started = false;
    backend.stdout.on('data', chunk => {
      if (started) return void response.write(chunk);
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n'); if (end < 0) return;
      const headers = Object.fromEntries(head.subarray(0, end).toString().split('\r\n').map(line => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]));
      started = true; response.writeHead(Number.parseInt(headers.status || '200', 10), headers); response.write(head.subarray(end + 4));
    });
    backend.on('close', () => {if (!started) response.writeHead(500); response.end();});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {origin, requests, redirects, url: directory => `${origin}/${path.relative(root, directory)}`, close: () => new Promise(resolve => {server.close(resolve); server.closeAllConnections();})};
}
