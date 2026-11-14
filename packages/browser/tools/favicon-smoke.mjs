// Exercise this worktree's UI against real Chromium favicon data.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {root, repoRoot} from './paths.mjs';
import {browserBinary, spawnBrowser, testBinary} from './test-browser.mjs';
import {CDP, until} from './cdp.mjs';
import './ui.mjs';

const option = name => process.argv[process.argv.indexOf(name) + 1];
const binary = process.argv.includes('--binary') ? testBinary(option('--binary')) : browserBinary;
const extension = process.argv.includes('--one-password') ? option('--one-password') : path.join(root, 'tests/extension');
const logs = path.join(repoRoot, '.logs', 'favicons-' + Date.now());
const profile = path.join(logs, 'profile');
await mkdir(profile, {recursive: true});
console.log('Artifacts:', logs);
const output = createWriteStream(path.join(logs, 'browser.log'));
const events = createWriteStream(path.join(logs, 'cdp.jsonl'));
let releaseFavicon, reusedHasIcon = true;
const server = http.createServer((req, res) => {
  if (req.url === '/delayed.svg') {
    releaseFavicon = () => { if (res.writableEnded) return; res.setHeader('Content-Type', 'image/svg+xml'); res.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#dd3828"/></svg>'); };
  } else if (req.url === '/blue.svg' || req.url === '/red.svg') {
    res.setHeader('Content-Type', 'image/svg+xml');
    res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="${req.url === '/blue.svg' ? '#176bdd' : '#dd3828'}"/><path d="M8 8h5v6h6V8h5v16h-5v-6h-6v6H8z" fill="white"/></svg>`);
  } else if (req.url === '/favicon.ico') { res.writeHead(404); res.end(); }
  else if (req.url === '/reused') {
    // An address whose earlier occupant had an icon, now serving a page without one.
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>Reused address</title>${reusedHasIcon ? '<link rel="icon" href="/blue.svg">' : ''}<body>Reused address</body>`);
  } else {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>${req.url === '/none' ? 'No page favicon' : 'Favicon test'}</title>
      ${req.url === '/none' ? '' : `<link rel="icon" href="${req.url === '/delayed' ? '/delayed.svg' : '/blue.svg'}">`}
      <body style="font:24px system-ui;padding:50px;background:#eff4fa"><h1>${req.url === '/delayed' ? 'Next page, same website' : 'Browser tab favicons'}</h1><p>Live page icon, extension icon, and fallback.</p></body>`);
  }
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = `http://127.0.0.1:${server.address().port}`;
const child = spawnBrowser([`--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`,
  `--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
  '--use-mock-keychain', '--no-first-run', '--no-default-browser-check', '--window-size=1200,850', 'about:blank'],
{stdio: ['ignore', 'pipe', 'pipe']}, binary);
child.stdout.pipe(output); child.stderr.pipe(output);
let launchError, cdp, shell;
child.on('error', error => { launchError = error; });
const results = [];
async function check(name, action) {
  try { await action(); results.push({name, passed: true}); console.log('PASS', name); }
  catch (error) { results.push({name, passed: false, error: String(error.stack)}); throw error; }
  finally { await writeFile(path.join(logs, 'results.json'), JSON.stringify(results, null, 2)); }
}
const evaluate = expression => cdp.evaluate(shell, expression);
const selector = id => `.tab-row[data-tab-id="${id}"]`;
const row = id => `document.querySelector('webui-browser-app').shadowRoot.querySelector(${JSON.stringify(selector(id))})`;
async function imageSource(id) {
  return until('loaded tab favicon', () => evaluate(`(() => {const img = ${row(id)}?.querySelector('img.tab-favicon'); return img?.complete && img.naturalWidth > 0 && img.src;})()`));
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {}, shell);
  await writeFile(path.join(logs, name + '.png'), Buffer.from(data, 'base64'));
}
try {
  const info = await until('browser debugger', () => {
    if (launchError) throw launchError;
    if (child.exitCode !== null) throw new Error(`Browser exited ${child.exitCode}`);
    return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');
  }, 30000);
  const [port, endpoint] = info.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('worktree shell', () => evaluate("!!window.hydra?.workspaces && document.documentElement.dataset.hydraReady === 'true'"));
  let pageId, pageSession, blue;
  await check('page favicon is rendered from native tab data', async () => {
    pageId = (await evaluate(`hydra.workspaces.createTab(${JSON.stringify(origin + '/page')})`)).id;
    await until('blue page icon', () => evaluate(`(() => {const img = ${row(pageId)}?.querySelector('img'); if (!img?.complete || !img.naturalWidth) return false; const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16; const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0, 16, 16); const [r,g,b] = ctx.getImageData(3,8,1,1).data; return b > 150 && r < 80;})()`));
    blue = await imageSource(pageId);
    const native = await evaluate(`hydra.workspaces.state().native.find(t => t.id === '${pageId}').faviconUrl`);
    assert.equal(blue, native);
    const page = await until('page target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url === origin + '/page'));
    pageSession = await cdp.attach(page.targetId);
  });
  await check('broken image falls back and a changed favicon recovers', async () => {
    await evaluate(`${row(pageId)}.querySelector('img').src = 'data:image/png;base64,broken'`);
    await until('globe fallback', () => evaluate(`!!${row(pageId)}.querySelector('svg.tab-mark')`));
    await cdp.evaluate(pageSession, "document.querySelector('link[rel=icon]').href = '/red.svg'");
    await until('changed favicon', async () => (await imageSource(pageId)) !== blue);
    const nativeId = await evaluate(`hydra.workspaces.state().native.find(t => t.id === '${pageId}').nativeId`);
    await evaluate(`hydra.tabs.navigate('${nativeId}', ${JSON.stringify(origin + '/page?again')})`);
    await until('navigation restores page favicon', async () => (await imageSource(pageId)) === blue);
  });
  await check('same-site navigation retains the icon until a real replacement arrives', async () => {
    assert.equal(await evaluate(`typeof hydra.workspaces.state().native.find(t => t.id === '${pageId}').faviconValid`), 'boolean', 'this check requires the rebuilt native favicon bridge');
    await evaluate(`(() => {window.faviconTransitions = []; const capture = () => window.faviconTransitions.push(${row(pageId)}.querySelector('img')?.src || 'fallback'); window.faviconObserver = new MutationObserver(capture); window.faviconObserver.observe(${row(pageId)}, {subtree: true, childList: true, attributes: true, attributeFilter: ['src']}); capture();})()`);
    const nativeId = await evaluate(`hydra.workspaces.state().native.find(t => t.id === '${pageId}').nativeId`);
    await evaluate(`hydra.tabs.navigate('${nativeId}', ${JSON.stringify(origin + '/delayed')})`);
    await until('delayed favicon request', () => !!releaseFavicon);
    await until('new page committed without a favicon', () => evaluate(`hydra.workspaces.state().native.some(t => t.id === '${pageId}' && t.url === ${JSON.stringify(origin + '/delayed')} && t.faviconValid === false)`));
    assert.equal(await imageSource(pageId), blue);
    await evaluate(`hydra.workspaces.selectTab('${pageId}')`);
    await screenshot('same-site-waiting');
    assert.ok((await evaluate('window.faviconTransitions')).every(src => src === blue), 'no globe flash during same-site navigation');
    await evaluate('window.faviconObserver.disconnect()');
    releaseFavicon();
    await until('replacement favicon arrives', async () => (await imageSource(pageId)) !== blue);
    const replacement = await imageSource(pageId);
    await screenshot('same-site-replaced');
    await evaluate(`hydra.tabs.navigate('${nativeId}', ${JSON.stringify(origin + '/none')})`);
    await until('same-site page without an icon commits', () => evaluate(`hydra.workspaces.state().native.some(t => t.id === '${pageId}' && t.url === ${JSON.stringify(origin + '/none')} && t.faviconValid === false)`));
    assert.equal(await imageSource(pageId), replacement, 'keep the previous site icon when the new page provides none');
    await evaluate(`hydra.tabs.navigate('${nativeId}', ${JSON.stringify(origin.replace('127.0.0.1', 'localhost') + '/none')})`);
    await until('cross-site navigation clears retained icon', () => evaluate(`!!${row(pageId)}.querySelector('svg.tab-mark')`));
    await screenshot('different-site-fallback');
    await evaluate(`hydra.tabs.navigate('${nativeId}', ${JSON.stringify(origin + '/page')})`);
    await until('original site icon reloads', async () => (await imageSource(pageId)) === blue);
  });
  await check('missing page favicon and unloaded tab have fallback icons', async () => {
    const none = (await evaluate(`hydra.workspaces.createTab(${JSON.stringify(origin + '/none')})`)).id;
    await until('missing favicon fallback', () => evaluate(`!!${row(none)}?.querySelector('svg.tab-mark')`));
    const unloaded = await evaluate(`(async () => {const id = crypto.randomUUID(); await hydra.database.client.dispatch('putTabs', [{id, workspaceId: hydra.workspaces.state().workspaceId, url: 'about:blank', title: 'Unloaded tab', position: '999999'}]); return id;})()`);
    await until('unloaded fallback', () => evaluate(`!!${row(unloaded)}?.querySelector('svg.tab-mark')`));
  });
  await check('the shell never shows a stored icon for a live page', async () => {
    const first = (await evaluate(`hydra.workspaces.createTab(${JSON.stringify(origin + '/reused')})`)).id;
    await until('icon stored for the address', async () => (await imageSource(first)) === blue);
    await evaluate(`hydra.workspaces.closeTab('${first}')`);
    reusedHasIcon = false;
    await evaluate(`(() => {window.reusedIcons = []; const list = document.querySelector('webui-browser-app').shadowRoot.querySelector('.tab-list'); const capture = () => { for (const img of list.querySelectorAll('img.tab-favicon')) if (img.src.startsWith('chrome://favicon2')) window.reusedIcons.push(img.src); }; window.reusedObserver = new MutationObserver(capture); window.reusedObserver.observe(list, {subtree: true, childList: true, attributes: true, attributeFilter: ['src']});})()`);
    const second = (await evaluate(`hydra.workspaces.createTab(${JSON.stringify(origin + '/reused')})`)).id;
    await until('reused page commits without an icon', () => evaluate(`hydra.workspaces.state().native.some(t => t.id === '${second}' && t.faviconValid === false)`));
    // Chromium may still map the address to its history icon natively; the
    // shell itself must never substitute the profile's stored icon.
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.deepEqual(await evaluate('window.reusedIcons'), [], 'no stored favicon while the page is open or opening');
    await evaluate('window.reusedObserver.disconnect()');
    await evaluate(`hydra.workspaces.selectTab('${second}')`);
    await screenshot('reused-address-live');
  });
  await check('extension manifest favicon renders in tab list', async () => {
    const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
    const worker = await until('extension worker', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'service_worker' && t.url.startsWith('chrome-extension://') && t.url.endsWith('/' + manifest.background.service_worker)));
    const extensionOrigin = worker.url.split('/').slice(0, 3).join('/');
    const tab = await evaluate(`hydra.workspaces.createTab(${JSON.stringify(extensionOrigin + '/' + manifest.action.default_popup)})`);
    const size = Object.keys(manifest.icons).map(Number).sort((a, b) => a - b).find(size => size >= 16);
    const expected = 'data:image/png;base64,' + (await readFile(path.join(extension, manifest.icons[size]))).toString('base64');
    await until('extension icon matches its manifest image', () => evaluate(`(async () => {
      const actual = ${row(tab.id)}?.querySelector('img');
      if (!actual?.complete || !actual.naturalWidth) return false;
      const expected = new Image(); expected.src = ${JSON.stringify(expected)}; await expected.decode();
      const pixels = image => {const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16;
        const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0, 16, 16); return ctx.getImageData(0, 0, 16, 16).data;};
      const a = pixels(actual), b = pixels(expected);
      return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length < 20;
    })()`));
    const icon = await imageSource(tab.id);
    assert.notEqual(icon, blue);
    const native = await evaluate(`hydra.workspaces.state().native.find(t => t.id === '${tab.id}').faviconUrl`);
    assert.equal(icon, native);
    await evaluate(`hydra.workspaces.selectTab('${pageId}')`);
  });
  await check('light and dark sidebar screenshots', async () => {
    for (const theme of ['light', 'dark']) {
      // Theme controls live in the Settings dialog; close it before capturing.
      await evaluate(`(() => {const root = document.querySelector('webui-browser-app').shadowRoot; root.querySelector('.settings-trigger').click();})()`);
      await until('settings dialog', () => evaluate(`!!document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-settings [aria-label="${theme === 'light' ? 'Light' : 'Dark'} theme"]')`));
      await evaluate(`(() => {const root = document.querySelector('webui-browser-app').shadowRoot; root.querySelector('#hydra-settings [aria-label="${theme === 'light' ? 'Light' : 'Dark'} theme"]').click(); root.querySelector('#hydra-settings [aria-label="Close dialog"]').click();})()`);
      await new Promise(resolve => setTimeout(resolve, 300));
      await screenshot('favicons-' + theme);
    }
  });
} catch (error) {
  if (shell) {
    await writeFile(path.join(logs, 'failure-state.json'), JSON.stringify(await evaluate(`({tabs: hydra.tabs.list(), state: hydra.workspaces.state(), html: document.querySelector('webui-browser-app').shadowRoot.querySelector('.tab-list').innerHTML})`), null, 2)).catch(() => {});
    await screenshot('failure').catch(() => {});
  }
  throw error;
} finally {
  releaseFavicon?.();
  await cdp?.send('Browser.close').catch(() => {});
  if (child.exitCode === null) child.kill('SIGTERM');
  cdp?.socket.close(); server.close(); events.end(); output.end();
}
