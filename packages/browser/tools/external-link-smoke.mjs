// Exercise the real native frameless chooser in an isolated headless Hydra.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/external-links-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
// Service worker clients.openWindow() outcomes, reported by the worker below.
const openWindowResults = [];
const server = http.createServer((req, res) => {
  const {pathname, searchParams} = new URL(req.url, 'http://localhost');
  if (pathname === '/sw.js') {
    res.setHeader('Content-Type', 'text/javascript');
    // Never close the notification, so it can be clicked again.
    res.end(`self.addEventListener('notificationclick', event => event.waitUntil(
      clients.openWindow('/notification-target').then(
        client => 'opened ' + (client ? new URL(client.url).pathname : 'null'),
        error => 'failed ' + error.name).then(result =>
        fetch('/open-window-result?value=' + encodeURIComponent(result)))));`);
  } else if (pathname === '/open-window-result') {
    openWindowResults.push(searchParams.get('value'));
    res.end();
  } else if (pathname === '/notification-target') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Notification target</title><h1>Opened from a notification</h1>');
  } else {
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>External link</title><h1>Opened in your workspace</h1>');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/external`;
const osLinks = process.argv.includes('--os-links');
const coldStart = process.argv.includes('--cold-start');
if (coldStart && !osLinks) throw new Error('--cold-start requires --os-links');
const sender = path.join(artifacts, 'send-external-link');
if (osLinks) execFileSync('/usr/bin/clang', ['-fobjc-arc', '-framework', 'Foundation',
  path.join(repoRoot, 'packages/browser/tools/send-external-link.m'), '-o', sender]);
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`,
  '--remote-debugging-port=0', '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run',
  '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr',
  '--window-size=1100,800', ...(coldStart ? ['--no-startup-window'] : ['about:blank'])], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
let launchError;
child.on('error', error => { launchError = error; });
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, shell;
const results = [];
const chooserUrl = 'chrome://webui-browser/external-link-chooser';
const targets = async () => (await cdp.send('Target.getTargets')).targetInfos;
const shells = async () => (await targets()).filter(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser') && t.url !== chooserUrl);
const send = (session, method, ...args) => cdp.evaluate(session,
  `import('chrome://resources/js/cr.js').then(m => m.sendWithPromise(${JSON.stringify(method)}, ...${JSON.stringify(args)}))`);
const inject = async value => {
  if (osLinks) execFileSync(sender, [String(child.pid), value]);
  else await send(shell, 'hydraTestExternalLink', value);
};
async function chooser() {
  const target = await until('chooser target', async () => (await targets()).find(t => t.type !== 'tab' && t.url === chooserUrl));
  const session = await cdp.attach(target.targetId);
  await until('chooser ready', () => cdp.evaluate(session, `document.querySelector('[data-workspace-id]:not(:disabled)') !== null`));
  return session;
}
async function capture(session, name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, session);
  const file = path.join(artifacts, `${name}.png`);
  await writeFile(file, Buffer.from(data, 'base64')); console.log('Screenshot:', file);
}
// Closing a WebContents can detach CDP before its input acknowledgement arrives.
async function input(session, method, params) {
  let finished = false;
  const command = cdp.send(method, params, session).finally(() => { finished = true; });
  try {
    await Promise.race([command, until('input acknowledged or chooser closed', async () =>
      finished || !(await targets()).some(t => t.url === chooserUrl))]);
  } finally { finished = true; }
}
async function key(session, key, code, windowsVirtualKeyCode) {
  for (const type of ['keyDown', 'keyUp']) {
    if (!(await targets()).some(t => t.url === chooserUrl)) return;
    await input(session, 'Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode,
      ...(type === 'keyDown' && key === 'Enter' ? {text: '\r'} : {})});
  }
}
async function click(session, selector) {
  const point = await cdp.evaluate(session, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await input(session, 'Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...point});
}
async function check(name, action) {
  try { await action(); results.push({name, passed: true}); console.log('PASS', name); }
  catch (error) {
    const popup = (await targets()).find(t => t.url === chooserUrl);
    if (popup) { const session = await cdp.attach(popup.targetId); console.log('Chooser failure state:', await cdp.evaluate(session, 'document.body.innerText')); await capture(session, 'failure'); }
    results.push({name, passed: false, error: String(error.stack)}); throw error;
  }
  finally { await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2)); }
}
async function closed() { await until('chooser closed', async () => !(await targets()).some(t => t.url === chooserUrl)); }
try {
  const portData = await until('debugging port', async () => {
    if (launchError) throw launchError;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Browser exited: ${child.exitCode ?? child.signalCode}`);
    return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');
  }, 90000);
  const [port, endpoint] = portData.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  if (coldStart) await check('external event with no browser shows chooser first, then creates one Hydra window', async () => {
    assert.equal((await shells()).length, 0);
    await inject(url + '/cold');
    const popup = await chooser();
    assert.equal((await shells()).length, 0, 'no browser before workspace selection');
    await key(popup, 'Home', 'Home', 36);
    await capture(popup, 'chooser-no-browser');
    await key(popup, 'Enter', 'Enter', 13);
    await closed();
    await until('new Hydra browser', async () => (await shells()).length === 1);
  });
  const initial = await until('shell', async () => (await shells())[0]);
  shell = await cdp.attach(initial.targetId);
  await until('workspace controller', () => cdp.evaluate(shell, '!!window.hydra?.workspaces'));
  await cdp.evaluate(shell, `localStorage.setItem('hydra.design.theme', 'light')`);
  const work = await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Work")');
  await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Personal projects")');
  const count = await cdp.evaluate(shell, 'hydra.tabs.list().length');
  await check('chooser opens before tab creation; Escape cancels without another browser', async () => {
    await inject(url);
    const popup = await chooser();
    assert.equal((await shells()).length, 1);
    assert.equal(await cdp.evaluate(shell, 'hydra.tabs.list().length'), count);
    await capture(popup, 'chooser-light');
    await key(popup, 'Escape', 'Escape', 27);
    await closed();
    assert.equal(await cdp.evaluate(shell, 'hydra.tabs.list().length'), count);
  });
  await check('keyboard selection opens in the chosen workspace and reuses the browser', async () => {
    await inject(url);
    const popup = await chooser();
    await key(popup, 'Home', 'Home', 36);
    await key(popup, 'ArrowDown', 'ArrowDown', 40);
    assert.equal(await cdp.evaluate(popup, 'document.activeElement.dataset.workspaceId'), work.id);
    await key(popup, 'Enter', 'Enter', 13);
    await closed();
    await until('chosen workspace active', () => cdp.evaluate(shell, `hydra.workspaces.state().workspaceId === ${JSON.stringify(work.id)} && hydra.tabs.list().length === ${count + 1}`));
    assert.equal((await shells()).length, 1);
    const rows = await cdp.evaluate(shell, `hydra.database.snapshot().tabs.filter(t => t.url === ${JSON.stringify(url)})`);
    assert.equal(rows.length, 1); assert.equal(rows[0].workspaceId, work.id);
    assert.equal(rows[0].temporary, 1);
    await until('external link in temporary section', () => cdp.evaluate(shell,
      `document.querySelector('webui-browser-app').shadowRoot.querySelector('[data-tab-id="${rows[0].id}"]')?.dataset.section === 'temporary'`));
    await until('external page committed', () => cdp.evaluate(shell, `hydra.workspaces.state().native.some(t => t.local && t.active && t.url === ${JSON.stringify(url)} && t.title === 'External link')`));
    await capture(shell, 'opened-in-work');
  });
  await check('queued duplicate links stay separate; chooser updates when a workspace is deleted', async () => {
    await inject(url); await inject(url);
    const popup = await chooser();
    await cdp.evaluate(popup, `localStorage.setItem('hydra.design.theme', 'dark')`);
    await cdp.send('Page.reload', {}, popup);
    await until('dark chooser', () => cdp.evaluate(popup, `document.documentElement.dataset.theme === 'dark' && !!document.querySelector('[data-workspace-id]:not(:disabled)')`));
    await capture(popup, 'chooser-dark-queued');
    const transient = await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Temporary")');
    await until('workspace added', () => cdp.evaluate(popup, `!!document.querySelector('[data-workspace-id="${transient.id}"]')`));
    await cdp.evaluate(shell, `hydra.workspaces.removeWorkspace(${JSON.stringify(transient.id)}, ${JSON.stringify(work.id)})`);
    await until('workspace removed', () => cdp.evaluate(popup, `!document.querySelector('[data-workspace-id="${transient.id}"]')`));
    const firstRequest = await send(popup, 'hydraExternalLinkGet');
    await click(popup, `[data-workspace-id="${work.id}"]`);
    await until('next queued request', () => cdp.evaluate(popup, `document.querySelector('[data-workspace-id]:not(:disabled)') && !document.querySelector('footer').textContent.includes('links waiting')`));
    assert.equal(await send(popup, 'hydraExternalLinkChoose', firstRequest.id), true, 'retry must not duplicate or consume the next link');
    await click(popup, `[data-workspace-id="${work.id}"]`);
    await closed();
    await until('three distinct tabs', () => cdp.evaluate(shell, `hydra.database.snapshot().tabs.filter(t => t.url === ${JSON.stringify(url)}).length === 3`));
    const rows = await cdp.evaluate(shell, `hydra.database.snapshot().tabs.filter(t => t.url === ${JSON.stringify(url)})`);
    assert.equal(new Set(rows.map(row => row.id)).size, 3);
    assert.ok(rows.every(row => row.workspaceId === work.id));
    assert.ok(rows.every(row => row.temporary === 1), 'queued external links stay temporary');
    assert.equal((await shells()).length, 1);
  });
  if (!osLinks) await check('notification click openWindow uses the chooser instead of a new window', async () => {
    const origin = new URL(url).origin;
    const target = `${origin}/notification-target`;
    await cdp.send('Browser.grantPermissions', {origin, permissions: ['notifications']});
    const page = await until('external page target', async () => (await targets()).find(t => t.type === 'page' && t.url === url));
    const session = await cdp.attach(page.targetId);
    const registrations = [];
    cdp.socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method === 'ServiceWorker.workerRegistrationUpdated') registrations.push(...message.params.registrations);
    });
    await cdp.send('ServiceWorker.enable', {}, session);
    await cdp.evaluate(session, `(async () => {
      const registration = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      await registration.showNotification('Hydra notification');
      return (await registration.getNotifications()).length;
    })()`);
    const {registrationId} = await until('service worker registration', () =>
      registrations.find(r => r.scopeURL.startsWith(origin) && !r.isDeleted));
    const tabs = () => cdp.evaluate(shell, `hydra.database.snapshot().tabs.filter(t => t.url === ${JSON.stringify(target)})`);

    assert.equal(await send(shell, 'hydraTestNotificationClick', origin, registrationId), 1);
    let popup = await chooser();
    assert.equal((await shells()).length, 1, 'no new window while choosing');
    assert.equal((await tabs()).length, 0);
    await capture(popup, 'chooser-notification');
    await key(popup, 'Escape', 'Escape', 27);
    await closed();
    await until('cancelled openWindow fails', () => openWindowResults.includes('failed TypeError'));
    assert.equal((await tabs()).length, 0);

    assert.equal(await send(shell, 'hydraTestNotificationClick', origin, registrationId), 1);
    popup = await chooser();
    await click(popup, `[data-workspace-id="${work.id}"]`);
    await closed();
    await until('openWindow resolves with the new tab', () => openWindowResults.includes('opened /notification-target'));
    const rows = await until('notification tab saved', async () => { const rows = await tabs(); return rows.length === 1 && rows; });
    assert.equal(rows[0].workspaceId, work.id);
    await until('notification page committed', () => cdp.evaluate(shell, `hydra.workspaces.state().native.some(t => t.local && t.active && t.url === ${JSON.stringify(target)} && t.title === 'Notification target')`));
    assert.equal((await shells()).length, 1, 'notification link reused the Hydra window');
    await capture(shell, 'opened-from-notification');
  });
  console.log('Artifacts:', artifacts);
} finally {
  const kill = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 5000);
  try { await cdp?.send('Browser.close').catch(() => {}); await exited; }
  finally { clearTimeout(kill); cdp?.socket.close(); log.end(); events.end(); server.close(); }
}
