// Exercise the native FedCM bubble in Hydra's SurfaceEmbed shell.
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
await import('./ui.mjs');
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/fedcm-'));
const events = createWriteStream(path.join(artifacts, 'events.jsonl'));
const output = createWriteStream(path.join(artifacts, 'browser.log'));
let idp;
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', `http://localhost:${server.address().port}`);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/config.json') res.end(JSON.stringify({accounts_endpoint: '/accounts', id_assertion_endpoint: '/token', client_metadata_endpoint: '/metadata', login_url: '/login'}));
  else if (req.url === '/.well-known/web-identity') res.end(JSON.stringify({provider_urls: [idp + '/config.json']}));
  else if (req.url === '/accounts') res.end(JSON.stringify({accounts: [{id: 'test', email: 'test@example.test', name: 'Test Account', given_name: 'Test', approved_clients: ['hydra-test']}]}));
  else if (req.url === '/metadata') res.end(JSON.stringify({privacy_policy_url: idp + '/privacy', terms_of_service_url: idp + '/terms'}));
  else if (req.url === '/token') res.end(JSON.stringify({token: 'hydra-test-token'}));
  else {res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Hydra FedCM test</title><h1>Sign-in regression test</h1>');}
});
await new Promise(resolve => server.listen(0, resolve));
idp = `http://127.0.0.1:${server.address().port}`;
const rp = `http://localhost:${server.address().port}`;
const child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${artifacts}/profile`, '--remote-debugging-port=0', '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl,FedCmWithoutWellKnownEnforcement', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2', `--hydra-ui-dir=${repoRoot}/.local/ui-dev`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(output, {end: false}); child.stderr.pipe(output, {end: false});
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, dialog;
try {
  const active = await until('debugging port', () => readFile(`${artifacts}/profile/DevToolsActivePort`, 'utf8'));
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, {write(line) {events.write(line); const e = JSON.parse(line); if (e.method === 'FedCm.dialogShown') dialog = e.params;}});
  const shellTarget = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  const shell = await cdp.attach(shellTarget.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true'"));
  await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(rp)})`);
  const target = await until('test page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.startsWith(rp)));
  const page = await cdp.attach(target.targetId);
  await cdp.send('FedCm.enable', {disableRejectionDelay: true}, page);
  await cdp.evaluate(page, `window.result = null; navigator.credentials.get({identity:{providers:[{configURL:${JSON.stringify(idp + '/config.json')},clientId:'hydra-test'}]},mediation:'required'}).then(c=>window.result={token:c.token},e=>window.result={error:e.message}); true`, true);
  await until('native FedCM dialog', async () => {const result = await cdp.evaluate(page, 'window.result'); if (result?.error) throw new Error(result.error); return dialog;});
  assert.equal(dialog.accounts[0].accountId, 'test');
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  await writeFile(path.join(artifacts, 'dialog.png'), Buffer.from(data, 'base64'));
  await cdp.send('FedCm.selectAccount', {dialogId: dialog.dialogId, accountIndex: 0}, page);
  const result = await until('sign-in completion', () => cdp.evaluate(page, 'window.result'));
  assert.deepEqual(result, {token: 'hydra-test-token'});
  await cdp.evaluate(shell, 'document.title');
  console.log('PASS native FedCM account chooser and verification complete without crashing');
  console.log(artifacts);
} finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  await cdp?.send('Browser.close').catch(() => {});
  if (!cdp) child.kill('SIGTERM');
  await exited; clearTimeout(kill); cdp?.socket.close(); server.close(); events.end(); output.end();
  console.log('Artifacts:', artifacts);
}
