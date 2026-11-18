// Exercise native permission bubbles in Hydra's toolbar-less window.
import assert from 'node:assert/strict';
import http from 'node:http';
import {createWriteStream} from 'node:fs';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, headless, spawnBrowser} from './test-browser.mjs';
if (headless) throw new Error('Use --headed for this test: headless Chromium denies permission requests without displaying native bubbles.');
await import('./ui.mjs');
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/permissions-'));
const events = createWriteStream(path.join(artifacts, 'events.jsonl'));
const output = createWriteStream(path.join(artifacts, 'browser.log'));
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><title>Permission regression</title><h1>Hydra permission prompt test</h1>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const child = spawnBrowser([...displayArgs, `--user-data-dir=${artifacts}/profile`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${repoRoot}/.local/ui-dev`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--use-fake-device-for-media-stream', '--enable-logging=stderr'], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(output, {end: false}); child.stderr.pipe(output, {end: false});
const exited = new Promise(resolve => child.once('close', resolve));
let cdp;
const results = [];
try {
  const active = await until('debugging port', () => readFile(`${artifacts}/profile/DevToolsActivePort`, 'utf8'), 300000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const shellTarget = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  const shell = await cdp.attach(shellTarget.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true'"));
  // Recorded when a native prompt bubble view is built. Chromium also counts
  // Permissions.Prompt.Shown for a location-bar chip, which Hydra cannot draw.
  async function bubbleCount() {
    const {histograms} = await cdp.send('Browser.getHistograms', {query: 'Permissions.Prompt.'});
    return histograms.filter(h => h.name.endsWith('.ShownInActiveBrowser')).reduce((sum, h) => sum + h.count, 0);
  }
  const requests = {
    notifications: "Notification.requestPermission().then(value=>window.result=value)",
    camera: "navigator.mediaDevices.getUserMedia({video:true}).then(stream=>{stream.getTracks().forEach(track=>track.stop());window.result='granted'},()=>window.result='denied')",
  };
  // Without a gesture Chromium uses a bubble; with one (e.g. a button click,
  // as most sites do) it prefers the location-bar chip, which patch 0039
  // redirects to a bubble in Hydra windows.
  for (const [kind, gesture] of [['notifications', false], ['notifications', true], ['camera', false], ['camera', true]]) {
    const name = `${kind}-${gesture ? 'gesture' : 'no-gesture'}`;
    const before = await bubbleCount();
    const url = origin + '/' + name;
    const tab = await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(url)})`);
    const target = await until('test page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === url));
    const page = await cdp.attach(target.targetId);
    await cdp.evaluate(page, `window.result='pending'; ${requests[kind]}; true`, gesture);
    await until(name + ' native prompt bubble shown', async () => {
      const result = await cdp.evaluate(page, 'window.result');
      if (result !== 'pending') throw new Error('Request resolved without a prompt: ' + result);
      return (await bubbleCount()) > before;
    });
    assert.equal(await cdp.evaluate(page, 'window.result'), 'pending');
    assert.equal(await cdp.evaluate(shell, '21*2'), 42);
    const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
    await writeFile(path.join(artifacts, name + '.png'), Buffer.from(data, 'base64'));
    await cdp.evaluate(shell, `hydra.tabs.close(${JSON.stringify(tab.id)})`);
    await until('prompt page closed', async () => !(await cdp.send('Target.getTargets')).targetInfos.some(t => t.targetId === target.targetId));
    assert.equal(await cdp.evaluate(shell, '21*2'), 42);
    results.push({name, passed: true});
    console.log('PASS:', name, 'prompt shown and dismissed without crashing');
  }
} finally {
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  await cdp?.send('Browser.close').catch(() => {});
  if (!cdp) child.kill('SIGTERM');
  await exited; clearTimeout(kill); cdp?.socket.close(); server.close(); events.end(); output.end();
  console.log('Artifacts:', artifacts);
}
