// Board file URLs belong to one PDF reader in one profile and stop working once it is gone.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import {samplePdf} from '../../whiteboard/tests/pdf-fixture.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/whiteboard-file-urls-'));
const userData = path.join(artifacts, 'profile'); await mkdir(userData);
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const pdf = Buffer.from(samplePdf(3)).toString('base64');
let child, exited, cdp;
async function start(...args) {
  await rm(path.join(userData, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${userData}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
    '--enable-logging=stderr', '--window-size=1400,1000', ...args], {stdio: ['ignore', 'pipe', 'pipe']});
  exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
  const active = await until('debugging port', () => readFile(path.join(userData, 'DevToolsActivePort'), 'utf8'), 30000);
  const [port, endpoint] = active.trim().split('\n'); cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  sessions.clear();
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;} finally {clearTimeout(kill); cdp?.socket.close();}
}
const targets = async () => (await cdp.send('Target.getTargets')).targetInfos;
const sessions = new Map();
const attach = async id => {if (!sessions.has(id)) sessions.set(id, await cdp.attach(id)); return sessions.get(id);};
const evaluate = (session, code) => cdp.evaluate(session, code);
const ready = session => until('shell ready', () => evaluate(session, "document.documentElement.dataset.hydraReady === 'true' && !!hydra.whiteboards?.native"), 30000);
async function openShell(known = []) {
  const target = await until('shell', async () => (await targets()).find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser') && !known.includes(t.targetId)), 30000);
  const session = await attach(target.targetId); await ready(session);
  return {id: target.targetId, session};
}
// Every connected PDF reader, by the file URL it was given.
async function readers() {
  const found = new Map();
  for (const target of (await targets()).filter(t => t.type === 'iframe' && t.url.startsWith('chrome-untrusted://hydra-pdf/'))) {
    try {
      const session = await attach(target.targetId), url = await evaluate(session, 'window.hydraPdfConnect?.data.url');
      if (url) found.set(url, session);
    } catch {} // The frame closed meanwhile.
  }
  return found;
}
const newReader = known => until('new PDF reader', async () => {
  for (const [url, session] of await readers()) if (!known.includes(url)) return {url, session};
}, 30000);
const read = (session, url) => evaluate(session, `fetch(${JSON.stringify(url)}+'?offset=0&length=5').then(async r=>r.ok?await r.text():'denied',()=>'denied')`);
const live = async (session, url, what) => assert.equal(await read(session, url), '%PDF-', what);
const revoked = async (session, url, what) => assert.equal(await until(what, async () => await read(session, url) === 'denied' && 'denied', 5000), 'denied');
const board = session => evaluate(session, `(async()=>{const boardId=crypto.randomUUID();
  await hydra.whiteboards.client.dispatch('change',{type:'create',id:boardId});
  const asset=await hydra.whiteboards.uploadFile(boardId,'Guide.pdf',${JSON.stringify(pdf)});
  await hydra.workspaces.createTab('hydra-whiteboard://'+boardId); return {boardId,assetId:asset.id};})()`);
const addCard = (session, {boardId, assetId}, x) => evaluate(session, `(async()=>{const id=crypto.randomUUID();
  await hydra.whiteboards.client.dispatch('change',{type:'putCard',id:${JSON.stringify(boardId)},card:{id,kind:'pdf',content:'',assetId:${JSON.stringify(assetId)},x:${x},y:90,width:380,height:500}}); return id;})()`);
const checks = [];
const passed = text => {checks.push(text); console.log('✓', text);};
try {
  // Headless Hydra cannot open another profile once running, so create two
  // regular profiles and let one launch restore both in the same process.
  const profiles = ['Default', 'Profile 2'];
  for (const profile of profiles) {await start(`--profile-directory=${profile}`, 'about:blank'); await openShell(); await stop();}
  const stateFile = path.join(userData, 'Local State'), state = JSON.parse(await readFile(stateFile, 'utf8'));
  state.profile.last_active_profiles = profiles;
  state.profile.show_picker_on_startup = false;
  await writeFile(stateFile, JSON.stringify(state));
  await start('--restore-last-session');
  const shell = await openShell(), other = await openShell([shell.id]);
  const contexts = (await targets()).filter(t => [shell.id, other.id].includes(t.targetId)).map(t => t.browserContextId);
  assert.equal(new Set(contexts).size, 2, 'the two shells belong to different profiles');
  const first = await board(shell.session);
  const cardA = await addCard(shell.session, first, 20), a = await newReader([]);
  await addCard(shell.session, first, 420); const b = await newReader([a.url]);
  await live(a.session, a.url, 'first reader'); await live(b.session, b.url, 'second reader');
  passed('two cards showing one PDF get separate working URLs');

  // Even a leaked live URL is out of reach of the networked and code-card documents.
  for (const host of ['hydra-app', 'hydra-whiteboard-preview']) {
    await evaluate(shell.session, `(()=>{const f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');f.src='chrome-untrusted://${host}/?probe';document.body.append(f)})()`);
    const target = await until(host + ' frame', async () => (await targets()).find(t => t.url === `chrome-untrusted://${host}/?probe`));
    assert.equal(await read(await attach(target.targetId), b.url), 'denied', host);
  }
  passed('hydra-app and code-card frames cannot fetch a live URL');

  await evaluate(shell.session, `hydra.whiteboards.client.dispatch('change',{type:'removeCard',id:${JSON.stringify(first.boardId)},cardId:${JSON.stringify(cardA)}})`);
  await revoked(b.session, a.url, 'closed card URL revoked'); await live(b.session, b.url, 'remaining reader');
  passed('closing a card revokes only its URL');

  await addCard(shell.session, first, 820); const c = await newReader([a.url, b.url]);
  await evaluate(b.session, 'setTimeout(() => location.reload()); true');
  await revoked(c.session, b.url, 'reloaded frame URL revoked'); await live(c.session, c.url, 'reader beside a reloaded one');
  passed('a reader frame that reloads loses its URL');

  assert.equal((await evaluate(other.session, 'hydra.whiteboards.snapshot()')).length, 0, 'the second profile has its own boards');
  await addCard(other.session, await board(other.session), 20); const d = await newReader([a.url, b.url, c.url]);
  await live(d.session, d.url, 'second profile reader');
  assert.equal(await read(d.session, c.url), 'denied'); assert.equal(await read(c.session, d.url), 'denied');
  await live(c.session, c.url, 'first profile reader');
  passed('a live URL from one profile does not work in another');

  await evaluate(shell.session, 'window.beforeReload = true');
  await cdp.send('Page.reload', {}, shell.session);
  await until('reloaded shell', () => evaluate(shell.session, 'window.beforeReload === undefined'), 30000);
  await ready(shell.session);
  const e = await newReader([a.url, b.url, c.url, d.url]);
  await revoked(e.session, c.url, 'URL from before the shell reload revoked');
  await live(e.session, e.url, 'reader after the shell reload'); await live(d.session, d.url, 'other profile after the shell reload');
  passed('reloading the shell revokes its URLs, and not those of another profile');
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell.session);
  await writeFile(path.join(artifacts, 'after-reload.png'), Buffer.from(data, 'base64'));
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed: true, checks}, null, 2));
  console.log('PASS: whiteboard file URLs', artifacts);
} catch (error) {console.error('Artifacts:', artifacts); throw error;}
finally {await stop(); log.end(); events.end();}
