import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createServer as createSecureServer} from 'node:https';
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
const artifacts = await mkdtemp(path.join(logRoot, 'address-bar-'));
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
  res.end(`<title>${req.url.startsWith('/board') ? 'Board research' : 'Reference library'}</title><style>body{font:18px system-ui;margin:32px;background:#f6f4ef;color:#253545}h1{font-weight:500}section{height:1400px}input{padding:8px}</style><h1>${req.url === '/second' ? 'Second page' : 'Research notes'}</h1><p>A real browser, right on your whiteboard.</p><input aria-label="Page input" placeholder="Keep a note here"><p><a href="/second">Next page</a></p><section>Scroll to explore</section><p>Bottom of page</p>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
// Serve Google navigation locally so tests never depend on external search,
// rate limits or CAPTCHA. These flags apply only to this disposable profile.
const keyFile = path.join(artifacts, 'fixture-key.pem'), certFile = path.join(artifacts, 'fixture-cert.pem');
execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile, '-days', '1', '-subj', '/CN=www.google.com'], {stdio:'ignore'});
const searchServer = createSecureServer({key:await readFile(keyFile),cert:await readFile(certFile)}, (_req,res) => {
  res.setHeader('Content-Type','text/html');
  res.end('<title>Coffee search results</title><style>body{font:22px system-ui;padding:40px;background:#f6f4ef}</style><h1>Coffee search results</h1><p>Local search fixture</p>');
});
await new Promise(resolve => searchServer.listen(0, '127.0.0.1', resolve));
const results = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--ignore-certificate-errors', '--no-proxy-server', '--disable-quic', `--host-resolver-rules=MAP www.google.com 127.0.0.1:${searchServer.address().port}`,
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
async function drag(selector, dx, dy, cancel = false, capture) {
  const p = await point(selector);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...p}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: p.x + dx, y: p.y + dy}, shell);
  if (capture) await screenshot(capture);
  if (cancel) await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: p.x + dx, y: p.y + dy}, shell);
}
async function saved() {await until('saved', () => cdp.evaluate(shell, `${element('.wb')}?.dataset.saveState === 'Saved locally'`));}
const evaluate = code => cdp.evaluate(shell, code);
async function key(key, code) {for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code: key, windowsVirtualKeyCode: code, text: key === 'Enter' && type === 'keyDown' ? '\r' : ''}, shell);}
const visibleMenu = '.address-suggestions:popover-open';
const options = visibleMenu + ' [role="option"]';
async function replace(label, text) {
  await click(label); await evaluate(`${element(label)}.select()`); await key('Backspace', 8);
  if (text) await cdp.send('Input.insertText', {text}, shell);
}
try {
  await start();
  async function exercise(label, page, url, title, prefix) {
    const idle = (address, heading) => (prefix === 'board' ? heading + ' ' : '') + address.replace(/^https?:\/\//, '');
    await check(prefix + ': formatted address becomes full editable URL', async () => {
      await until('idle address', () => evaluate(`${element(label)}.value === ${JSON.stringify(idle(url, title))}`));
      assert.equal(await evaluate(`${element(label)}.parentElement.querySelector('.address-domain').textContent`), '127.0.0.1');
      await screenshot(prefix + '-title');
      await evaluate(`${element(label)}.parentElement.style.cssText = 'flex: none; width: 220px'`);
      if (prefix === 'board') {
        assert.equal(await evaluate(`(() => {const url = ${element(label)}.parentElement.querySelector('.address-url'); return url.scrollWidth > url.clientWidth && getComputedStyle(url).textOverflow === 'ellipsis';})()`), true);
      }
      await screenshot(prefix + '-narrow');
      await evaluate(`${element(label)}.parentElement.removeAttribute('style')`);
      await click(label);
      assert.equal(await evaluate(`${element(label)}.value`), url);
      assert.equal(await evaluate(`${element(label)}.getAttribute('aria-expanded')`), 'true');
      await screenshot(prefix + '-editing');
      await key('Escape', 27);
      assert.equal(await evaluate(`${element(label)}.value`), idle(url, title));
      assert.equal(await evaluate(`!!${element(visibleMenu)}`), false);
    });
    if (prefix === 'board') await check('board: address click edits, drag moves, Escape cancels', async () => {
      const bounds = () => evaluate(`(() => {const card = ${element(label)}.closest('.wb-card'); return {x:parseFloat(card.style.left), y:parseFloat(card.style.top)};})()`);
      const before = await bounds();
      await click('.wb-browser-shield');
      await drag(label, 60, 30, false, 'board-address-dragging'); await saved();
      assert.deepEqual(await bounds(), {x:before.x+60, y:before.y+30});
      assert.equal(await evaluate(`${element(label)}.getAttribute('aria-expanded')`), 'false');
      assert.equal(await evaluate(`!!${element(visibleMenu)}`), false);
      await screenshot('board-address-dragged');
      await drag(label, 40, 20, true); await saved();
      assert.deepEqual(await bounds(), {x:before.x+60, y:before.y+30});
      assert.equal(await evaluate(`${element(label)}.getAttribute('aria-expanded')`), 'false');
      // Small pointer movement still counts as a click, with focus only on release.
      await drag(label, 2, 1);
      assert.equal(await evaluate(`${element(label)}.getAttribute('aria-expanded')`), 'true');
      assert.equal(await evaluate(`${element(label)}.value`), url);
      await drag(label, 30, 0);
      assert.deepEqual(await bounds(), {x:before.x+60, y:before.y+30}, 'editing selects text instead of moving the card');
      await key('Escape', 27);
    });
    await check(prefix + ': explicit URL is first, with Google and history options', async () => {
      await replace(label, origin + '/next');
      await until('URL option', () => evaluate(`${element(options)}?.textContent.includes('Go to ${origin}/next')`));
      assert.equal(await evaluate(`${element(visibleMenu)}.querySelectorAll('[role="option"]')[1].textContent.includes('Search Google')`), true);
      await screenshot(prefix + '-url-suggestions');
      await click(options);
      await until('navigated local URL', () => cdp.evaluate(page, `location.href === ${JSON.stringify(origin+'/next')}`));
      await until('popover closed', () => evaluate(`!${element(visibleMenu)}`));
    });
    await check(prefix + ': text searches Google and appears in recent history', async () => {
      await replace(label, 'coffee beans');
      assert.equal(await evaluate(`${element(options)}.textContent.includes('Search Google')`), true);
      await screenshot(prefix + '-search-suggestions');
      await key('Enter', 13);
      await until('Google search URL', () => cdp.evaluate(page, `location.href === 'https://www.google.com/search?q=coffee%20beans'`));
      await until('search page title', () => evaluate(`${element(label)}.value === ${JSON.stringify(idle('https://www.google.com/search?q=coffee%20beans', 'Coffee search results'))}`));
      await replace(label, '');
      await until('recent search', () => evaluate(`[...${element(visibleMenu)}.querySelectorAll('[role="option"]')].some(row => row.textContent.includes('Recent search') && row.textContent.includes('coffee beans'))`));
      await screenshot(prefix + '-recent-history');
      await replace(label, 'Reference');
      await until('matching local history', () => evaluate(`[...${element(visibleMenu)}.querySelectorAll('[role="option"]')].some(row => row.textContent.includes('Reference library'))`));
      await key('ArrowDown', 40);
      assert.equal(await evaluate(`${element(visibleMenu)}.querySelectorAll('[role="option"]')[1].getAttribute('aria-selected')`), 'true');
      await key('Enter', 13);
      await until('history navigation', () => evaluate(`${element(label)}.value === ${JSON.stringify(idle(origin+'/next', 'Reference library'))}`));
      await screenshot(prefix + '-history-selected');
    });
  }
  await evaluate(`hydra.workspaces.createTab(${JSON.stringify(origin+'/first')})`);
  let target = await until('regular page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin+'/first'));
  let page = await cdp.attach(target.targetId);
  await exercise('[aria-label="Address"]', page, origin+'/first', 'Reference library', 'regular');
  await click('.new-tab'); await click('#launcher-results [role=option]');
  await until('whiteboard', () => evaluate(`!!${element('.wb')}`));
  const p = await point('.wb-viewport');
  for (const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'right',clickCount:1,...p},shell);
  await evaluate(`[...${element('.wb-context-menu')}.querySelectorAll('button')].find(button => button.textContent === 'New Web Pane').click()`);
  await key('Enter',13);
  await until('browser', () => evaluate(`!!${element('.wb-browser-surface cr-tab-webview')}`));
  await drag('.wb-browser-drag', -460, -340); await saved();
  await replace('[aria-label="Browser address"]', origin+'/board'); await key('Enter',13);
  target = await until('board page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin+'/board'));
  page = await cdp.attach(target.targetId);
  await exercise('[aria-label="Browser address"]', page, origin+'/board', 'Board research', 'board');
  await check('zoomed board dropdown stays above page and within viewport', async () => {
    await click('[aria-label="Zoom out"]');
    await replace('[aria-label="Browser address"]', 'Reference');
    await until('history rows', () => evaluate(`${element(visibleMenu)}.querySelectorAll('[role="option"]').length > 1`));
    assert.equal(await evaluate(`(() => {const r=${element(visibleMenu)}.getBoundingClientRect();return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;})()`), true);
    await screenshot('board-zoomed-dropdown');
    await key('Escape',27);
  });
  console.log('ARTIFACTS', artifacts);
} catch (error) {await screenshot('failure').catch(() => {}); throw error;}
finally {await stop(); await new Promise(resolve => server.close(resolve)); await new Promise(resolve => searchServer.close(resolve)); browserLog.end(); events.end();}
