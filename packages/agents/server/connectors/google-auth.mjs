import http from 'node:http';
import {randomBytes, createHash} from 'node:crypto';
import {readFile, writeFile, mkdir, rename, open} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {googleJson, googleManifest} from './google.mjs';

const clientSchema = z.object({client_id: z.string().regex(/^[\w.-]+\.apps\.googleusercontent\.com$/), client_secret: z.string().min(1).max(512)});
export async function googleAuth(directory, vault, connected, request = fetch, localClientFile = typeof HYDRA_LOCAL_GOOGLE_CLIENT_FILE === 'string' ? HYDRA_LOCAL_GOOGLE_CLIENT_FILE : undefined) {
  const folder = path.join(directory, 'connectors'), file = path.join(folder, 'google-client.json');
  let client, pending;
  const callbacks = new Set();
  let lastError = '';
  try {client = clientSchema.parse(JSON.parse(await readFile(file, 'utf8')));} catch (error) {if (error.code !== 'ENOENT') lastError = 'Saved Google OAuth configuration could not be read. Choose your client file again.';
    else if (localClientFile) {
      try {client = await readDesktopClient(localClientFile);} catch (localError) {if (localError.code !== 'ENOENT') lastError = 'Local Google OAuth configuration could not be read. Choose your client file again.';}
    }}
  const tokenRequest = body => googleJson(request, 'https://oauth2.googleapis.com/token', {method: 'POST', body: new URLSearchParams(body)});
  function stop(message = '') {
    if (!pending) return;
    clearTimeout(pending.timer); pending.server.close(); pending.abort.abort();
    pending = undefined; lastError = message;
  }
  return {
    // Release builds have no Google client of their own (tools/build.mjs).
    status: () => ({available: localClientFile !== '', configured: !!client, connecting: !!pending, authorizationUrl: pending?.url || '', error: lastError}),
    async configure(filename) {
      if (pending) throw new Error('Cancel the current sign-in first.');
      if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw new Error('Enter the absolute path to your Google Desktop app OAuth JSON file.');
      const value = await readDesktopClient(filename);
      await mkdir(folder, {recursive: true, mode: 0o700});
      await writeFile(file + '.tmp', JSON.stringify(value), {mode: 0o600}); await rename(file + '.tmp', file);
      client = value; lastError = '';
    },
    async begin() {
      if (!client) throw new Error('Configure a Google Desktop app OAuth client first.');
      if (process.platform !== 'darwin') throw new Error('Account connections currently require macOS Keychain.');
      stop(); lastError = '';
      const state = randomBytes(32).toString('base64url'), verifier = randomBytes(32).toString('base64url'), configuredClient = {...client};
      const abort = new AbortController();
      let used = false;
      const server = http.createServer(async (req, res) => {
        let url;
        try {url = new URL(req.url, 'http://127.0.0.1');} catch {res.writeHead(400); res.end('Invalid callback.'); return;}
        res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
        if (req.method !== 'GET' || url.pathname !== '/oauth/callback' || url.searchParams.get('state') !== state || used) {res.writeHead(400); res.end('Invalid sign-in callback.'); return;}
        used = true;
        const done = Promise.withResolvers(); callbacks.add(done.promise);
        try {
          if (url.searchParams.has('error')) throw new Error('Google sign-in was cancelled.');
          const code = url.searchParams.get('code'); if (!code || code.length > 4096) throw new Error('Missing sign-in code.');
          const token = await googleJson(request, 'https://oauth2.googleapis.com/token', {method: 'POST', signal: abort.signal,
            body: new URLSearchParams({...configuredClient, code, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code'})});
          if (!token.refresh_token || !token.access_token || !token.scope?.split(' ').includes(googleManifest.scope)) throw new Error('Google did not grant offline Gmail read access. Please reconnect and allow Gmail access.');
          // Reject broader grants rather than silently keep a write-capable token.
          if (token.scope.split(' ').some(scope => scope !== googleManifest.scope)) throw new Error('Google returned broader permissions. Revoke this app in your Google account and reconnect with read-only access.');
          const profile = await googleJson(request, 'https://gmail.googleapis.com/gmail/v1/users/me/profile', {headers: {Authorization: `Bearer ${token.access_token}`}, signal: abort.signal});
          if (typeof profile.emailAddress !== 'string' || profile.emailAddress.length > 320) throw new Error('Google did not return an account identity.');
          abort.signal.throwIfAborted();
          await connected(profile.emailAddress, {...token, client: configuredClient, expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000}, abort.signal);
          res.end('Google Workspace connected. Return to Hydra and select this account for your agent.'); if (pending?.abort === abort) stop();
        } catch (error) {res.writeHead(400); res.end('Sign-in could not finish. Return to Hydra for details.'); if (pending?.abort === abort) stop(error.message);}
        finally {callbacks.delete(done.promise); done.resolve();}
      });
      await new Promise((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
      const redirect = `http://127.0.0.1:${server.address().port}/oauth/callback`;
      pending = {server, abort, timer: setTimeout(() => stop('Sign-in timed out. Try again.'), 5 * 60000)};
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({client_id: client.client_id, redirect_uri: redirect, response_type: 'code', scope: googleManifest.scope,
        access_type: 'offline', prompt: 'consent select_account', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'}).toString();
      pending.url = url.href; return {url: url.href};
    },
    cancel: () => stop(),
    async token(id) {
      const saved = await vault.get(id);
      if (saved.expiresAt > Date.now() + 60000) return saved.access_token;
      const next = await tokenRequest({...saved.client, refresh_token: saved.refresh_token, grant_type: 'refresh_token'});
      if (!next.access_token || (next.scope && next.scope.split(' ').some(scope => scope !== googleManifest.scope))) throw new Error('Reconnect your Google account with read-only access.');
      await vault.set(id, {...saved, ...next, expiresAt: Date.now() + Number(next.expires_in || 3600) * 1000});
      return next.access_token;
    },
    async revoke(id) {
      const saved = await vault.get(id);
      const response = await request('https://oauth2.googleapis.com/revoke', {method: 'POST', body: new URLSearchParams({token: saved.refresh_token}), redirect: 'error', signal: AbortSignal.timeout(10000)});
      await response.body?.cancel(); if (!response.ok) throw new Error('Google revocation failed.');
    },
    async close() {stop(); await Promise.allSettled([...callbacks]);},
  };
}

async function readDesktopClient(filename) {
  const handle = await open(filename, 'r');
  try {
    if ((await handle.stat()).size > 16384) throw new Error('OAuth client file is too large.');
    return clientSchema.parse(JSON.parse(await handle.readFile('utf8')).installed);
  } finally {await handle.close();}
}
