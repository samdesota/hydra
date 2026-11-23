// Drags a live sidebar tab onto a whiteboard, then opens the card as a tab again.
// The page keeps its state both ways: it moves rather than reloading.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';

const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-tab-drop-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(`<title>Fixture video</title><style>body{font:18px system-ui;margin:32px;background:#f6f4ef;color:#253545}</style><h1>Fixture video</h1><p>A page with state worth keeping.</p><input aria-label="Page input">`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const results = [];
let cdp, shell;
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`,
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,950', 'about:blank'],
{stdio: ['ignore', 'pipe', 'pipe']});
let launchError;
child.on('error', error => {launchError = error;});
const exited = new Promise(resolve => child.once('close', resolve));
child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});

const evaluate = code => cdp.evaluate(shell, code);
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
const frame = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
async function check(name, action) {
  try {await action(); results.push({name, passed: true}); console.log('PASS', name);}
  catch (error) {results.push({name, passed: false, error: String(error.stack)}); throw error;}
  finally {await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));}
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
}
async function point(selector) {
  return evaluate(`(() => {const node = ${element(selector)}; if (!node) throw new Error('Missing ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
}
const mouse = (type, p, extra = {}) => cdp.send('Input.dispatchMouseEvent', {type, button: 'left', ...p, ...extra}, shell);
async function key(name, code) {for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key: name, code: name, windowsVirtualKeyCode: code, text: name === 'Enter' && type === 'keyDown' ? '\r' : ''}, shell);}
const openMenu = `[...${root}.querySelectorAll('.wb-context-menu')].find(menu => menu.matches(':popover-open'))`;
const board = () => evaluate('hydra.whiteboards.snapshot()[0]');
const tabs = () => evaluate('hydra.database.snapshot().tabs');
async function pageInput() {
  const target = await until('fixture page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.startsWith(origin)));
  const page = await cdp.attach(target.targetId);
  return {page, value: () => cdp.evaluate(page, "document.querySelector('input').value")};
}

try {
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 120000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await frame();

  let pageTab;
  await check('a web tab with page state and a whiteboard', async () => {
    pageTab = (await evaluate(`hydra.workspaces.createTab(${JSON.stringify(origin + '/video')}, 'Fixture video').then(row => row.id)`));
    const {page} = await pageInput();
    await cdp.evaluate(page, "document.querySelector('input').value = 'Kept while moving'");
    await until('new-tab popup', async () => {
      if (await evaluate(`!!${element('.new-tab-popup')}?.open`)) return true;
      const p = await point('.new-tab'); for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await mouse(type, p, {clickCount: 1});
      await evaluate('new Promise(resolve => setTimeout(resolve, 250))');
      return evaluate(`!!${element('.new-tab-popup')}?.open`);
    });
    await key('Enter', 13);
    await until('whiteboard', () => evaluate(`!!${element('.wb-viewport')}`));
    await until('sidebar rows', () => evaluate(`!!${element(`.tab-row[data-item-id="${pageTab}"]`)}`));
  });

  await check('dragging the tab over the board highlights it', async () => {
    const from = await point(`.tab-row[data-item-id="${pageTab}"]`), to = await point('.wb-viewport');
    await mouse('mouseMoved', from);
    await mouse('mousePressed', from, {clickCount: 1});
    for (let step = 1; step <= 12; step++) {
      await mouse('mouseMoved', {x: from.x + (to.x - from.x) * step / 12, y: from.y + (to.y - from.y) * step / 12}, {buttons: 1});
      await frame();
    }
    await until('board highlighted', () => evaluate(`${element('.wb-viewport')}.dataset.cardDrop === 'over'`));
    await screenshot('1-dragging-tab-over-board');
    await mouse('mouseReleased', to, {clickCount: 1});
  });

  await check('dropping moves the live page into a browser card', async () => {
    await until('browser card', async () => (await board())?.cards.some(card => card.kind === 'browser'));
    const card = (await board()).cards.find(card => card.kind === 'browser');
    assert.equal(card.content, origin + '/video');
    await until('tab row removed', async () => !(await tabs()).some(tab => tab.id === pageTab));
    await until('card shows the page', () => evaluate(`!!${element(`.wb-card[data-card-id="${card.id}"] .wb-browser-surface cr-tab-webview`)}`));
    const {value} = await pageInput();
    assert.equal(await value(), 'Kept while moving', 'the page moved instead of reloading');
    await until('board not highlighted', () => evaluate(`!${element('.wb-viewport')}.dataset.cardDrop`));
    await frame();
    await screenshot('2-tab-now-a-card');
  });

  const rightClickCard = async card => {
    const p = await point(`.wb-card[data-card-id="${card.id}"] .wb-browser-drag`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'right', clickCount: 1, ...p}, shell);
    await until('card menu', () => evaluate(`!!${openMenu}`));
  };
  const choose = label => evaluate(`[...${openMenu}.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);

  await check('Open as new tab keeps the card and opens a copy', async () => {
    const card = (await board()).cards.find(card => card.kind === 'browser');
    await rightClickCard(card);
    const labels = await evaluate(`[...${openMenu}.querySelectorAll('button')].map(button => button.textContent.trim())`);
    assert.ok(labels.includes('Move to tab') && labels.includes('Open as new tab'), labels.join(', '));
    await screenshot('3-card-menu-tab-options');
    const before = new Set((await tabs()).map(tab => tab.id));
    await choose('Open as new tab');
    const copy = await until('copy tab', async () => (await tabs()).find(tab => !before.has(tab.id) && tab.url.startsWith(origin)));
    await until('copy selected', () => evaluate(`hydra.workspaces.state().selectedId === ${JSON.stringify(copy.id)}`));
    assert.ok((await board()).cards.some(row => row.id === card.id), 'the card stays on the board');
    await until('two pages', async () => (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && t.url.startsWith(origin)).length === 2);
    await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(copy.id)})`);
    await until('copy closed', async () => (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && t.url.startsWith(origin)).length === 1);
    await until('board shown again', () => evaluate(`!!${element(`.wb-card[data-card-id="${card.id}"] .wb-browser-drag`)}`));
  });

  let newTab;
  await check('Move to tab restores the live page as a tab', async () => {
    const card = (await board()).cards.find(card => card.kind === 'browser');
    await rightClickCard(card);
    const before = new Set((await tabs()).map(tab => tab.id));
    await choose('Move to tab');
    await until('card removed', async () => !(await board()).cards.some(row => row.id === card.id));
    newTab = await until('new tab', async () => (await tabs()).find(tab => !before.has(tab.id) && tab.url.startsWith(origin)));
    await until('tab selected', () => evaluate(`hydra.workspaces.state().selectedId === ${JSON.stringify(newTab.id)}`)).catch(async error => {
      console.log('DEBUG', JSON.stringify(await evaluate(`({state: hydra.workspaces.state(), tabs: hydra.database.snapshot().tabs, error: ${root}.querySelector('[role=alert]')?.textContent})`), null, 1), newTab.id);
      throw error;
    });
    const {value} = await pageInput();
    assert.equal(await value(), 'Kept while moving', 'the tab shows the same live page');
    const visible = await until('page visible in the tab layout', () => evaluate(`(() => {
      const region = document.querySelector('webui-browser-app').shadowRoot.querySelector('#contentRegion')?.shadowRoot;
      const views = [...(region?.querySelectorAll('cr-tab-webview') || [])];
      return views.some(view => !view.dataset.hydraEmbedded && getComputedStyle(view).visibility !== 'hidden' && view.getBoundingClientRect().width > 200);
    })()`));
    assert.ok(visible);
    await frame();
    await screenshot('4-card-opened-as-tab');
  });
  await check('the moved page has one native tab', async () => {
    const pages = (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && t.url.startsWith(origin));
    assert.equal(pages.length, 1);
  });
} finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); server.close();}
  console.log('Artifacts:', artifacts);
}
