// Exercise native permission bubbles in Hydra's toolbar-less window.
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs, headless} from './test-browser.mjs';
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
const child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${artifacts}/profile`, '--remote-debugging-port=0',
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
  async function promptCount() {
    const {histograms} = await cdp.send('Browser.getHistograms', {query: 'Permissions.Prompt.Shown'});
    return histograms.find(h => h.name === 'Permissions.Prompt.Shown')?.count || 0;
  }
  for (const [name, request] of [
    ['notifications', "Notification.requestPermission().then(value=>window.result=value)"],
    ['camera', "navigator.mediaDevices.getUserMedia({video:true}).then(stream=>{stream.getTracks().forEach(track=>track.stop());window.result='granted'},()=>window.result='denied')"],
  ]) {
    const before = await promptCount();
    const url = origin + '/' + name;
    const tab = await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(url)})`);
    const target = await until('test page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === url));
    const page = await cdp.attach(target.targetId);
    await cdp.evaluate(page, `window.result='pending'; ${request}; true`);
    // No user gesture: exercise the bubble fallback, not the toolbar chip.
    // This histogram is recorded after the native prompt is created.
    await until(name + ' native prompt shown', async () => {
      const result = await cdp.evaluate(page, 'window.result');
      if (result !== 'pending') throw new Error('Request resolved without a prompt: ' + result);
      return (await promptCount()) > before;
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
