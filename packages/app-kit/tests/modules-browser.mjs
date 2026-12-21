// Headless Hydra check of installable modules: install the terminal module from
// Settings › Modules (registry: this checkout's `modules` folder), open a
// terminal from the new-tab launcher and from a whiteboard's add-card menu,
// restart Hydra and find the shell still running, publish a new version and
// turn on automatic updates and watch it update under the open shell, then
// uninstall it. Installing and turning on automatic updates each ask for consent.
//   HYDRA_TEST_BINARY=/path/to/Chromium npm run test:modules-browser --workspace=@hydra/app-kit
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {cp, mkdir, mkdtemp, readFile, readdir, writeFile, rm} from 'node:fs/promises';
import {createHostClient, hostAddress} from '../../../modules/terminal/host-client.ts';
import path from 'node:path';
import {CDP, until} from '../../browser/tools/cdp.mjs';
import {repoRoot} from '../../browser/tools/paths.mjs';
import {displayArgs, spawnBrowser} from '../../browser/tools/test-browser.mjs';
import '../../browser/tools/ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/modules-browser-'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const screenshots = [];
let child, exited, cdp, shell;
const root = "document.querySelector('webui-browser-app').shadowRoot";
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
const frame = () => 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))';
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, `--hydra-agent-runtime=${path.join(repoRoot, '.local/agents-worker')}`,
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,960', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
  child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
  let launchError; child.on('error', error => {launchError = error;});
  // 'exit', not 'close': Chromium's crashpad handlers can keep its stderr open.
  exited = new Promise(resolve => child.once('exit', resolve));
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
}
async function stop() {
  if (!child) return;
  const kill = setTimeout(() => {if (child.pid && child.exitCode === null && child.signalCode === null) {step('killing browser'); child.kill('SIGKILL');}}, 10000);
  const started = Date.now();
  try {await Promise.race([cdp?.send('Browser.close').catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000))]); await exited; step(`browser exited after ${Date.now() - started} ms`);}
  finally {clearTimeout(kill); cdp?.socket.close(); child = undefined;}
}
const step = name => console.log(`[${new Date().toISOString()}] ${name}`);
async function shot(name) {
  step(name);
  await cdp.evaluate(shell, frame());
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const filename = path.join(artifacts, `${name}.png`); await writeFile(filename, Buffer.from(data, 'base64')); screenshots.push(filename);
}
async function click(session, expression, button = 'left') {
  const point = await cdp.evaluate(session, `(() => {const node=${expression}; if (!node) throw new Error('Control not found'); node.scrollIntoView({block:'center'});const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point}, session);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button, clickCount: 1, ...point}, session);
}
const moduleRow = id => `${element('#hydra-settings')}.querySelector('[data-module=${id}]')`;
async function openModulesSettings() {
  await click(shell, element('.sidebar-menu-trigger'));
  await click(shell, element('#hydra-sidebar-menu .settings-trigger'));
  await until('settings', () => cdp.evaluate(shell, `${element('#hydra-settings')}.open`));
  await click(shell, element('#settings-tab-Modules'));
}
// Module code runs with the user's permissions, so the shell asks first.
async function confirmConsent(name) {
  await until('consent', () => cdp.evaluate(shell, `${element('#hydra-code-consent')}.open`));
  assert.match(await cdp.evaluate(shell, `${element('#hydra-code-consent')}.textContent`), /runs code with your user permissions/);
  await shot(name);
  await click(shell, element('#hydra-code-consent .ds-button--primary'));
}
async function closeSettings() {
  await cdp.evaluate(shell, `${element('#hydra-settings')}.close()`);
}
// The terminal's isolated frames, newest last.
async function terminalFrames() {
  return (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'iframe' && t.url.startsWith('chrome-untrusted://hydra-app/'));
}
async function terminalSession(known = new Set()) {
  const target = await until('terminal frame', async () => (await terminalFrames()).find(t => !known.has(t.targetId)), 30000);
  const session = await cdp.attach(target.targetId);
  await until('xterm ready', () => cdp.evaluate(session, "!!document.querySelector('.xterm-rows') && !document.querySelector('.terminal-status')"), 30000);
  // Wait for the shell's prompt so typed text is not merely echoed by the tty.
  await until('shell prompt', async () => (await screenText(session)).trim().length > 0, 20000);
  return {session, targetId: target.targetId};
}
const screenText = session => cdp.evaluate(session, "document.querySelector('.xterm-rows')?.textContent || ''");
async function type(session, text) {
  await click(session, "document.querySelector('.terminal-surface')");
  await cdp.send('Input.insertText', {text}, session);
  await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r'}, session);
  await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13}, session);
}

async function stopHosts() {
  for (const entry of await readdir(profile, {recursive: true})) {
    if (!/(^|\/)apps\/registry\/[^/]+\.json$/.test(entry)) continue;
    const record = JSON.parse(await readFile(path.join(profile, entry), 'utf8'));
    if (record.manifest?.id === 'terminal') await createHostClient(hostAddress(record.id), () => {}).shutdown();
  }
}
let installed = false;
try {
  await start();
  // 1. Install from Settings › Modules.
  await openModulesSettings();
  await until('terminal module listed', () => cdp.evaluate(shell, `!!${moduleRow('terminal')}`), 15000);
  await shot('01-modules-settings');
  await click(shell, `[...${moduleRow('terminal')}.querySelectorAll('button')].find(button => button.textContent === 'Install')`);
  await confirmConsent('01b-install-consent');
  await until('installing', () => cdp.evaluate(shell, `${moduleRow('terminal')}.textContent.includes('Installing')`), 10000);
  await shot('02-installing');
  await until('installed', async () => {
    const text = await cdp.evaluate(shell, `${moduleRow('terminal')}.textContent`);
    if (text.includes('failed')) throw new Error(text);
    return /Installed \d/.test(text);
  }, 300000);
  installed = true;
  await shot('03-installed');
  await closeSettings();

  // 2. New terminal from the launcher, opened as a tab.
  await click(shell, element('.new-tab'));
  await until('launcher', () => cdp.evaluate(shell, `!!${element('[aria-label="Search or ask an agent"]')}`));
  await cdp.send('Input.insertText', {text: 'term'}, shell);
  await until('launcher contribution', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.launcher-result')].some(row => row.textContent.includes('New terminal'))`), 10000);
  await shot('04-launcher');
  await click(shell, `[...${root}.querySelectorAll('.launcher-result')].find(row => row.textContent.includes('New terminal'))`);
  const tab = await terminalSession();
  const tabUrl = await cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(tab => tab.url.startsWith('hydra-app://'))?.url`);
  assert.match(tabUrl, /^hydra-app:\/\/app-[0-9a-f-]+\/t\/[0-9a-f-]{36}$/);
  await type(tab.session, 'echo tab-terminal-$((6*7))');
  await until('tab output', async () => (await screenText(tab.session)).includes('tab-terminal-42'), 15000);
  // Terminal glyph in the sidebar; no app top bar; Manage app in the tab's menu.
  assert.equal(await cdp.evaluate(shell, `!!${root}.querySelector('.tab-row.selected svg path[d^="m7.5 9.5"]')`), true, 'terminal tab uses the terminal glyph');
  assert.equal(await cdp.evaluate(shell, `!${element('.app-toolbar')} && ${element('.app-view')}.getBoundingClientRect().top === ${element('.app-host')}.getBoundingClientRect().top`), true, 'no top bar above the terminal');
  await shot('05-terminal-tab');
  await click(shell, `${root}.querySelector('.tab-row.selected')`, 'right');
  await until('tab menu', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('[role=menuitem]')].some(item => item.textContent === 'Manage app')`));
  await shot('05b-tab-menu');
  await click(shell, `[...${root}.querySelectorAll('[role=menuitem]')].find(item => item.textContent === 'Manage app')`);
  await until('manage app', () => cdp.evaluate(shell, `${element('#hydra-apps')}?.open && !!${element('.app-appearance-editor')}`), 10000);
  await shot('05c-manage-app');
  await cdp.evaluate(shell, `${element('#hydra-apps')}.close()`);

  // 3. A terminal card from a whiteboard's add-card menu.
  await cdp.evaluate(shell, `(async () => {
    const id = crypto.randomUUID(); await hydra.whiteboards.client.dispatch('change', {type: 'create', id});
    await hydra.workspaces.createTab('hydra-whiteboard://' + id);
  })()`);
  await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb-viewport')}`));
  // Below the board's floating title bar.
  const point = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect(); return {x:r.x+80,y:r.y+140};})()`);
  // Retry: the editor may still be attaching its handlers right after mounting.
  await until('card menu', async () => {
    if (await cdp.evaluate(shell, `${element('.wb-context-menu')}.matches(':popover-open')`)) return true;
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point}, shell);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'right', clickCount: 1, ...point}, shell);
    return cdp.evaluate(shell, `${element('.wb-context-menu')}.matches(':popover-open')`);
  });
  await shot('06-board-menu');
  const known = new Set((await terminalFrames()).map(t => t.targetId));
  await click(shell, `[...${element('.wb-context-menu')}.querySelectorAll('button')].find(button => button.textContent === 'Terminal')`);
  const card = await terminalSession(known);
  await type(card.session, 'echo card-terminal-$((40+2))');
  await until('card output', async () => (await screenText(card.session)).includes('card-terminal-42'), 15000);
  await shot('07-terminal-card');

  // 4. Restart Hydra: the worker and shell restart, the shells keep running.
  await type(card.session, 'export SURVIVED=before-$((1+1))-restart; echo exported-$SURVIVED');
  await until('export ran', async () => (await screenText(card.session)).includes('exported-before-2-restart'), 15000);
  step('stopping'); await stop(); step('stopped');
  await start(); step('restarted');
  await cdp.evaluate(shell, `(async () => {const tab = hydra.database.snapshot().tabs.find(tab => tab.url.startsWith('hydra-whiteboard://')); await hydra.workspaces.selectTab(tab.id);})()`);
  const restarted = await terminalSession();
  await until('restored screen', async () => (await screenText(restarted.session)).includes('card-terminal-42'), 20000);
  await type(restarted.session, 'echo "still $SURVIVED"');
  await until('same shell after restart', async () => (await screenText(restarted.session)).includes('still before-2-restart'), 15000);
  await shot('08-after-restart');

  // 5. Automatic update: publish a newer version in a registry copy. The module
  // updates in the background and the open card reconnects to the same shell.
  const published = path.join(artifacts, 'registry');
  await cp(path.join(repoRoot, 'modules'), path.join(published, 'modules'), {recursive: true, filter: source => path.basename(source) !== 'node_modules'});
  const manifestFile = path.join(published, 'modules/terminal/app.json'), manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  const [major, minor, patch] = manifest.version.split('.').map(Number), next = `${major}.${minor}.${patch + 1}`;
  await writeFile(manifestFile, JSON.stringify({...manifest, version: next}, null, 2));
  const beforeUpdate = new Set((await terminalFrames()).map(t => t.targetId));
  await openModulesSettings();
  await until('module row', () => cdp.evaluate(shell, `!!${moduleRow('terminal')}`), 15000);
  await cdp.evaluate(shell, `(() => {
    const [repo, folder] = ${element('#hydra-settings')}.querySelectorAll('.modules-registry input');
    for (const [input, value] of [[repo, ${JSON.stringify(published)}], [folder, 'modules']]) {input.value = value; input.dispatchEvent(new Event('input', {bubbles: true, composed: true}));}
  })()`);
  await click(shell, `[...${element('#hydra-settings')}.querySelectorAll('.modules-registry button')].find(button => button.textContent === 'Use registry')`);
  const autoUpdate = `${moduleRow('terminal')}.querySelector('.module-auto-update input[type=checkbox]')`;
  await until('new version offered', () => cdp.evaluate(shell, `${moduleRow('terminal')}?.textContent.includes(${JSON.stringify(next + ' available')})`), 15000);
  assert.equal(await cdp.evaluate(shell, `${autoUpdate}.checked`), false, 'automatic updates default to off');
  // Declining leaves the setting off.
  await click(shell, autoUpdate);
  await until('consent', () => cdp.evaluate(shell, `${element('#hydra-code-consent')}.open`));
  await click(shell, element('.code-consent-actions button'));
  await until('still off', () => cdp.evaluate(shell, `!${element('#hydra-code-consent')}.open && ${autoUpdate}?.checked === false`));
  await click(shell, autoUpdate);
  await confirmConsent('08b-auto-update-consent');
  await until('automatic update', async () => {
    const text = await cdp.evaluate(shell, `${moduleRow('terminal')}.textContent`);
    if (text.includes('failed')) throw new Error(text);
    return text.includes(`Installed ${next}`) && text.includes('updated automatically');
  }, 300000);
  await shot('09-auto-updated');
  await closeSettings();
  const updated = await terminalSession(beforeUpdate);
  await until('screen after update', async () => (await screenText(updated.session)).includes('still before-2-restart'), 20000);
  await type(updated.session, 'echo "updated $SURVIVED"');
  await until('same shell after update', async () => (await screenText(updated.session)).includes('updated before-2-restart'), 15000);
  await shot('10-after-auto-update');

  // 6. Uninstall: terminals end and views report the module is gone.
  await openModulesSettings();
  await until('module row', () => cdp.evaluate(shell, `!!${moduleRow('terminal')}`), 15000);
  await click(shell, `[...${moduleRow('terminal')}.querySelectorAll('button')].find(button => button.textContent === 'Remove')`);
  await until('removed', () => cdp.evaluate(shell, `${moduleRow('terminal')}.textContent.includes('Not installed')`), 30000);
  installed = false;
  await shot('11-removed');
  await closeSettings();
  await shot('12-after-uninstall');
  console.log(JSON.stringify({passed: true, artifacts, screenshots}, null, 2));
} catch (error) {
  await shot('failure').catch(() => {});
  console.error(`Failed; artifacts in ${artifacts}`);
  throw error;
} finally {
  await stop();
  // Never leave a terminal host running after a failed run.
  if (installed) await stopHosts().catch(error => console.error('Could not stop the terminal host:', error));
}
