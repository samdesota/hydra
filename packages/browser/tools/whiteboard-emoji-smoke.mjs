import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-emoji-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
let child, exited, cdp, shell;
let launches = 0;
const results = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--restore-last-session',
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,950', ...(launches++ === 0 ? ['about:blank'] : [])], {stdio: ['ignore', 'pipe', 'pipe']});
  let launchError;
  child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type !== 'tab' && target.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close();}
}
async function check(name, action) {
  try {await action(); results.push({name, passed: true}); console.log('PASS', name);}
  catch (error) {results.push({name, passed: false, error: String(error.stack)}); throw error;}
  finally {await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));}
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
}
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
async function point(selector) {
  return cdp.evaluate(shell, `(() => {const node = ${element(selector)}; if (!node) throw new Error('Missing control'); const r = node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
}
async function click(selector) {
  const p = await point(selector);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...p}, shell);
}
async function fill(selector, text) {
  await click(selector);
  await cdp.evaluate(shell, `${element(selector)}.select()`);
  await cdp.send('Input.insertText', {text}, shell);
}
async function saved() {await until('saved', () => cdp.evaluate(shell, `${element('.wb')}?.dataset.saveState === 'Saved locally'`));}
let fixtureBoardId;
async function board() {
  // Repository row order can change when the viewport test creates a second board.
  const value = await cdp.evaluate(shell, fixtureBoardId
    ? `hydra.whiteboards.snapshot().find(board => board.id === ${JSON.stringify(fixtureBoardId)})` : 'hydra.whiteboards.snapshot()[0]');
  fixtureBoardId ||= value?.id;
  return value;
}
async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode, modifiers}, shell);
}

try {
  await start();
  await click('.new-tab'); await key('Enter', 'Enter', 13);
  await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb')}`));
  const id = (await board()).id;
  const boardTab = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
  await fill('[aria-label="Whiteboard title"]', 'Recipes');
  await click('[aria-label="Change whiteboard icon"]');
  await until('picker open', () => cdp.evaluate(shell, `${element('.whiteboard-icon-panel')}.matches(':popover-open')`));
  await screenshot('emoji-dropdown');
  await check('select emoji updates title and sidebar', async () => {
    await click('[aria-label="Pizza food"]'); await saved();
    await until('saved emoji', async () => (await board()).emoji === '🍕');
    assert.equal(await cdp.evaluate(shell, `${element('.tab-select .whiteboard-emoji')}.textContent`), '🍕');
    assert.equal(await cdp.evaluate(shell, `${element('.whiteboard-icon-trigger .whiteboard-emoji')}.textContent`), '🍕');
    await screenshot('recipes-emoji');
  });
  await check('search, keyboard selection and Escape', async () => {
    await click('[aria-label="Change whiteboard icon"]');
    await fill('.whiteboard-icon-panel input', '👩🏽‍🍳');
    await key('Enter', 'Enter', 13); await saved();
    await until('changed emoji', async () => (await board()).emoji === '👩🏽‍🍳');
    await click('[aria-label="Change whiteboard icon"]');
    await key('Escape', 'Escape', 27);
    assert.equal(await cdp.evaluate(shell, `${element('.whiteboard-icon-panel')}.matches(':popover-open')`), false);
    assert.equal((await board()).emoji, '👩🏽‍🍳');
  });
  await check('emoji survives browser restart', async () => {
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
    await until('restored emoji', () => cdp.evaluate(shell, `${element('.whiteboard-icon-trigger .whiteboard-emoji')}?.textContent === '👩🏽‍🍳'`));
    assert.equal((await board()).emoji, '👩🏽‍🍳');
    assert.equal(await cdp.evaluate(shell, `${element('.tab-select .whiteboard-emoji')}.textContent`), '👩🏽‍🍳');
    await screenshot('restored-emoji');
  });
  await check('reset to default icon', async () => {
    await click('[aria-label="Change whiteboard icon"]');
    await click('.whiteboard-icon-panel .emoji-heading button'); await saved();
    await until('default icon', async () => (await board()).emoji === '');
    assert.equal(await cdp.evaluate(shell, `!!${element('.tab-select .whiteboard-emoji')}`), false);
    await screenshot('default-icon');
  });
} catch (error) {
  await screenshot('failure').catch(() => {}); throw error;
} finally {
  await stop(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);
}
