import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';
import {createServer} from 'node:http';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-browser-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
let child, exited, cdp, shell;
let launches = 0;
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('X-Frame-Options', 'DENY');
  res.end(`<title>Browser fixture</title><style>body{font:18px system-ui;margin:32px;background:#f6f4ef;color:#253545}h1{font-weight:500}section{height:1400px}input{padding:8px}</style><h1>${req.url === '/second' ? 'Second page' : 'Research notes'}</h1><p>A real browser, right on your whiteboard.</p><input aria-label="Page input" placeholder="Keep a note here"><p><a href="/second">Next page</a></p><section>Scroll to explore</section><p>Bottom of page</p>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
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
async function drag(selector, dx, dy, cancel = false) {
  const p = await point(selector);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...p}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: p.x + dx, y: p.y + dy}, shell);
  if (cancel) await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: p.x + dx, y: p.y + dy}, shell);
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
async function viewportState() {
  return cdp.evaluate(shell, `(() => {
    const card=${element('.wb-card')}, r=card?.getBoundingClientRect();
    return {transform:${element('.wb-world')}.style.transform, zoom:${element('[aria-label="Reset view"]')}.textContent,
      card:r ? {x:r.x,y:r.y,width:r.width,height:r.height} : null};
  })()`);
}
const evaluate = code => cdp.evaluate(shell, code);
async function key(key, code) {for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code: key, windowsVirtualKeyCode: code, text: key === 'Enter' && type === 'keyDown' ? '\r' : ''}, shell);}
try {
  await start();
  await click('.new-tab'); await click('#launcher-results [role=option]');
  await until('whiteboard', () => evaluate(`!!${element('.wb')}`));
  await check('create browser from board menu', async () => {
    const edge = await evaluate(`({x:innerWidth-8,y:innerHeight-45})`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'right', clickCount:1, ...edge}, shell);
    await until('edge menu', () => evaluate(`${element('.wb-context-menu')}.matches(':popover-open')`));
    assert.equal(await evaluate(`${element('.wb-context-menu')}.getBoundingClientRect().bottom <= innerHeight`), true);
    await key('Escape', 27);
    const p = await point('.wb-viewport');
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'right', clickCount:1, ...p}, shell);
    await until('menu', () => evaluate(`${element('.wb-context-menu')}.matches(':popover-open')`));
    await evaluate(`[...${element('.wb-context-menu')}.querySelectorAll('button')].find(button => button.textContent === 'New Web Pane').click()`);
    await key('Enter', 13);
    await until('surface', () => evaluate(`!!${element('.wb-browser-surface cr-tab-webview')}`));
    await saved();
    assert.equal((await board()).cards[0].kind, 'browser');
    await drag('.wb-browser-drag', -460, -340); await saved();
  });
  await check('navigate native browser', async () => {
    await fill('[aria-label="Browser address"]', origin + '/first'); await key('Enter', 13);
    await until('saved URL', async () => (await board()).cards[0].content === origin + '/first');
    await screenshot('browser-inactive');
  });
  const pageTarget = await until('page target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin + '/first'));
  let page = await cdp.attach(pageTarget.targetId);
  const wheel = async () => {const p = await point('.wb-browser-surface'); await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel', ...p, deltaX:0, deltaY:80}, shell);};
  await check('inactive wheel pans board, active wheel scrolls page', async () => {
    const before = (await viewportState()).transform;
    await wheel();
    await until('board pan', async () => (await viewportState()).transform !== before);
    assert.equal(await cdp.evaluate(page, 'scrollY'), 0);
    await click('.wb-browser-shield');
    const active = (await viewportState()).transform;
    await wheel();
    await until('page scroll', () => cdp.evaluate(page, 'scrollY > 0'));
    assert.equal((await viewportState()).transform, active);
    assert.equal(await evaluate(`!!${element('.wb')}`), true, 'page focus retains board selection');
    await screenshot('browser-active');
    await click('[aria-label="Whiteboard title"]');
    assert.equal(await evaluate(`!!${element('.wb-browser-shield')}`), true);
    await cdp.evaluate(page, 'scrollTo(0, 0)');
  });
  async function pageClick(selector) {
    const offset = await evaluate(`(() => {const r=${element('.wb-browser-surface')}.getBoundingClientRect();return {x:r.x,y:r.y,scale:r.width/${element('.wb-browser-surface')}.offsetWidth};})()`);
    const p = await cdp.evaluate(page, `(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'left', clickCount:1,x:offset.x+p.x*offset.scale,y:offset.y+p.y*offset.scale}, shell);
  }
  await check('web-pane link menu, placement, and toolbar history', async () => {
    await click('.wb-browser-shield'); await pageClick('input');
    await cdp.send('Input.insertText', {text:'Persistent page state'}, shell);
    await until('page input', () => cdp.evaluate(page, `document.querySelector('input').value === 'Persistent page state'`));
    const supportsLinks = await evaluate(`(async () => {const {sendWithPromise}=await import('chrome://resources/js/cr.js');return (await sendWithPromise('hydraNativeTabs')).every(tab=>tab.whiteboardLinks);})()`);
    assert.equal(supportsLinks, true, 'Native link routing requires a Hydra binary rebuilt with patch 0019');
    const browserId = (await board()).cards[0].id;
    await pageClick('a');
    await until('native link menu', () => evaluate(`${element('.wb-link-menu')}.matches(':popover-open')`));
    assert.equal((await board()).cards[0].content, origin + '/first', 'Click does not navigate the existing pane');
    await screenshot('native-link-menu');
    await click('.wb-link-menu button:last-child'); await key('Escape', 27);
    assert.equal((await board()).cards.length, 1, 'Escape cancels native-link placement');
    if (await evaluate(`!!${element('.wb-browser-shield')}`)) await click('.wb-browser-shield');
    await cdp.evaluate(page, `document.querySelector('a').target = '_blank'`);
    const tabsBeforeLink = await evaluate('hydra.database.snapshot().tabs.length');
    await pageClick('a');
    await until('new-window link menu', () => evaluate(`${element('.wb-link-menu')}.matches(':popover-open')`));
    assert.equal(await evaluate('hydra.database.snapshot().tabs.length'), tabsBeforeLink, 'target=_blank opens the menu without creating a tab');
    await click('.wb-link-menu button:last-child'); await key('Enter', 13);
    await until('linked pane', async () => (await board()).cards.length === 2);
    const placed = (await board()).cards.find(card => card.id !== browserId);
    assert.equal(placed.content, origin + '/second');
    await until('linked surface mounted', () => evaluate(`!!${element(`[data-card-id="${placed.id}"] .wb-browser-surface cr-tab-webview`)}`));
    await until('linked page loaded', () => evaluate(`${element(`[data-card-id="${placed.id}"] [aria-label="Browser address"]`)}.value === 'Browser fixture'`));
    await saved();
    await screenshot('native-link-placed');
    await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'removeCard',id:${JSON.stringify(fixtureBoardId)},cardId:${JSON.stringify(placed.id)}})`);
    await fill('[aria-label="Browser address"]', origin + '/second'); await key('Enter', 13);
    await until('address navigation', async () => (await board()).cards[0].content === origin + '/second');
    await click('.wb-browser-navigation [aria-label="Back"]');
    await until('back', async () => (await board()).cards[0].content === origin + '/first');
    await click('.wb-browser-navigation [aria-label="Forward"]');
    await until('forward', async () => (await board()).cards[0].content === origin + '/second');
  });
  await check('move, resize, zoom and live page survives board switching', async () => {
    await click('[aria-label="Whiteboard title"]');
    const before = (await board()).cards[0];
    await drag('.wb-browser-drag', 60, 20); await saved();
    await drag('.wb-resize', 100, 40); await saved();
    const after = (await board()).cards[0];
    assert.equal(after.x, before.x+60); assert.equal(after.width, before.width+100);
    await click('[aria-label="Zoom out"]');
    await screenshot('browser-zoomed');
    const target = (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin+'/second');
    page = await cdp.attach(target.targetId);
    await click('.wb-browser-shield'); await pageClick('input');
    await cdp.send('Input.insertText', {text:'Survives board switch'}, shell);
    const current = await evaluate('hydra.workspaces.state().selectedId');
    await evaluate(`hydra.workspaces.createTab('hydra-whiteboard://' + crypto.randomUUID(), 'Other board')`);
    await until('other board', () => evaluate(`!!${element('.wb-missing')}`));
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(current)})`);
    await until('restored surface', () => evaluate(`!!${element('.wb-browser-surface cr-tab-webview')}`));
    assert.equal(await cdp.evaluate(page, `document.querySelector('input').value`), 'Survives board switch');
    await click('.wb-browser-shield'); await pageClick('input');
    await cdp.send('Input.insertText', {text:'!'}, shell);
    assert.equal((await cdp.evaluate(page, `document.querySelector('input').value`)).replace('!', ''), 'Survives board switch');
    await screenshot('browser-restored');
    await saved();
  });
  await check('restart restores browser URL and geometry without sidebar duplicate', async () => {
    const before = (await board()).cards[0];
    await stop(); await start();
    await evaluate(`hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(tab => tab.url === 'hydra-whiteboard://${fixtureBoardId}').id)`);
    await until('restored card', () => evaluate(`!!${element('.wb-browser-surface cr-tab-webview')}`));
    assert.deepEqual((await board()).cards[0], before);
    assert.equal(await evaluate(`hydra.database.snapshot().tabs.some(tab => tab.id === ${JSON.stringify(before.id)})`), false);
    await until('restored address', () => evaluate(`${element('[aria-label="Browser address"]')}.value === 'Browser fixture'`));
    await screenshot('browser-restarted');
  });
  await check('delete closes the owned native page', async () => {
    const id = await evaluate(`${element('.wb-browser-surface cr-tab-webview')}.tabId`);
    await click('[aria-label="Delete card"]'); await saved();
    await until('native closed', () => evaluate(`!hydra.tabs.list().some(tab => tab.id === ${JSON.stringify(id)})`));
    assert.equal((await board()).cards.length, 0);
  });
  console.log('ARTIFACTS', artifacts);
} catch (error) {await screenshot('failure').catch(() => {}); throw error;}
finally {await stop(); await new Promise(resolve => server.close(resolve)); browserLog.end(); events.end();}
