// Render the editable SVG at each macOS icon size, then package it with iconutil.
// Run on macOS; uses a snapshot of the shared build unless HYDRA_TEST_BINARY names an executable.
import {execFileSync} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, copyFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {root, repoRoot} from './paths.mjs';
import {spawnBrowser} from './test-browser.mjs';

if (process.platform !== 'darwin') throw new Error('Icon generation requires macOS iconutil.');
const source = path.join(root, 'design/icon/final/app.svg');
const destination = path.join(root, 'overlay/chrome/app/theme/hydra/mac/app.icns');
const logs = path.join(repoRoot, '.logs');
await mkdir(logs, {recursive: true});
const directory = await mkdtemp(path.join(logs, 'app-icon-'));
const iconset = path.join(directory, 'Hydra.iconset');
await mkdir(iconset);
const profile = path.join(directory, 'profile');
const log = createWriteStream(path.join(directory, 'browser.log'));
const events = createWriteStream(path.join(directory, 'cdp.jsonl'));
const child = spawnBrowser([
  '--headless', `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', 'about:blank',
], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log, {end: false});
child.stderr.pipe(log, {end: false});
let launchError, cdp;
child.on('error', error => { launchError = error; });
const exited = new Promise(resolve => child.once('close', resolve));
try {
  const active = await until('icon renderer', async () => {
    if (launchError) throw launchError;
    return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');
  }, 120000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const {targetId} = await cdp.send('Target.createTarget', {url: 'about:blank'});
  const session = await cdp.attach(targetId);
  const svg = await readFile(source, 'utf8');
  const html = `<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}svg{display:block;width:100%;height:100%}</style>${svg}`;
  await cdp.send('Page.navigate', {url: 'data:text/html;charset=utf-8,' + encodeURIComponent(html)}, session);
  await until('SVG loaded', () => cdp.evaluate(session, '!!document.querySelector("svg")'));
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', {color: {r: 0, g: 0, b: 0, a: 0}}, session);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: size, height: size, deviceScaleFactor: scale, mobile: false,
      }, session);
      const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, session);
      await writeFile(path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`), Buffer.from(data, 'base64'));
    }
  }
  await mkdir(path.dirname(destination), {recursive: true});
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', destination]);
  await copyFile(path.join(iconset, 'icon_512x512@2x.png'), path.join(root, 'design/icon/final/app.png'));
  console.log(`Generated ${destination}\nIconset: ${iconset}`);
} finally {
  if (cdp) {
    await cdp.send('Browser.close').catch(() => {});
    cdp.socket.close();
  }
  if (child.exitCode === null) child.kill();
  await exited;
  log.end();
  events.end();
}
