// Two Hydra windows share saved tabs, but each live page renders in one window.
// The other window shows a placeholder with a button to bring the page over,
// and the page comes back by itself once its window stops showing it or
// closes. Whiteboard browser cards follow the same rule, and each window keeps
// its own temporary tabs.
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
const artifacts = process.env.HYDRA_ARTIFACTS ? path.resolve(process.env.HYDRA_ARTIFACTS) : await mkdtemp(path.join(logRoot, 'multi-window-'));
await mkdir(artifacts, {recursive: true});
const profile = path.join(artifacts, 'profile');
await mkdir(profile, {recursive: true});
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));

const page = (title, color) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body style="margin:0;font:22px/1.4 system-ui;background:${color};color:#16181d">
  <main style="padding:32px"><h1 style="margin:0 0 16px">${title}</h1><label>Notes <input id="notes" style="font:inherit"></label></main>
</body></html>`;
const pages = {'/kept': page('Kept page', '#f6e7b4'), '/card': page('Card page', '#c9e7d3'), '/a': page('Window A scratch', '#dfe6f7'), '/b': page('Window B scratch', '#f3d6df')};
const server = http.createServer((request, response) => {
  const body = pages[new URL(request.url, 'http://local').pathname];
  response.writeHead(body ? 200 : 404, {'content-type': 'text/html; charset=utf-8'}); response.end(body || 'Not found');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const root = "document.querySelector('webui-browser-app').shadowRoot";
let child, exited, cdp;
const results = [];
async function check(name, action) {
  try {await action(); results.push({name, passed: true}); console.log('PASS', name);}
  catch (error) {results.push({name, passed: false, error: String(error.stack)}); throw error;}
  finally {await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));}
}
const shots = [];
async function screenshot(session, name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, session);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); shots.push(file); console.log(file);
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const json = value => JSON.stringify(value);
// Where a saved tab's page lives, seen from one window: 'here', 'elsewhere' or 'none'.
const where = (session, id) => cdp.evaluate(session, `sendTabs().then(rows => {const row = rows.find(row => row.id === ${json(id)}); return row ? (row.local ? 'here' : 'elsewhere') : 'none';})`);
const placeholder = (session, selector = '.pane-elsewhere') => cdp.evaluate(session, `!!${root}.querySelector(${json(selector + ' .tab-elsewhere')})`);
const listed = (session, title) => cdp.evaluate(session, `[...${root}.querySelectorAll('.tab-list .tab-row')].some(row => row.textContent.includes(${json(title)}))`);
async function shellFor(targetId) {
  const session = await cdp.attach(targetId);
  await until('shell ready', () => cdp.evaluate(session, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"), 30000);
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, session);
  await cdp.evaluate(session, "import('chrome://resources/js/cr.js').then(cr => {window.sendTabs = () => cr.sendWithPromise('hydraNativeTabs');})");
  return session;
}
const shells = async () => (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser'));

try {
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`,
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1280,820', 'about:blank'],
  {stdio: ['ignore', 'pipe', 'pipe']});
  let launchError;
  child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const first = await until('Hydra shell', async () => (await shells())[0]);
  const a = await shellFor(first.targetId);

  // Window A: a kept page with typed state, a scratch (temporary) page, and a board with a browser card.
  const kept = await cdp.evaluate(a, `hydra.workspaces.createTab(${json(origin + '/kept')}, 'Kept page', null, {permanent: true}).then(row => row.id)`);
  const keptPage = await cdp.attach((await until('kept page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin + '/kept'), 20000)).targetId);
  await until('kept page loaded', () => cdp.evaluate(keptPage, "!!document.getElementById('notes')"));
  await cdp.evaluate(keptPage, "document.getElementById('notes').value = 'typed in window A'");
  await cdp.evaluate(a, `hydra.workspaces.createTab(${json(origin + '/a')}, 'Window A scratch')`);
  const cardId = crypto.randomUUID();
  const board = await cdp.evaluate(a, `(async () => {
    const id = crypto.randomUUID();
    await hydra.whiteboards.client.dispatch('change', {type: 'create', id});
    await hydra.whiteboards.client.dispatch('change', {type: 'rename', id, title: 'Shared board'});
    await hydra.whiteboards.client.dispatch('change', {type: 'putCard', id, card: {id: ${json(cardId)}, kind: 'browser', x: 40, y: 60, width: 560, height: 360, content: ${json(origin + '/card')}}});
    return (await hydra.workspaces.createTab('hydra-whiteboard://' + id, 'Shared board', null, {permanent: true})).id;
  })()`);
  await until('card renders in A', async () => await where(a, cardId) === 'here', 20000);
  await cdp.evaluate(a, `hydra.workspaces.selectTab(${json(kept)})`);

  const before = new Set((await shells()).map(t => t.targetId));
  await cdp.send('Target.createTarget', {url: origin + '/b', newWindow: true});
  const second = await until('second window', async () => (await shells()).find(t => !before.has(t.targetId)), 20000);
  const b = await shellFor(second.targetId);
  // Give presence a moment to settle in the new window.
  await sleep(1500);

  await check('each window lists only its own temporary tabs; kept tabs are shared', async () => {
    await until('B lists its own scratch tab', () => listed(b, 'Window B scratch'), 10000);
    assert.equal(await listed(b, 'Window A scratch'), false, 'B lists A\'s temporary tab');
    assert.equal(await listed(a, 'Window B scratch'), false, 'A lists B\'s temporary tab');
    assert.equal(await listed(b, 'Kept page'), true, 'B is missing the shared kept tab');
    assert.equal(await listed(a, 'Window A scratch'), true);
    await screenshot(b, '01-window-b-own-temporary-tabs');
  });

  await check('selecting a tab rendered by another window shows a placeholder, not a duplicate', async () => {
    await cdp.evaluate(b, `hydra.workspaces.selectTab(${json(kept)})`);
    await until('B placeholder', () => placeholder(b), 10000);
    assert.equal(await where(a, kept), 'here', 'A lost the page it shows');
    await sleep(2500);
    assert.equal(await where(a, kept), 'here', 'B pulled the page while A shows it');
    await screenshot(b, '02-window-b-placeholder');
  });

  await check('Bring to this window moves the live page, keeping its state', async () => {
    await cdp.evaluate(b, `${root}.querySelector('.pane-elsewhere .tab-elsewhere .ds-button').click()`);
    await until('page moved to B', async () => await where(b, kept) === 'here', 10000);
    await until('A placeholder', () => placeholder(a), 10000);
    await until('B placeholder gone', async () => !await placeholder(b), 5000);
    assert.equal(await cdp.evaluate(keptPage, "document.getElementById('notes').value"), 'typed in window A', 'page state was lost');
    await sleep(2500);
    assert.equal(await where(b, kept), 'here', 'A pulled the page back while B shows it');
    await sleep(500);
    await screenshot(b, '03-window-b-after-bring');
    await screenshot(a, '04-window-a-placeholder');
  });

  await check('the page returns once the other window shows a different tab', async () => {
    const scratch = await cdp.evaluate(b, `hydra.database.snapshot().tabs.find(tab => tab.url === ${json(origin + '/b')}).id`);
    await cdp.evaluate(b, `hydra.workspaces.selectTab(${json(scratch)})`);
    await until('page back in A', async () => await where(a, kept) === 'here', 15000);
    await until('A placeholder gone', async () => !await placeholder(a), 5000);
    assert.equal(await cdp.evaluate(keptPage, "document.getElementById('notes').value"), 'typed in window A');
  });

  await check('a board open in both windows renders its browser card in one, with a placeholder in the other', async () => {
    await cdp.evaluate(a, `hydra.workspaces.selectTab(${json(board)})`);
    await until('A renders the card', async () => await where(a, cardId) === 'here' && cdp.evaluate(a, `!!${root}.querySelector('[data-card-id="${cardId}"] .wb-browser-surface cr-tab-webview')`), 15000);
    await cdp.evaluate(b, `hydra.workspaces.selectTab(${json(board)})`);
    await until('B card placeholder', () => placeholder(b, `[data-card-id="${cardId}"]`), 15000);
    assert.equal(await where(a, cardId), 'here', 'B took the card A shows');
    assert.equal(await cdp.evaluate(b, `${root}.querySelector('[data-card-id="${cardId}"] .wb-browser-error')?.textContent || ''`), '', 'B shows an error');
    assert.equal(await cdp.evaluate(b, `${root}.querySelector('.error')?.textContent || ''`), '', 'B shows a shell error');
    await sleep(500);
    await screenshot(a, '05-window-a-board-renders-card');
    await screenshot(b, '06-window-b-board-card-placeholder');
  });

  await check('the card comes to the other window when its window leaves the board', async () => {
    await cdp.evaluate(a, `hydra.workspaces.selectTab(${json(kept)})`);
    await until('B renders the card', async () => await where(b, cardId) === 'here', 15000);
    await until('B card mounted', () => cdp.evaluate(b, `!!${root}.querySelector('[data-card-id="${cardId}"] .wb-browser-surface cr-tab-webview')`), 10000);
    await until('B card placeholder gone', async () => !await placeholder(b, `[data-card-id="${cardId}"]`), 5000);
    await sleep(500);
    await screenshot(b, '07-window-b-board-card-renders');
  });

  await check('closing the window that shows a page returns it to the window that wants it', async () => {
    // B takes the kept page; A waits behind a placeholder.
    await cdp.evaluate(b, `hydra.workspaces.selectTab(${json(kept)})`);
    await until('B placeholder for kept page', () => placeholder(b), 10000);
    await cdp.evaluate(b, `${root}.querySelector('.pane-elsewhere .tab-elsewhere .ds-button').click()`);
    await until('page moved to B', async () => await where(b, kept) === 'here', 10000);
    await until('A placeholder', () => placeholder(a), 10000);
    await cdp.evaluate(b, "import('/browser.mojom-webui.js').then(({browserProxyFactory}) => {setTimeout(() => browserProxyFactory.getInstance().handler.close(), 0);})");
    await until('B closed', async () => !(await shells()).some(t => t.targetId === second.targetId), 15000);
    await until('page back in A', async () => await where(a, kept) === 'here', 15000);
    await until('A placeholder gone', async () => !await placeholder(a), 5000);
    assert.ok(await cdp.evaluate(a, `hydra.database.snapshot().tabs.some(tab => tab.id === ${json(kept)})`), 'kept tab row was removed');
    await sleep(500);
    await screenshot(a, '08-window-a-after-b-closed');
  });
  console.log('All multi-window checks passed.');
} catch (error) {
  console.error(error.stack);
  for (const target of await shells().catch(() => [])) {
    const session = await cdp.attach(target.targetId).catch(() => undefined);
    if (session) await screenshot(session, 'failure-' + target.targetId.slice(0, 6)).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  const kill = setTimeout(() => child?.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;} finally {clearTimeout(kill); cdp?.socket.close();}
  server.close(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);
}
