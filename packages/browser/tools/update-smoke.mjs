// A real Sparkle update of a private Hydra copy: own bundle ID and profile
// folder, throwaway signing key, loopback feed. Build 1 must go straight to build
// 3, and every board write acknowledged before the quit must survive it.
// The install is Sparkle's silent one; its windows need a person (see README).
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, generateKeyPairSync, randomUUID, sign} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot, root} from './paths.mjs';
import {browserBinary, headless, spawnBrowser} from './test-browser.mjs';
// Headless mode always sets a profile folder, which turns updates off.
if (headless) throw new Error('This test needs --headed; a Hydra window appears for about half a minute.');
await import('./ui.mjs');

const run = (command, args, options = {}) => execFileSync(command, args, {encoding: 'utf8', ...options});
await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/update-'));
console.log('Update-test artifacts:', artifacts);
const suffix = path.basename(artifacts).replace('update-', ''), bundleId = `dev.hydra.UpdateTest.${suffix}`, product = `HydraUpdateTest-${suffix}`;
const library = path.join(os.homedir(), 'Library'), profile = path.join(library, 'Application Support', product);
// The development app loads libraries beside its bundle. Link them: macOS spends
// about a minute validating new copies.
const source = path.resolve(browserBinary, '../../../..'), installed = path.join(artifacts, 'installed'), app = path.join(installed, 'Hydra.app');
await mkdir(installed);
for (const name of await readdir(source)) if (name.endsWith('.dylib')) await symlink(path.join(source, name), path.join(installed, name));
run('cp', ['-cR', path.join(source, 'Hydra.app'), app]);

const {publicKey, privateKey} = generateKeyPairSync('ed25519');
const publicKeyBytes = publicKey.export({type: 'spki', format: 'der'}).subarray(-32).toString('base64');
const requests = [], files = new Map();
const server = http.createServer((request, response) => {
  requests.push(request.url);
  const body = files.get(request.url.split('?')[0]);
  response.writeHead(body ? 200 : 404, {'Content-Length': body?.length || 0});
  response.end(body);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const identity = JSON.parse(await readFile(path.join(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {cwd: repoRoot}).trim(), '../.local/signing.json'), 'utf8').catch(() => '{"identity":"-"}')).identity;
const python = code => run('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(path.join(root, 'tools'))})\n${code}`]);
/** Stamp and sign a copy as the given build, the way release_package.py and release.py do. */
function prepare(bundle, build) {
  python(`
import plistlib, pathlib, sparkle
app = pathlib.Path(${JSON.stringify(bundle)}); path = app / 'Contents/Info.plist'
sparkle.embed(app)
info = plistlib.loads(path.read_bytes())
info.update({'CFBundleVersion': '${build}', 'CFBundleShortVersionString': '0.0.${build}', 'CFBundleIdentifier': '${bundleId}',
  'CrProductDirName': '${product}', 'SUFeedURL': '${origin}/appcast.xml', 'SUPublicEDKey': '${publicKeyBytes}',
  'SUEnableAutomaticChecks': True, 'SUAutomaticallyUpdate': True, 'NSAppTransportSecurity': {'NSAllowsArbitraryLoads': True}})
path.write_bytes(plistlib.dumps(info))`);
  const framework = path.join(bundle, 'Contents/Frameworks/Sparkle.framework');
  for (const target of [path.join(framework, 'Versions/B/Autoupdate'), path.join(framework, 'Versions/B/Updater.app'), framework, bundle])
    run('codesign', ['--force', '--sign', identity, '--timestamp=none', ...(target === bundle ? ['--preserve-metadata=entitlements'] : []), target], {stdio: 'pipe'});
}
/** An archive for the feed. One that must not be downloaded needs no real app. */
async function offer(build, real) {
  const bundle = path.join(artifacts, `build-${build}`, 'Hydra.app'), name = `Hydra-0.0.${build}.zip`, zip = path.join(artifacts, name);
  if (real) {
    await mkdir(path.dirname(bundle));
    run('cp', ['-cR', path.join(source, 'Hydra.app'), bundle]);
    prepare(bundle, build);
    run('ditto', ['-c', '-k', '--zlibCompressionLevel', '1', '--sequesterRsrc', '--keepParent', bundle, zip]);
  } else await writeFile(zip, 'unused');
  const data = await readFile(zip);
  files.set('/' + name, data);
  return {version: `0.0.${build}`, build: String(build), minimum_macos: '13.0', architecture: 'arm64',
    update: {name, size: data.length, sha256: createHash('sha256').update(data).digest('hex'), sparkle_signature: sign(null, data, privateKey).toString('base64')}};
}

let child, cdp, shell, exited;
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  // No --user-data-dir: Hydra turns updates off with one.
  child = spawnBrowser(['--remote-debugging-port=0', '--use-mock-keychain', '--no-first-run', '--no-default-browser-check',
    `--hydra-ui-dir=${repoRoot}/.local/ui-dev`, `--hydra-agent-runtime=${repoRoot}/.local/agents-worker`,
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2', '--enable-logging=stderr', '--window-size=1200,850', 'about:blank'],
  {stdio: ['ignore', 'pipe', 'pipe']}, path.join(app, 'Contents/MacOS/Hydra'));
  child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
  exited = new Promise(resolve => child.once('exit', resolve));
  const [port, endpoint] = (await until('debugging port', () => readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'), 45000)).trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(info => info.type !== 'tab' && info.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
}
const native = (message, ...args) => cdp.evaluate(shell, `import('chrome://resources/js/cr.js').then(cr => cr.sendWithPromise(${[message, ...args].map(value => JSON.stringify(value)).join(', ')}))`);
async function worker(route, body) {
  const {result, error} = JSON.parse(await native('hydraAgentRequest', JSON.stringify({path: route, body})));
  if (error) throw new Error(error);
  return result;
}
async function board(input) {
  const id = randomUUID();
  await worker('/whiteboards/upload', {id, offset: 0, data: JSON.stringify(input)});
  let page = await worker('/whiteboards/call', {id}), text = page.data;
  while (!page.done) {page = await worker('/whiteboards/download', {id, offset: page.next}); text += page.data;}
  return JSON.parse(text);
}
const change = input => board({type: 'dispatch', input: {invocationId: randomUUID(), command: 'change', input}});
const installedBuild = () => run('plutil', ['-extract', 'CFBundleVersion', 'raw', path.join(app, 'Contents/Info.plist')]).trim();
/** Ask as Sparkle's installer does: NSRunningApplication terminate, a quit Apple Event. */
const quit = () => run('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${child.pid}).terminate`]).trim();

try {
  prepare(app, 1);
  const feed = path.join(artifacts, 'appcast.xml'), entries = [await offer(2, false), await offer(3, true)];
  await writeFile(path.join(artifacts, 'entries.json'), JSON.stringify(entries));
  python(`
import datetime, json, pathlib, publish_release
entries = json.loads(pathlib.Path(${JSON.stringify(path.join(artifacts, 'entries.json'))}).read_text())
now = datetime.datetime.now(datetime.timezone.utc)
pathlib.Path(${JSON.stringify(feed)}).write_text(publish_release.appcast('owner/repo', [(entry, 'Test notes', now) for entry in entries]))`);
  // The same feed the workflow writes, with downloads pointed at this server.
  files.set('/appcast.xml', Buffer.from((await readFile(feed, 'utf8')).replace(/https:\/\/github\.com\/owner\/repo\/releases\/download\/v[\d.]+/g, origin)));

  await start();
  const state = await native('hydraUpdaterState');
  assert.deepEqual([state.supported, state.active, state.automatic, state.version], [true, true, true, '0.0.1']);
  console.log('PASS the updater starts with the app');
  const ui = "document.querySelector('webui-browser-app').shadowRoot";
  await cdp.evaluate(shell, `${ui}.querySelector('.sidebar-menu-trigger').click()`);
  await until('sidebar menu', () => cdp.evaluate(shell, `!!${ui}.querySelector('.settings-trigger')`));
  await cdp.evaluate(shell, `${ui}.querySelector('.settings-trigger').click()`);
  await until('settings', () => cdp.evaluate(shell, `!!${ui}.querySelector('#settings-tab-Updates')`));
  await cdp.evaluate(shell, `${ui}.querySelector('#settings-tab-Updates').click()`);
  await until('update settings', () => cdp.evaluate(shell, `!!${ui}.querySelector('#settings-content-Updates .ds-checkbox:checked')`));
  const toggle = automatic => cdp.evaluate(shell, `${ui}.querySelector('#settings-content-Updates .ds-checkbox').click()`)
    .then(() => until('the preference to change', async () => (await native('hydraUpdaterState')).automatic === automatic));
  await toggle(false); await toggle(true);
  console.log('PASS Settings shows and changes the update preference');
  const id = randomUUID();
  await change({type: 'create', id});
  await until('the update to be downloaded', () => requests.includes('/Hydra-0.0.3.zip'), 60000);
  assert.ok(!requests.includes('/Hydra-0.0.2.zip'), 'build 2 must be skipped');
  console.log('PASS build 3 is offered directly');
  // Sparkle unpacks and checks the archive first; quitting earlier abandons the update.
  await until('the update to be ready to install', async () => (await native('hydraUpdaterState')).canCheck, 60000);
  await until('the button to be ready', () => cdp.evaluate(shell, `!${ui}.querySelector('#settings-content-Updates .ds-button').disabled`));
  await writeFile(path.join(artifacts, 'settings.png'), Buffer.from((await cdp.send('Page.captureScreenshot', {format: 'png'}, shell)).data, 'base64'));
  let saved = 0, writing = true;
  const writes = (async () => {for (let index = 1; writing; index++) {await change({type: 'rename', id, title: `Revision ${index}`}); saved = index;}})().catch(() => {});
  await until('some writes', () => saved > 5);
  const pid = child.pid, workers = run('pgrep', ['-P', String(pid), '-f', 'worker.mjs']).trim().split('\n');
  console.log('Quit requested:', quit());
  const stopped = await Promise.race([exited.then(() => true), new Promise(resolve => setTimeout(resolve, 20000, false))]);
  assert.ok(stopped, 'Hydra did not quit for the installer');
  writing = false; await writes;
  for (const worker of workers) assert.throws(() => process.kill(Number(worker), 0), {code: 'ESRCH'}, 'the agent worker outlived Hydra');
  console.log(`PASS Hydra and its worker stop on request, after ${saved} saved writes`);
  await until('build 3 to be installed', () => installedBuild() === '3', 30000);
  run('codesign', ['--verify', '--strict', app], {stdio: 'pipe'});
  console.log('PASS build 3 replaces build 1');
  files.clear();
  await start();
  assert.equal((await native('hydraUpdaterState')).version, '0.0.3');
  const text = JSON.stringify(await board({type: 'sync'}));
  const title = Number(/Revision (\d+)/.exec(text)?.[1]);
  assert.ok(title >= saved, `Saved revision ${saved}, found ${title}: ${text.slice(0, 300)}`);
  console.log(`PASS the updated app opens the same profile with revision ${title}`);
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    await cdp?.send('Browser.close').catch(() => {});
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 8000))]);
    child.kill('SIGKILL');
  }
  cdp?.socket.close(); server.close();
  await writeFile(path.join(artifacts, 'requests.json'), JSON.stringify(requests, null, 2));
  // Everything below carries this run's unique name.
  for (const directory of [profile, path.join(library, 'Caches', bundleId), path.join(library, 'Caches', product), path.join(library, 'HTTPStorages', bundleId)]) await rm(directory, {recursive: true, force: true});
  try {run('defaults', ['delete', bundleId], {stdio: 'pipe'});} catch {/* never written */}
  for (const directory of ['installed', 'build-3']) await rm(path.join(artifacts, directory), {recursive: true, force: true});
}
