// Isolated settings regression: no external model requests or real API keys.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'spelling-settings-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
let child, exited, cdp, shell;
let launches = 0;
const results = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    // Imported content and programmatic selection lack Chromium's spelling user-gesture signal.
    // This testing flag enables the real spellchecker; it does not fabricate markers.
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl,UnrestrictSpellingAndGrammarForTesting',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--restore-last-session',
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,950', ...(launches++ === 0 ? ['about:blank'] : [])], {stdio: ['ignore', 'pipe', 'pipe']});
  let launchError;
  child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
  const active = await until('debugging port', async () => {if (launchError) throw launchError; if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Browser exited: ${child.exitCode ?? child.signalCode}`); return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 90000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type !== 'tab' && target.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await cdp.send('Emulation.setFocusEmulationEnabled', {enabled: true}, shell);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await cdp.evaluate(shell, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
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
const root = "document.querySelector('webui-browser-app').shadowRoot";
async function capture(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format:'png'}, shell);
  const file = path.join(artifacts, name+'.png'); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
}
async function tab(name) {
  await cdp.evaluate(shell, `${root}.querySelector('#settings-tab-${name}').click()`);
}
async function openSettings() {
  await cdp.evaluate(shell, `${root}.querySelector('.settings-trigger').click()`);
  await until('settings tabs', () => cdp.evaluate(shell, `!!${root}.querySelector('[role=tablist]')`));
}
try {
  // Exercise migration with synthetic credentials in this isolated profile only.
  const directory = path.join(profile, 'Default', 'Agents');
  await mkdir(directory, {recursive:true});
  await writeFile(path.join(directory, 'spelling-settings.json'), JSON.stringify({provider:'openrouter', model:'google/flash', keys:{openrouter:'synthetic-test-key'}}));
  await start(); await openSettings();
  await check('appearance is separate and tabs support keyboard navigation', async () => {
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('[role=tab][aria-selected=true]').textContent`), 'Appearance');
    await capture('appearance');
    const point = await cdp.evaluate(shell, `(() => {const r=${root}.querySelector('#settings-tab-Appearance').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...point},shell);
    for (let step = 0; step < 2; step++) for (const type of ['keyDown','keyUp']) await cdp.send('Input.dispatchKeyEvent',{type,key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39},shell);
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('[role=tab][aria-selected=true]').textContent`), 'Models', 'Appearance → Input → Models');
  });
  await check('models owns shared connections and keeps keys hidden', async () => {
    await until('connections loaded', () => cdp.evaluate(shell, `${root}.querySelectorAll('.model-connection').length === 3`));
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('.settings-content').textContent.includes('synthetic-test-key')`), false);
    await capture('models');
    await cdp.evaluate(shell, `[...${root}.querySelectorAll('.model-connection')].find(node=>node.textContent.includes('Google Gemini')).querySelector('button').click()`);
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('input[type=password]').value`), '');
    await capture('connect-provider');
  });
  await check('models chooses the default app model from connected models', async () => {
    const trigger = `${root}.querySelector('[aria-label="Default app model"][data-select-trigger]')`;
    await until('apps model picker', () => cdp.evaluate(shell, `!!${trigger}`));
    assert.equal(await cdp.evaluate(shell, `${trigger}.textContent.includes('Claude Sonnet')`), true);
    await cdp.evaluate(shell, `[...${root}.querySelectorAll('.model-connection-form button')].find(node=>node.textContent==='Cancel')?.click()`);
    await cdp.evaluate(shell, `${root}.querySelector('[aria-label="Apps model"]').scrollIntoView({block:'end'})`);
    await capture('apps-model');
    await cdp.evaluate(shell, `${trigger}.click()`);
    await capture('apps-model-picker');
    await cdp.evaluate(shell, `[...${root}.querySelectorAll('[role=option]')].find(node=>node.textContent.includes('google/flash')).click()`);
    await until('saved apps model', () => cdp.evaluate(shell, `${root}.querySelector('.settings-feedback')?.textContent === 'Saved'`));
    assert.equal(await cdp.evaluate(shell, `${trigger}.textContent.includes('google/flash')`), true);
    await capture('apps-model-selected');
  });
  await check('formatting uses shared models with no credential fields', async () => {
    await tab('Formatting');
    assert.equal(await cdp.evaluate(shell, `${root}.querySelectorAll('.settings-content input[type=password]').length`), 0);
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('[data-select-trigger]').textContent.includes('google/flash')`), true);
    await capture('formatting');
    await cdp.evaluate(shell, `${root}.querySelector('[aria-label="Spelling suggestion model"][data-select-trigger]').click()`);
    await capture('model-picker');
    await cdp.evaluate(shell, `[...${root}.querySelectorAll('[role=option]')].find(node=>node.textContent.includes('Claude Sonnet')).click()`);
    await until('saved', () => cdp.evaluate(shell, `${root}.querySelector('.settings-feedback')?.textContent === 'Saved'`));
    await stop(); await start(); await openSettings(); await tab('Formatting');
    await until('persisted selection', () => cdp.evaluate(shell, `${root}.querySelector('[data-select-trigger]')?.textContent.includes('Claude Sonnet')`));
  });
  await check('disconnect removes shared connection and resets an affected spelling selection', async () => {
    await cdp.evaluate(shell, `${root}.querySelector('[data-select-trigger]').click()`);
    await cdp.evaluate(shell, `[...${root}.querySelectorAll('[role=option]')].find(node=>node.textContent.includes('google/flash')).click()`);
    await until('saved external selection', () => cdp.evaluate(shell, `${root}.querySelector('.settings-feedback')?.textContent === 'Saved'`));
    await tab('Models');
    await cdp.evaluate(shell, `[...${root}.querySelectorAll('.model-connection')].find(node=>node.textContent.includes('OpenRouter')).querySelector('button').click()`);
    await cdp.evaluate(shell, `[...${root}.querySelectorAll('.model-connection-form button')].find(node=>node.textContent==='Disconnect').click()`);
    await until('disconnected', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.model-connection')].find(node=>node.textContent.includes('OpenRouter')).textContent.includes('Not connected')`));
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('[aria-label="Default app model"][data-select-trigger]').textContent.includes('Claude Sonnet')`), true, 'disconnect resets the app model');
    await tab('Formatting');
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('[data-select-trigger]').textContent.includes('Claude Haiku')`), true);
  });
} finally {if (cdp && shell) {try {await capture('final-settings');} catch {}} await stop(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);}
