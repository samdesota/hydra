// A registry repository is a local folder or the address of a public Git repository.
export const isRemote = repo => /^[a-z][a-z0-9+.-]*:\/\//i.test(repo) || /^[^/\s]+@[^/\s]+:/.test(repo);
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
export function remoteUrl(value) {
  let url;
  try {url = new URL(value);} catch {/* explained below */}
  if (!url || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback.has(url.hostname))))
    throw new Error('Use an https:// address for a Git repository. For any other kind, clone it and enter the path of the clone.');
  if (url.username || url.password) throw new Error('Remove the user name and password from the address. Only public repositories can be used.');
  if (url.search || url.hash) throw new Error('Enter the address of the repository itself, without ? or #.');
  return url.href.replace(/\/+$/, '');
}
