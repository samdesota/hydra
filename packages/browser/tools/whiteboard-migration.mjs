// Upgrade a legacy IndexedDB fixture in an isolated profile using the production
// shell and worker. HYDRA_LEGACY_INDEXEDDB may name a whiteboard-only copied
// origin directory; the source is read-only and never used as a browser profile.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {cp, mkdir, mkdtemp, readFile, writeFile, rm, readdir} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/whiteboard-migration-'));
const profile = path.join(artifacts, 'profile'), fixtureUi = path.join(artifacts, 'fixture-ui');
await mkdir(profile); await mkdir(fixtureUi);
await writeFile(path.join(fixtureUi, 'shell.js'), 'window.hydraMigrationFixture = true;');
await writeFile(path.join(fixtureUi, 'shell.css'), '');
if (process.env.HYDRA_LEGACY_INDEXEDDB) {
  await cp(process.env.HYDRA_LEGACY_INDEXEDDB, path.join(profile, 'Default/IndexedDB/chrome_webui-browser_0'), {recursive: true});
}
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
let child, exited, cdp, shell;
const results = [];
async function start(fixture = false) {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${fixture ? fixtureUi : path.join(repoRoot, '.local/ui-dev')}`,
    `--hydra-agent-runtime=${path.join(repoRoot, '.local/agents-worker')}`,
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--disable-background-networking',
    '--enable-logging=stderr', '--window-size=1440,950', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
  let launchError; child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', (code, signal) => resolve({code, signal})));
  child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 300000);
  const [port, endpoint] = active.trim().split('\n'); cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(row => row.type !== 'tab' && row.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, fixture ? '!!window.hydraMigrationFixture' : "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); return await exited;}
  finally {clearTimeout(kill); cdp?.socket.close();}
}
async function readLegacy() {
  return cdp.evaluate(shell, `new Promise((resolve,reject)=>{const request=indexedDB.open('hydra-whiteboards',1);request.onsuccess=()=>{const db=request.result;const q=db.transaction('state').objectStore('state').get('profile');q.onsuccess=()=>{resolve(q.result);db.close();};q.onerror=()=>reject(q.error);};request.onerror=()=>reject(request.error);})`);
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
}
async function check(name, operation) {
  try {await operation(); results.push({name, passed: true}); console.log('PASS', name);}
  catch (error) {results.push({name, passed: false, error: String(error.stack)}); throw error;}
  finally {await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));}
}
const sorted = boards => [...boards].sort((a, b) => a.id.localeCompare(b.id));
try {
  await start(true);
  if (!process.env.HYDRA_LEGACY_INDEXEDDB) {
    const assetId = crypto.randomUUID();
    const base = {x: 100, y: 100, width: 340, height: 300};
    const image = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'), Buffer.alloc(700_000)]);
    const board = {version: 1, id: crypto.randomUUID(), title: 'Existing personal board', cards: [
      {...base, id: crypto.randomUUID(), kind: 'markdown', content: '# Migration check\n\nKeep this board and its images.'},
      {...base, x: 480, id: crypto.randomUUID(), kind: 'image', content: 'Existing image', assetId},
    ], assets: [{id: assetId, name: 'existing.png', data: 'data:image/png;base64,' + image.toString('base64')}]};
    const snapshot = {version: 1, revision: 12, boards: [board]};
    await cdp.evaluate(shell, `new Promise((resolve,reject)=>{const request=indexedDB.open('hydra-whiteboards',1);request.onupgradeneeded=()=>request.result.createObjectStore('state');request.onsuccess=()=>{const db=request.result,tx=db.transaction('state','readwrite',{durability:'strict'});tx.objectStore('state').put(${JSON.stringify(snapshot)},'profile');tx.oncomplete=()=>{db.close();resolve(true);};tx.onerror=()=>reject(tx.error);};request.onerror=()=>reject(request.error);})`);
  }
  const original = await readLegacy(); assert.ok(original?.boards.length, 'Fixture must contain existing boards');
  await writeFile(path.join(artifacts, 'legacy-snapshot.json'), JSON.stringify(original));
  console.log(`Legacy fixture: ${original.boards.length} boards, ${original.boards.reduce((n, b) => n + b.cards.length, 0)} cards, ${original.boards.reduce((n, b) => n + b.assets.length, 0)} images`);
  await stop(); await start();
  const id = original.boards[0].id;
  await check('upgrade imports every existing board exactly and retains the legacy snapshot', async () => {
    await until('migrated boards', () => cdp.evaluate(shell, `hydra.whiteboards.snapshot().length === ${original.boards.length}`));
    assert.deepEqual(sorted(await cdp.evaluate(shell, 'hydra.whiteboards.snapshot()')), sorted(original.boards));
    assert.deepEqual(await readLegacy(), original);
    await cdp.evaluate(shell, `hydra.workspaces.createTab('hydra-whiteboard://${id}', 'Migrated board')`);
    await until('board displayed', () => cdp.evaluate(shell, `!!${root}.querySelector('.wb')`));
    await screenshot('migrated-board');
    assert.ok((await readdir(path.join(profile, 'Default/Agents/whiteboards'))).length > 0);
  });
  await check('separate windows synchronize through the backend', async () => {
    const existing = new Set((await cdp.send('Target.getTargets')).targetInfos.map(row => row.targetId));
    await cdp.send('Target.createTarget', {url: 'about:blank', newWindow: true});
    const target = await until('second shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(row => !existing.has(row.targetId) && row.type !== 'tab' && row.url.startsWith('chrome://webui-browser')));
    const second = await cdp.attach(target.targetId);
    await until('second replica', () => cdp.evaluate(second, `window.hydra?.whiteboards.snapshot().some(board=>board.id==='${id}')`));
    await cdp.evaluate(second, `hydra.whiteboards.client.dispatch('change',{type:'rename',id:'${id}',title:'Migrated and edited'})`);
    await until('change reaches first window', () => cdp.evaluate(shell, `hydra.whiteboards.snapshot().find(board=>board.id==='${id}').title==='Migrated and edited'`));
    assert.deepEqual(await readLegacy(), original);
  });
  const expected = await cdp.evaluate(shell, 'hydra.whiteboards.snapshot()');
  await check('clean browser restart retains backend edits and never reimports stale legacy data', async () => {
    const exit = await stop(); assert.equal(exit?.code, 0, `Browser shutdown: ${JSON.stringify(exit)}`);
    await start();
    assert.deepEqual(sorted(await cdp.evaluate(shell, 'hydra.whiteboards.snapshot()')), sorted(expected));
    assert.deepEqual(await readLegacy(), original);
    await cdp.evaluate(shell, `hydra.workspaces.createTab('hydra-whiteboard://${id}', 'Migrated board')`);
    await until('reopened board', () => cdp.evaluate(shell, `!!${root}.querySelector('.wb')`));
    await screenshot('reopened-board');
  });
} catch (error) {await screenshot('failure').catch(() => {}); throw error;}
finally {await stop(); log.end(); events.end(); console.log('Artifacts:', artifacts);}
