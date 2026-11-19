// Whiteboard browser cards never autoplay video, with or without sound (patch
// 0041). A click in the page starts it; reloading the card pauses it again. An
// ordinary tab keeps Chromium's default, so muted video still autoplays there.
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
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-autoplay-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));

// Thirty seconds of a quiet 440 Hz tone. A <video> plays it like any clip, so
// the muted-video autoplay rules apply to it.
function tone(seconds = 30, rate = 8000) {
  const samples = seconds * rate, data = Buffer.alloc(44 + samples * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + samples * 2, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 2000), 44 + i * 2);
  return data;
}
const audio = tone();
const page = (title, muted) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body style="margin:0;font:20px/1.4 system-ui;background:#16181d;color:#f4f1ea">
  <header style="padding:18px 24px;background:#b3261e"><strong>${title}</strong></header>
  <main style="padding:20px 24px">
    <video id="video" src="/tone.wav" autoplay loop playsinline ${muted ? 'muted' : ''} style="display:block;width:100%;height:120px;background:#000"></video>
    <p id="state" style="font-size:28px;margin:16px 0">Waiting</p>
    <button id="play" style="font:inherit;padding:10px 22px">▶ Play</button>
  </main>
  <script>
    const video = document.getElementById('video'), state = document.getElementById('state');
    const show = () => {state.textContent = video.paused ? 'Paused' : 'Playing'; state.style.color = video.paused ? '#f4f1ea' : '#7ee787';};
    for (const name of ['play', 'playing', 'pause', 'loadeddata']) video.addEventListener(name, show);
    // Sites also start playback from script; that must wait for the user too.
    video.addEventListener('loadeddata', () => video.play().catch(error => {window.blocked = error.name; show();}), {once: true});
    document.getElementById('play').onclick = () => video.play();
  </script>
</body></html>`;
const pages = {'/sound': page('Video with sound', false), '/muted': page('Muted video', true)};
const server = http.createServer((request, response) => {
  const route = new URL(request.url, 'http://local').pathname;
  if (route === '/tone.wav') {response.writeHead(200, {'content-type': 'audio/wav', 'content-length': audio.length}); response.end(audio); return;}
  const body = pages[route];
  response.writeHead(body ? 200 : 404, {'content-type': 'text/html; charset=utf-8'}); response.end(body || 'Not found');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const root = "document.querySelector('webui-browser-app').shadowRoot";
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
let child, exited, cdp, shell;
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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// The embedded page for `url`; a reload replaces its document, not its target.
async function pageFor(url) {
  const target = await until(`page ${url}`, async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === url), 30000);
  return cdp.attach(target.targetId);
}
// Waits until the media has loaded, so a paused video means "blocked", not "still loading".
async function media(session) {
  await until('media loaded', () => cdp.evaluate(session, "document.readyState === 'complete' && document.getElementById('video')?.readyState >= 2"), 20000);
  await sleep(1500);
  return cdp.evaluate(session, "({paused: document.getElementById('video').paused, time: document.getElementById('video').currentTime, blocked: window.blocked || ''})");
}
async function clickPlay(session) {
  const p = await cdp.evaluate(session, "(() => {const r = document.getElementById('play').getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};})()");
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, session);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...p}, session);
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

  const soundId = crypto.randomUUID(), mutedId = crypto.randomUUID();
  await cdp.evaluate(shell, `(async () => {
    const id = crypto.randomUUID();
    await hydra.whiteboards.client.dispatch('change', {type:'create', id});
    await hydra.whiteboards.client.dispatch('change', {type:'rename', id, title:'Videos'});
    await hydra.whiteboards.client.dispatch('change', {type:'putCard', id, card: {id:${JSON.stringify(soundId)}, kind:'browser', x:40, y:80, width:520, height:380, content:${JSON.stringify(origin + '/sound')}}});
    await hydra.whiteboards.client.dispatch('change', {type:'putCard', id, card: {id:${JSON.stringify(mutedId)}, kind:'browser', x:600, y:80, width:520, height:380, content:${JSON.stringify(origin + '/muted')}}});
    await hydra.workspaces.createTab('hydra-whiteboard://' + id);
  })()`);
  const sound = await pageFor(origin + '/sound'), muted = await pageFor(origin + '/muted');

  await check('whiteboard videos stay paused when the board opens, with or without sound', async () => {
    const [loud, quiet] = [await media(sound), await media(muted)];
    assert.equal(loud.paused, true, 'video with sound autoplayed');
    assert.equal(quiet.paused, true, 'muted video autoplayed');
    assert.equal(loud.blocked, 'NotAllowedError', 'script play() needs a user gesture');
    assert.equal(quiet.blocked, 'NotAllowedError', 'muted script play() needs a user gesture');
    assert.equal(await cdp.evaluate(shell, `hydra.whiteboards.snapshot().flatMap(board => board.cards).find(card => card.id === ${JSON.stringify(soundId)}).content`), origin + '/sound', 'the card keeps its URL');
    // The blank page the card opened with is replaced, so it leaves no Back entry.
    await until('history settled', () => cdp.evaluate(shell, `${element(`[data-card-id="${soundId}"] button[aria-label="Reload"]`)}?.disabled === false`));
    assert.equal(await cdp.evaluate(shell, `${element(`[data-card-id="${soundId}"] button[aria-label="Back"]`)}.disabled`), true, 'card can go back to its blank page');
    await sleep(500);
    await screenshot('01-board-opened-paused');
  });

  await check('clicking play in a card starts its video', async () => {
    await clickPlay(sound);
    await until('video playing', () => cdp.evaluate(sound, "!document.getElementById('video').paused && document.getElementById('video').currentTime > 0.2"), 10000);
    assert.equal(await cdp.evaluate(muted, "document.getElementById('video').paused"), true, 'other cards stay paused');
    await sleep(500);
    await screenshot('02-one-card-playing');
  });

  await check('reloading a card pauses its video again', async () => {
    await cdp.evaluate(sound, 'window.reloaded = true');
    const button = `[data-card-id="${soundId}"] button[aria-label="Reload"]`;
    await cdp.evaluate(shell, `${element(button)}.click()`);
    await until('card reloaded', () => cdp.evaluate(sound, '!window.reloaded').catch(() => false), 15000);
    const state = await media(sound);
    assert.equal(state.paused, true, 'video autoplayed after reload');
    await screenshot('03-card-reloaded-paused');
  });

  await check('an ordinary tab keeps Chromium autoplay: muted video plays', async () => {
    await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/muted?tab')})`);
    const tab = await pageFor(origin + '/muted?tab');
    await until('muted tab video playing', () => cdp.evaluate(tab, "!document.getElementById('video')?.paused"), 15000);
  });
} catch (error) {
  await screenshot('failure').catch(() => {}); throw error;
} finally {
  const kill = setTimeout(() => child?.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;} finally {clearTimeout(kill); cdp?.socket.close();}
  server.close(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);
}
