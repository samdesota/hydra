import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';
import {viewerFixture} from './whiteboard-viewer-fixture.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'spelling-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
let child, exited, cdp, shell;
let launches = 0;
const viewer = await viewerFixture('packages/whiteboard/tests/spelling-viewer.tsx');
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
  await cdp.evaluate(shell, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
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
try {
  await start();
  await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(viewer.url)})`);
  const target = await until('fixture page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type === 'page' && target.url === viewer.url));
  shell = await cdp.attach(target.targetId);
  await until('editable card', () => cdp.evaluate(shell, "!!document.querySelector('.ProseMirror strong')"));
  async function capture(name) {
    const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
    const file = path.join(artifacts, `${name}.png`); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
  }
  async function context() {
    const p = await cdp.evaluate(shell, `(() => {const r = document.querySelector('.ProseMirror strong').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'right', clickCount: 1, ...p}, shell);
    await until('card menu', () => cdp.evaluate(shell, "!!document.querySelector('[aria-label=\"Card options\"]:popover-open')"));
  }
  await check('right-click shows loading then three corrections alongside existing actions', async () => {
    await context();
    await until('loading', () => cdp.evaluate(shell, "document.body.textContent.includes('Checking spelling…')"));
    await capture('spelling-loading');
    await until('suggestion', () => cdp.evaluate(shell, "[...document.querySelectorAll('[role=menuitem]')].some(node => node.textContent === 'volunteer')"));
    assert.equal(await cdp.evaluate(shell, "['Insert Markdown','Delete card','Paragraph','Table…'].every(text => document.body.textContent.includes(text))"), true);
    assert.equal(await cdp.evaluate(shell, "document.querySelector('[role=group][aria-label=\"Spelling suggestions\"]').querySelectorAll('[role=menuitem]').length"), 3);
    await capture('spelling-suggestion');
  });
  await check('correction preserves surrounding text and formatting; undo restores it', async () => {
    await cdp.evaluate(shell, "[...document.querySelectorAll('[role=menuitem]')].find(node => node.textContent === 'volunteer').click()");
    assert.equal(await cdp.evaluate(shell, "document.querySelector('.ProseMirror p').textContent"), 'I could volunteer at Prospect Park, or volenteer elsewhere.');
    assert.equal(await cdp.evaluate(shell, "document.querySelector('.ProseMirror strong').textContent"), 'volunteer');
    await capture('spelling-applied');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'z', code:'KeyZ', modifiers:4, windowsVirtualKeyCode:90}, shell);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyUp', key:'z', code:'KeyZ', modifiers:4, windowsVirtualKeyCode:90}, shell);
    await until('undo', () => cdp.evaluate(shell, "document.querySelector('.ProseMirror strong').textContent === 'volenteer'"));
  });
  await check('second and third suggestions replace only the target and remain undoable', async () => {
    for (const correction of ['volunteers', 'volunteered']) {
      await context();
      await until('alternatives', () => cdp.evaluate(shell, "[...document.querySelectorAll('[role=menuitem]')].some(node => node.textContent === 'volunteered')"));
      await cdp.evaluate(shell, `[...document.querySelectorAll('[role=menuitem]')].find(node => node.textContent === ${JSON.stringify(correction)}).click()`);
      assert.equal(await cdp.evaluate(shell, "document.querySelector('.ProseMirror p').textContent"), `I could ${correction} at Prospect Park, or volenteer elsewhere.`);
      assert.equal(await cdp.evaluate(shell, "document.querySelector('.ProseMirror strong').textContent"), correction);
      for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key:'z', code:'KeyZ', modifiers:4, windowsVirtualKeyCode:90}, shell);
      await until('undo alternative', () => cdp.evaluate(shell, "document.querySelector('.ProseMirror strong').textContent === 'volenteer'"));
    }
  });
  await check('expired sign-in explains recovery without hiding existing actions', async () => {
    await cdp.evaluate(shell, "window.spellingAuthError = true");
    await context();
    await until('authentication error', () => cdp.evaluate(shell, "document.body.textContent.includes('Claude sign-in expired. Run “claude auth login”.')"));
    await capture('spelling-authentication');
    assert.equal(await cdp.evaluate(shell, "[...document.querySelectorAll('[role=menuitem]')].some(node => node.textContent === 'Delete card')"), true);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
    await cdp.evaluate(shell, "window.spellingAuthError = false");
  });
  await check('existing paragraph insertion and delete actions still work', async () => {
    await context();
    await cdp.evaluate(shell, "[...document.querySelectorAll('[role=menuitem]')].find(node => node.textContent === 'Paragraph').click()");
    assert.equal(await cdp.evaluate(shell, "document.querySelectorAll('.ProseMirror p').length"), 2);
    await context();
    await cdp.evaluate(shell, "[...document.querySelectorAll('[role=menuitem]')].find(node => node.textContent === 'Delete card').click()");
    assert.equal(await cdp.evaluate(shell, "document.querySelectorAll('.wb-card').length"), 0);
  });
} finally {await stop(); await viewer.close(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);}
