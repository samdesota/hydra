// App cards and app tabs keep their running document across tab switches.
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/app-keepalive-'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
const cli = path.join(repoRoot, 'packages/app-kit/tools/cli.mjs'), fixture = path.join(artifacts, 'fixture', 'keepalive');
await promisify(execFile)(process.execPath, [cli, 'create', fixture]);
await promisify(execFile)(process.execPath, [cli, 'build', fixture]);

let child, exited, cdp, shell;
const screenshots = [], checks = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
    '--enable-logging=stderr', '--window-size=1400,1000', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
  let error; child.on('error', value => {error = value;}); exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
  const active = await until('debugging port', async () => {if (error) throw error; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n'); cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await cdp.send('Runtime.enable', {}, shell);
  await until('ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!hydra.whiteboards"));
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;} finally {clearTimeout(kill); cdp?.socket.close();}
}
const evaluate = code => cdp.evaluate(shell, code);
async function shot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); screenshots.push(file);
}
async function check(name, run) {
  try {await run(); checks.push({name, ok: true}); console.log('ok -', name);}
  catch (error) {checks.push({name, ok: false, error: String(error?.stack || error)}); console.error('not ok -', name, '\n', error); throw error;}
}
const tabId = url => evaluate(`hydra.database.snapshot().tabs.find(t => t.url === ${JSON.stringify(url)})?.id`);
const select = async url => {const id = await until(`tab ${url}`, () => tabId(url)); await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(id)})`);};
// The visible app iframe under `host`, tagged in the shell so identity survives checks.
const frameIn = host => `${root}.querySelector(${JSON.stringify(host + ' iframe')})`;
const parked = `${root}.querySelector('.kept-views-parking')`;
// The app document runs in its own chrome-untrusted frame target; drive it there.
// A re-shown out-of-process frame paints a few frames after it is laid out.
// An unsaved draft in the starter app's note title: lost if the app reloads.
// Typing implies a user gesture; Chromium ignores focus() from a cross-origin
// frame without one (BlockingFocusWithoutUserActivation).
const draft = (session, text) => cdp.evaluate(session, `(() => {const input = document.querySelector('input:not([type=search])'); input.focus(); document.execCommand('insertText', false, ${JSON.stringify(text)}); return input.value;})()`, true);
const draftValue = session => cdp.evaluate(session, `document.querySelector('input:not([type=search])').value`);
const painted = session => cdp.evaluate(session, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 100))))');
async function appTargets() {
  return (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'iframe' && t.url.startsWith('chrome-untrusted://hydra-app/'));
}
async function appSession(known) {
  const target = await until('app frame', async () => (await appTargets()).find(t => !known.includes(t.targetId)), 30000);
  const session = await cdp.attach(target.targetId);
  await until('app rendered', () => cdp.evaluate(session, `!!document.querySelector('#root')?.children.length`), 30000);
  return {session, targetId: target.targetId};
}

try {
  await start();
  const appId = await evaluate(`(async () => {
    await hydra.apps.request({type: 'install', directory: ${JSON.stringify(path.join(fixture, '.hydra'))}});
    return (await hydra.apps.request({type: 'list'})).find(app => app.manifest.name === 'keepalive')?.id;
  })()`);
  assert.ok(appId, 'fixture app installed');
  const appLink = `hydra-app://${appId}`;
  const cardId = crypto.randomUUID();
  const [boardA, boardB] = await evaluate(`(async () => {
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    for (const [id, title] of [[ids[0], 'App board'], [ids[1], 'Other board']]) {
      await hydra.whiteboards.client.dispatch('change', {type: 'create', id});
      await hydra.whiteboards.client.dispatch('change', {type: 'rename', id, title});
    }
    await hydra.whiteboards.client.dispatch('change', {type: 'putCard', id: ids[0], card: {id: ${JSON.stringify(cardId)}, kind: 'app', content: ${JSON.stringify(appLink)}, x: 40, y: 40, width: 900, height: 700}});
    await hydra.workspaces.createTab('https://example.com/');
    await hydra.workspaces.createTab('hydra-whiteboard://' + ids[1]);
    await hydra.workspaces.createTab('hydra-whiteboard://' + ids[0]);
    return ids;
  })()`);
  const boardUrl = id => 'hydra-whiteboard://' + id;

  let card;
  await check('app card opens on its board', async () => {
    await until('app card frame', () => evaluate(`!!${frameIn('.wb-app-content')}`), 30000);
    card = await appSession([]);
    await cdp.evaluate(card.session, `window.__kept = 'card state'`);
    assert.equal(await draft(card.session, 'Draft kept on the board'), 'Draft kept on the board');
    await evaluate(`(() => {const frame = ${frameIn('.wb-app-content')}; window.__keptCard = frame; window.__cardLoads = 0; frame.addEventListener('load', () => window.__cardLoads++);})()`);
    await shot('01-app-card');
  });
  await check('app card survives switching to another board and back', async () => {
    await select(boardUrl(boardB));
    await until('other board shown', () => evaluate(`!${frameIn('.wb-app-content')} && ${parked}.contains(window.__keptCard)`), 20000);
    await shot('02-other-board-app-parked');
    await select(boardUrl(boardA));
    await until('app card restored', () => evaluate(`${frameIn('.wb-app-content')} === window.__keptCard`), 20000);
    assert.equal(await cdp.evaluate(card.session, 'window.__kept'), 'card state');
    assert.equal(await draftValue(card.session), 'Draft kept on the board');
    assert.equal(await evaluate('window.__cardLoads'), 0, 'app iframe did not reload');
    assert.equal((await appTargets()).length, 1);
    await painted(card.session);
    await shot('03-app-card-restored');
  });
  await check('app card survives switching to a web tab and back', async () => {
    await select('https://example.com/');
    await until('web tab shown', () => evaluate(`${parked}.contains(window.__keptCard)`), 20000);
    await select(boardUrl(boardA));
    await until('app card restored', () => evaluate(`${frameIn('.wb-app-content')} === window.__keptCard`), 20000);
    assert.equal(await cdp.evaluate(card.session, 'window.__kept'), 'card state');
    assert.equal(await evaluate('window.__cardLoads'), 0);
  });

  let tab;
  await check('app tab survives switching away and back', async () => {
    await evaluate(`hydra.workspaces.createTab(${JSON.stringify(appLink)})`);
    await until('app tab frame', () => evaluate(`!!${frameIn('.app-view')}`), 30000);
    tab = await appSession([card.targetId]);
    await cdp.evaluate(tab.session, `window.__kept = 'tab state'`);
    assert.equal(await draft(tab.session, 'Draft kept in the tab'), 'Draft kept in the tab');
    await evaluate(`(() => {const frame = ${frameIn('.app-view')}; window.__keptTab = frame; window.__tabLoads = 0; frame.addEventListener('load', () => window.__tabLoads++);})()`);
    await shot('04-app-tab');
    await select(boardUrl(boardA));
    await until('board shown', () => evaluate(`${parked}.contains(window.__keptTab) && ${frameIn('.wb-app-content')} === window.__keptCard`), 20000);
    await select(appLink);
    await until('app tab restored', () => evaluate(`${frameIn('.app-view')} === window.__keptTab`), 20000);
    assert.equal(await cdp.evaluate(tab.session, 'window.__kept'), 'tab state');
    assert.equal(await draftValue(tab.session), 'Draft kept in the tab');
    assert.equal(await evaluate('window.__tabLoads'), 0, 'app tab iframe did not reload');
    await painted(tab.session);
    await shot('05-app-tab-restored');
  });
  await check('closing the app tab and deleting the card dispose their apps', async () => {
    const id = await tabId(appLink);
    await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(id)})`);
    await until('app tab disposed', () => evaluate(`!window.__keptTab.isConnected`), 20000);
    await evaluate(`hydra.whiteboards.client.dispatch('change', {type: 'removeCard', id: ${JSON.stringify(boardA)}, cardId: ${JSON.stringify(cardId)}})`);
    await until('app card disposed', () => evaluate(`!window.__keptCard.isConnected && !${parked}.children.length`), 20000);
    await until('app frames closed', async () => (await appTargets()).length === 0, 20000);
  });
} finally {
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({checks, screenshots}, null, 2));
  await stop();
  console.log(artifacts);
}
