// A release build works without this repository. Runs the shell with a worker
// packaged as a release packages it (its own Node and npm, no Google client) on a
// fresh profile where no agent is signed in, installs the terminal module from a
// Git address without Git or compilers, then opens workspaces saved by a newer Hydra. smoke.mjs --release checks the packaged app itself.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {prepareWorker} from '../../agents/tools/build.mjs';
import {commitAll, git, serveGit} from '../../app-kit/tests/git-server.mjs';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/release-features-')), profile = path.join(artifacts, 'profile'), worker = path.join(artifacts, 'worker');
await mkdir(profile);
await prepareWorker(worker, true, true);
// This checkout's modules, published in a Git repository of their own.
const published = path.join(artifacts, 'repos/hydra');
await cp(path.join(repoRoot, 'modules'), path.join(published, 'modules'), {recursive: true, filter: source => path.basename(source) !== 'node_modules'});
await git(published, 'init', '-q', '-b', 'main');
const commit = await commitAll(published), server = await serveGit(path.join(artifacts, 'repos')), url = server.url(published);
// Developer tools a new Mac does not have. Each records its use and fails.
const tools = path.join(artifacts, 'tools'), used = path.join(artifacts, 'tools-used'); await mkdir(tools); await writeFile(used, '');
for (const name of ['git', 'cc', 'c++', 'clang', 'clang++', 'gcc', 'g++', 'make', 'python3', 'node', 'npm', 'node-gyp', 'xcodebuild']) {
  await writeFile(path.join(tools, name), `#!/bin/sh\necho "${name} $*" >> '${used}'\nexit 1\n`); await chmod(path.join(tools, name), 0o755);
}
// A signed-out Codex, a Claude that does not answer and no Ollama, whatever this Mac has.
const codex = path.join(artifacts, 'codex.mjs');
await writeFile(codex, `#!${process.execPath}
import readline from 'node:readline';
for await (const line of readline.createInterface({input: process.stdin})) {
  const request = JSON.parse(line);
  if (request.id) process.stdout.write(JSON.stringify({id: request.id, result: request.method === 'account/read' ? {account: null} : {}}) + '\\n');
}
`); await chmod(codex, 0o755);
const env = {...process.env, PATH: `${tools}:/usr/bin:/bin:/usr/sbin:/sbin`, HYDRA_CODEX_BIN: codex, HYDRA_CLAUDE_BIN: '/usr/bin/false', HYDRA_OLLAMA_URL: 'http://127.0.0.1:9'};
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl')), screenshots = [];
const root = "document.querySelector('webui-browser-app').shadowRoot";
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, `--hydra-agent-runtime=${worker}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1280,900', 'about:blank'], {env, stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
const exited = new Promise(resolve => child.once('exit', resolve));
let cdp, shell;
// The shell draws in a shadow root; an agent is a native page of its own.
const evaluate = (code, page) => cdp.evaluate(page || shell, `(() => {const root = ${page ? 'document' : root}; ${code}})()`);
const present = (selector, page) => evaluate(`return !!root.querySelector(${JSON.stringify(selector)});`, page);
async function click(selector, page) {
  if (page) return void await evaluate(`root.querySelector(${JSON.stringify(selector)}).click();`, page);
  const point = await evaluate(`const r = root.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, ...point, ...(type === 'mouseMoved' ? {} : {button: 'left', clickCount: 1})}, shell);
}
async function screenshot(name, page) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, page || shell), file = path.join(artifacts, name + '.png');
  await writeFile(file, Buffer.from(data, 'base64')); screenshots.push(file);
}
const request = (route, body) => cdp.evaluate(shell, `import('chrome://resources/js/cr.js').then(cr => cr.sendWithPromise('hydraAgentRequest', JSON.stringify(${JSON.stringify({path: route, body})}))).then(JSON.parse)`);
const saved = code => cdp.evaluate(shell, `new Promise((resolve, reject) => {const open = indexedDB.open('hydra-workspaces'); open.onerror = () => reject(open.error);
  open.onsuccess = () => {const db = open.result, tx = db.transaction('state', 'readwrite'), state = tx.objectStore('state'), get = state.get('profile'); let value;
    get.onsuccess = () => {value = get.result; ${code}}; tx.oncomplete = () => {db.close(); resolve(value);}; tx.onabort = () => reject(tx.error);};})`);
let installed = false;
// Removing the module also ends its terminal host.
async function removeTerminal() {
  await request('/modules/remove', {id: 'terminal'});
  await until('terminal removed', async () => !(await request('/modules')).result.modules[0].installed, 30000);
  installed = false;
}
const help = '.provider-help';
async function checkHelp(where, page) {
  await until(`${where} provider help`, () => present(help, page), 40000);
  const text = await evaluate(`return root.querySelector('${help}').textContent;`, page);
  assert.match(text, /CodexNot signed in\. To sign in, run this in Terminal: .*login/);
  assert.match(text, /ClaudeDid not respond\. To sign in, run this in Terminal: .*auth login/);
  assert.match(text, /OllamaNot running\. Install Ollama/);
}
try {
  const [port, endpoint] = (await until('debugging port', () => readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'), 30000)).trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(info => info.type !== 'tab' && info.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));

  assert.deepEqual((await request('/modules')).result, {registry: {repo: 'https://github.com/samdesota/hydra', path: 'modules', branch: 'main'}, root: null,
    remote: {commit: null, checkedAt: null, refreshing: false}, modules: []});
  // The rest of the test stays on this computer.
  await request('/modules/registry', {repo: url, path: 'modules', branch: 'main'});
  assert.equal((await request('/accounts')).result.available, false);

  await evaluate("root.querySelector('.new-tab').click();");
  await until('launcher', () => present('.new-tab-popup'));
  await checkHelp('launcher');
  assert.equal(await present('.new-tab-popup [aria-label="More options"]'), false, 'the launcher offers no integrations');
  await screenshot('launcher');
  await evaluate("[...root.querySelectorAll('#launcher-results [role=option]')].find(row => row.textContent.includes('New agent')).click();");
  const info = await until('agent page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(item => item.type === 'page' && item.url.startsWith('chrome://hydra-agent')));
  const agent = await cdp.attach(info.targetId);
  await until('agent setup', () => present('[aria-label="First prompt"]', agent));
  // Disabled while the page checks for connected providers.
  await until('providers checked', () => present('[data-select-trigger][aria-label="Model"]:enabled', agent), 40000);
  await click('[data-select-trigger][aria-label="Model"]', agent);
  await until('model menu', () => present('.ds-menu-select-panel:popover-open .ds-menu-select-action', agent));
  await click('.ds-menu-select-panel:popover-open .ds-menu-select-action', agent);
  await until('connection panel', () => present('.provider-panel', agent));
  await checkHelp('setup', agent);
  assert.equal(await present('[aria-label="More options"]', agent), false, 'the composer offers no integrations');
  await screenshot('agent-setup', agent);

  await click('.sidebar-menu-trigger');
  await until('sidebar menu', () => present('#hydra-sidebar-menu .settings-trigger'));
  await click('#hydra-sidebar-menu .settings-trigger');
  await until('settings', () => evaluate("return !!root.querySelector('#hydra-settings')?.open;"));
  assert.deepEqual(await evaluate("return [...root.querySelectorAll('.settings-tabs [role=tab]')].map(tab => tab.textContent);"), ['Appearance', 'Input', 'Models', 'Formatting', 'Modules', 'Updates']);
  await evaluate("root.querySelector('#settings-tab-Modules').click();");
  const row = "root.querySelector('[data-module=terminal]')";
  await until('terminal listed', () => evaluate(`return !!${row} && root.querySelector('.modules-settings').textContent.includes('Commit ${commit.slice(0, 7)}');`), 20000);
  await screenshot('modules');
  await evaluate(`[...${row}.querySelectorAll('button')].find(button => button.textContent === 'Install').click();`);
  await until('consent', () => evaluate("return root.querySelector('#hydra-code-consent').open;"));
  const consent = await evaluate("return root.querySelector('#hydra-code-consent').textContent;");
  assert.ok(consent.includes(`From ${url}, folder modules, branch main`) && consent.includes(`Commit ${commit}`), consent);
  await screenshot('module-consent');
  await evaluate("root.querySelector('#hydra-code-consent .ds-button--primary').click();");
  await until('terminal installed', async () => {
    const text = await evaluate(`return ${row}.textContent;`);
    if (text.includes('failed')) throw new Error(text);
    return /Installed \d/.test(text);
  }, 300000);
  installed = true;
  await screenshot('module-installed');
  assert.equal(await readFile(used, 'utf8'), '', 'installing used developer tools');
  await evaluate("root.querySelector('#hydra-settings').close(); root.querySelector('.new-tab').click();");
  await until('terminal in launcher', () => evaluate("return [...root.querySelectorAll('#launcher-results [role=option]')].some(row => row.textContent.includes('New terminal'));"));
  await evaluate("[...root.querySelectorAll('#launcher-results [role=option]')].find(row => row.textContent.includes('New terminal')).click();");
  const frame = await until('terminal frame', async () => (await cdp.send('Target.getTargets')).targetInfos.find(item => item.type === 'iframe' && item.url.startsWith('chrome-untrusted://hydra-app/')), 30000);
  const terminal = await cdp.attach(frame.targetId);
  await until('shell prompt', () => evaluate("return !!root.querySelector('.xterm-rows')?.textContent.trim();", terminal), 30000);
  await removeTerminal();

  await saved("state.put({...value, version: value.version + 1, future: ['kept']}, 'profile');");
  await cdp.send('Page.reload', {}, shell);
  await until('newer data message', () => cdp.evaluate(shell, "document.body?.textContent.includes('saved by a newer version of Hydra')"));
  await screenshot('newer-data');
  assert.deepEqual((await saved('')).future, ['kept'], 'the newer data is still there');
  console.log('PASS: no integrations or repository paths on a fresh release profile; sign-in help; terminal module installed from Git without developer tools; newer data refused\n' + screenshots.join('\n'));
} catch (error) {
  if (shell) await screenshot('failure').catch(() => {});
  console.error('Artifacts:', artifacts); throw error;
} finally {
  if (installed) await removeTerminal().catch(error => console.error('Could not stop the terminal host:', error));
  await cdp?.send('Browser.close').catch(() => {});
  const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
  await exited; clearTimeout(timer);
  cdp?.socket.close(); log.end(); events.end(); await server.close();
  await rm(worker, {recursive: true, force: true});
}
