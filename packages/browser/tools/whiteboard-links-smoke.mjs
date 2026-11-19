// Web link cards: convert a browser pane to a link and back, paste a URL onto
// the board, and add one from the empty board's context menu.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';

const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-links-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const cover = await readFile(path.join(repoRoot, 'packages/browser/design/icon/final/app.png'));
const page = (title, body, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head>
  <body style="margin:0;font:18px/1.5 system-ui;background:#fbf7ef;color:#2a2620"><header style="background:#2f6f5e;color:white;padding:28px 36px"><h1 style="margin:0">${title}</h1></header>
  <main style="padding:24px 36px">${body}</main></body></html>`;
const pages = {
  '/garden': page('Planning a shade garden', '<p>Ferns, hostas and astilbe thrive under trees. Start with soil: add leaf mould each autumn, then plant in drifts of three or five.</p><p>Water deeply once a week during the first summer.</p>'),
  '/bread': page('Sourdough for beginners', '<p>A forgiving overnight loaf using a 1:5:5 starter feed.</p>',
    '<meta property="og:title" content="Sourdough for beginners"><meta property="og:description" content="A forgiving overnight loaf with a simple starter schedule."><meta property="og:image" content="/cover.png">'),
  '/trails': page('Coastal trail guide', '<p>Twelve walks along the northern cliffs, with tide tables, parking and difficulty for each route.</p>'),
};
const server = http.createServer((request, response) => {
  if (request.url === '/cover.png') {response.writeHead(200, {'content-type': 'image/png'}); response.end(cover); return;}
  const body = pages[request.url];
  response.writeHead(body ? 200 : 404, {'content-type': 'text/html; charset=utf-8'}); response.end(body || 'Not found');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const root = "document.querySelector('webui-browser-app').shadowRoot";
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
let child, exited, cdp, shell, boardId;
const results = [];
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
  return cdp.evaluate(shell, `(() => {const node = ${element(selector)}; if (!node) throw new Error('Missing ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
}
async function click(target, button = 'left') {
  const p = typeof target === 'string' ? await point(target) : target;
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, shell);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button, clickCount: 1, ...p}, shell);
}
const board = () => cdp.evaluate(shell, `hydra.whiteboards.snapshot().find(board => board.id === ${JSON.stringify(boardId)})`);
const card = async id => (await board()).cards.find(card => card.id === id);
const link = value => JSON.parse(value.content);
async function menuItem(label) {
  await until(`menu item ${label}`, () => cdp.evaluate(shell, `[...${root}.querySelectorAll('[role=menuitem]')].some(item => item.checkVisibility() && item.textContent === ${JSON.stringify(label)})`));
  const p = await cdp.evaluate(shell, `(() => {const item = [...${root}.querySelectorAll('[role=menuitem]')].find(item => item.checkVisibility() && item.textContent === ${JSON.stringify(label)}); const r = item.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await click(p);
}
// Waits for the link's thumbnail and, if a model is available, its description.
async function linkReady(id) {
  await until('link preview', async () => {const value = await card(id); return value?.kind === 'link' && value.assetId && link(value).title;}, 45000);
  await until('thumbnail shown', () => cdp.evaluate(shell, `${element(`[data-card-id="${id}"] .wb-link-thumb img`)}?.naturalWidth > 0`), 15000);
  await until('preview settled', () => cdp.evaluate(shell, `!${element(`[data-card-id="${id}"] .wb-link[data-loading]`)}`), 45000).catch(() => {});
}

try {
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`,
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,950', 'about:blank'],
  {stdio: ['ignore', 'pipe', 'pipe']});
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
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);

  const paneId = crypto.randomUUID();
  boardId = await cdp.evaluate(shell, `(async () => {
    const id = crypto.randomUUID();
    await hydra.whiteboards.client.dispatch('change', {type:'create', id});
    await hydra.whiteboards.client.dispatch('change', {type:'rename', id, title:'Reading list'});
    await hydra.whiteboards.client.dispatch('change', {type:'putCard', id, card: {id:${JSON.stringify(paneId)}, kind:'browser', x:60, y:90, width:520, height:420, content:${JSON.stringify(origin + '/garden')}}});
    await hydra.workspaces.createTab('hydra-whiteboard://' + id);
    return id;
  })()`);
  await until('pane loaded', () => cdp.evaluate(shell, `${element('.wb-browser-navigation')}?.textContent.includes('Planning a shade garden') || [...${root}.querySelectorAll('.wb-browser-navigation input')].some(input => input.value.includes('garden'))`), 30000).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 1500));
  await screenshot('01-browser-pane');

  await check('a browser pane converts to a web link that keeps its URL and shows a screenshot thumbnail', async () => {
    await click(`[data-card-id="${paneId}"] .wb-browser-navigation`, 'right');
    await menuItem('Convert to web link');
    await linkReady(paneId);
    const value = await card(paneId);
    assert.equal(link(value).url, origin + '/garden');
    assert.equal(link(value).title, 'Planning a shade garden');
    assert.equal(value.x, 60); assert.equal(value.y, 90);
    assert.equal(await cdp.evaluate(shell, `${root}.querySelectorAll('.wb-browser-surface').length`), 0, 'link cards never show the live site');
    await screenshot('02-converted-link');
  });

  await check('pasting a URL onto the board creates a web link with the page image', async () => {
    await click('.wb-viewport');
    const before = (await board()).cards.length;
    await cdp.evaluate(shell, `(() => {const data = new DataTransfer(); data.setData('text/plain', ${JSON.stringify(origin + '/bread')});
      ${element('.wb-viewport')}.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, composed: true}));})()`);
    await until('pasted link', async () => (await board()).cards.length === before + 1);
    const pasted = (await board()).cards.at(-1);
    assert.equal(pasted.kind, 'link');
    assert.equal(link(pasted).url, origin + '/bread');
    await linkReady(pasted.id);
    assert.equal(link(await card(pasted.id)).title, 'Sourdough for beginners');
  });

  await check('the empty board context menu adds a web link from a typed URL', async () => {
    const before = (await board()).cards.length;
    const viewport = await cdp.evaluate(shell, `(() => {const r = ${element('.wb-viewport')}.getBoundingClientRect(); return {x: r.x + 120, y: r.y + r.height - 300};})()`);
    await click(viewport, 'right');
    await menuItem('Web link…');
    await until('link prompt', () => cdp.evaluate(shell, `${element('.wb-link-prompt input')} === ${root}.activeElement`));
    await cdp.send('Input.insertText', {text: origin + '/trails'}, shell);
    await screenshot('03-link-prompt');
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r'}, shell);
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13}, shell);
    await until('menu link', async () => (await board()).cards.length === before + 1);
    const added = (await board()).cards.at(-1);
    assert.equal(link(added).url, origin + '/trails');
    await linkReady(added.id);
    await new Promise(resolve => setTimeout(resolve, 500));
    await screenshot('04-three-links');
  });

  await check('a web link converts back to a browser pane at the same URL', async () => {
    await click(`[data-card-id="${paneId}"] .wb-link-host`, 'right');
    await until('link card menu', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('[role=menuitem]')].some(item => item.checkVisibility() && item.textContent === 'Open as web pane')`));
    await screenshot('05-link-card-menu');
    await menuItem('Open as web pane');
    await until('pane restored', async () => (await card(paneId))?.kind === 'browser');
    assert.equal((await card(paneId)).content, origin + '/garden');
    await until('native pane', () => cdp.evaluate(shell, `!!${element(`[data-card-id="${paneId}"] .wb-browser-surface`)}`));
    await new Promise(resolve => setTimeout(resolve, 2000));
    await screenshot('06-back-to-pane');
  });
  console.log('Descriptions:', (await board()).cards.filter(card => card.kind === 'link').map(card => link(card).description));
} catch (error) {
  await screenshot('failure').catch(() => {}); throw error;
} finally {
  const kill = setTimeout(() => child?.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;} finally {clearTimeout(kill); cdp?.socket.close();}
  server.close(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);
}
