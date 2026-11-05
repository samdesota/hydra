// Hold the shell stylesheet to exercise the interval after upstream UI renders.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {repoRoot} from './paths.mjs';
import {CDP, until} from './cdp.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
if (!process.argv.includes('--packaged')) await import('./ui.mjs');
const artifacts = path.join(repoRoot, '.logs', `startup-${Date.now()}`);
await mkdir(artifacts, {recursive: true});
const profile = path.join(artifacts, 'profile');
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
console.log('Artifacts:', artifacts);
const child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`,
  '--remote-debugging-port=0', '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--window-size=1200,850',
  ...(!process.argv.includes('--packaged') ? ['--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`] : []),
], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log); child.stderr.pipe(log);
let launchError;
child.on('error', error => { launchError = error; });
const exited = new Promise(resolve => child.once('close', resolve));
let cdp;
try {
  const info = await until('debugging port', () => {
    if (launchError) throw launchError;
    return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');
  });
  const [port, endpoint] = info.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t =>
    t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  const session = await cdp.attach(target.targetId);
  const evaluate = expression => cdp.evaluate(session, expression);
  const ready = () => until('ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true'"));
  const screenshot = async name => {
    const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, session);
    await writeFile(path.join(artifacts, `${name}.png`), Buffer.from(data, 'base64'));
  };
  await ready();
  if (process.argv.includes('--packaged')) {
    assert.equal(await evaluate("!!document.head.querySelector('script[src=\"hydra/shell.js\"][blocking=render]')"), true,
      'The rebuilt HTML must block its first paint until the saved theme is applied');
    console.log('PASS packaged HTML contains the render-blocking startup module');
  }
  await cdp.send('Page.enable', {}, session);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {source: `
    const append = ShadowRoot.prototype.append;
    ShadowRoot.prototype.append = function(...nodes) {
      const style = nodes.find(node => node instanceof HTMLLinkElement && node.getAttribute('href') === 'hydra/shell.css');
      if (style && this instanceof ShadowRoot) {
        window.resumeStartup = () => append.apply(this, nodes);
        window.failStartup = () => style.dispatchEvent(new Event('error'));
        return;
      }
      return append.apply(this, nodes);
    };
  `}, session);
  for (const [name, os, saved, expected] of [
    ['system-light', 'light', 'system', 'light'],
    ['system-dark', 'dark', 'system', 'dark'],
    ['saved-dark-on-light', 'light', 'dark', 'dark'],
    ['saved-light-on-dark', 'dark', 'light', 'light'],
  ]) {
    await evaluate(`localStorage.setItem('hydra.design.theme', '${saved}')`);
    await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: os}]}, session);
    await cdp.send('Page.reload', {}, session);
    await until('stylesheet held', () => evaluate('!!window.resumeStartup'));
    assert.equal(await evaluate(`(() => {
      const app = document.querySelector('webui-browser-app');
      return !!app.shadowRoot.querySelector('#searchBar') && getComputedStyle(app).opacity === '0' && app.inert && !document.documentElement.dataset.hydraReady;
    })()`), true);
    assert.equal(await evaluate('document.documentElement.dataset.theme'), expected);
    const background = await evaluate('getComputedStyle(document.documentElement).backgroundColor');
    await screenshot(`${name}-loading`);
    await evaluate('resumeStartup()');
    await ready();
    assert.equal(await evaluate(`(() => {
      const app = document.querySelector('webui-browser-app');
      return getComputedStyle(app).opacity === '1' && !app.inert && !!app.shadowRoot.querySelector('.sidebar');
    })()`), true);
    assert.equal(await evaluate('getComputedStyle(document.documentElement).backgroundColor'), background);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('webui-browser-app').shadowRoot.querySelector('#main')).backgroundColor"), background);
    await screenshot(`${name}-ready`);
    console.log('PASS startup retains Hydra background:', name);
  }
  await cdp.send('Page.reload', {}, session);
  await until('stylesheet held', () => evaluate('!!window.failStartup'));
  await evaluate('failStartup()');
  await until('visible startup error', () => evaluate("document.body.innerText.includes('Hydra could not start: Shell stylesheet failed to load')"));
  assert.equal(await evaluate("document.querySelector('webui-browser-app').style.opacity"), '0');
  await screenshot('startup-error');
  console.log('PASS startup failure keeps upstream hidden and error visible');
} finally {
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try { await cdp?.send('Browser.close').catch(() => {}); await exited; }
  finally { clearTimeout(timer); cdp?.socket.close(); log.end(); events.end(); }
}
