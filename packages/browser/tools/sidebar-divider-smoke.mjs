import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/sidebar-divider-'));
console.log('Artifacts:', artifacts);
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const profile = path.join(artifacts, 'profile');
const child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--window-size=1000,760', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
let launchError; child.on('error', error => {launchError = error;});
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, shell;
const root = "document.querySelector('webui-browser-app').shadowRoot";
const el = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
const evaluate = code => cdp.evaluate(shell, code);
async function click(selector) {
  const point = await evaluate(`(() => {const r=${el(selector)}.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...point}, shell);
}
async function escape() {
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  await writeFile(path.join(artifacts, name + '.png'), Buffer.from(data, 'base64'));
}
try {
  const info = await until('debugging port', () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = info.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true'"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}, {name: 'prefers-color-scheme', value: 'dark'}]}, shell);
  await evaluate(`(async () => {
    const previous = hydra.database.snapshot().tabs.map(t => t.id);
    await hydra.workspaces.updateWorkspace(hydra.workspaces.state().workspaceId, {name:'General',emoji:'🌍',hue:200});
    for (const [title, emoji] of [['Recipes','📝'],['Diet','🍕'],['Personal Motivations','🌈'],['Vitality','🏃']]) {
      const id=crypto.randomUUID();
      for (const input of [{type:'create',id},{type:'rename',id,title},{type:'setEmoji',id,emoji}]) await hydra.whiteboards.client.dispatch('change',input);
      await hydra.workspaces.createTab('hydra-whiteboard://' + id, title);
    }
    for (const id of previous) await hydra.workspaces.closeTab(id);
  })()`);
  await until('four tabs', () => evaluate(`${root}.querySelectorAll('.tab-row').length === 4 && ${el('.tab-row.selected')}.textContent.includes('Vitality')`));
  await click('.sidebar-menu-trigger');
  await until('sidebar menu', () => evaluate(`${el('#hydra-sidebar-menu')}.matches(':popover-open')`));
  await click('.settings-trigger');
  await until('settings', () => evaluate(`${el('#hydra-settings')}.open`));
  assert.equal(await evaluate(`${el('#hydra-settings')}.textContent.includes('Sidebar prototype')`), false);
  await screenshot('settings');
  await escape();
  for (const theme of ['dark', 'light']) {
    await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}, {name: 'prefers-color-scheme', value: theme}]}, shell);
    await until('theme', () => evaluate(`document.querySelector('webui-browser-app').dataset.theme === '${theme}'`));
    await screenshot(`divider-${theme}`);
  }
  await click('.new-tab');
  await until('new tab opens', () => evaluate(`${el('.new-tab-popup')}.open`));
  await escape();
  await click('.sidebar-menu-trigger');
  await until('sidebar menu', () => evaluate(`${el('#hydra-sidebar-menu')}.matches(':popover-open')`));
  await screenshot('divider-sidebar-menu');
  await escape();
  assert.equal(await evaluate(`${el('.tab-row.selected .tab-select')}.getAttribute('aria-current')`), 'page');
  console.log('PASS divider themes, selection, sidebar menu, new-tab action and simplified settings');
  // Stress the scroll area and truncation at the supported minimum width.
  await evaluate(`(async () => {
    document.querySelector('webui-browser-app').style.setProperty('--hydra-sidebar','200px');
    const workspaceId=hydra.workspaces.state().workspaceId;
    await hydra.workspaces.renameWorkspace(workspaceId,'General workspace with a long name');
    const tabs=Array.from({length:24},(_,i)=>({id:crypto.randomUUID(),workspaceId,url:'https://example.com/'+i,title:'A long tab title for checking truncation '+i,position:String(100000+i).padStart(16,'0')}));
    await hydra.database.client.dispatch('putTabs',tabs);
  })()`);
  await until('overflow tabs', () => evaluate(`${root}.querySelectorAll('.tab-row').length === 28`));
  const bounds = await evaluate(`(() => {const list=${el('.tab-list')}, sidebar=${el('.sidebar')}; list.scrollTop=list.scrollHeight; return {scrolls:list.scrollHeight>list.clientHeight,noOverflow:sidebar.scrollWidth<=sidebar.clientWidth,headerVisible:${el('.sidebar-menu-trigger')}.getBoundingClientRect().top>=0&&${el('.workspace-bar')}.getBoundingClientRect().bottom<=innerHeight};})()`);
  assert.deepEqual(bounds, {scrolls:true,noOverflow:true,headerVisible:true});
  await screenshot('divider-narrow-scrolled');
  console.log('PASS divider at 200px with long names and scrolling');
} finally {
  const kill = setTimeout(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');}, 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); log.end(); events.end();}
}
