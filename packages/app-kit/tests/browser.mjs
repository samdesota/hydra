import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import http from 'node:http';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {buildApp} from '../tools/build.mjs';
import {CDP, until} from '../../browser/tools/cdp.mjs';
import {repoRoot} from '../../browser/tools/paths.mjs';
import {displayArgs, spawnBrowser} from '../../browser/tools/test-browser.mjs';
import '../../browser/tools/ui.mjs';
await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/app-kit-'));
const {output} = await buildApp(path.join(repoRoot, 'packages/app-kit/starter'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const screenshots = [];
let child, exited, cdp, shell;
const web = http.createServer((request, response) => {
  if (request.url === '/cors') {response.writeHead(200, {'access-control-allow-origin': '*', 'content-type': 'application/json'}); response.end('{"source":"web"}'); return;}
  if (request.url === '/private') {response.writeHead(200, {'content-type': 'application/json'}); response.end('{"secret":true}'); return;}
  response.writeHead(200, {'content-type': 'text/html'}); response.end('<title>Linked page</title><h1>Linked page</h1>');
});
await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${web.address().port}`;
const root = "document.querySelector('webui-browser-app').shadowRoot";
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
    '--use-mock-keychain', '--enable-logging=stderr',
    // Treat the local test server as a public website so CORS, not Local Network Access, decides.
    `--ip-address-space-overrides=127.0.0.1:${web.address().port}=public`, '--window-size=1440,1050', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
  child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
  let launchError; child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', resolve));
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await cdp.evaluate(shell, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
}
async function stop() {
  if (!child) return;
  const kill = setTimeout(() => {if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');}, 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); child = undefined;}
}
async function shot(name) {
  await cdp.evaluate(shell, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const filename = path.join(artifacts, `${name}.png`); await writeFile(filename, Buffer.from(data, 'base64')); screenshots.push(filename);
}
async function click(session, expression, button = 'left') {
  const point = await cdp.evaluate(session, `(() => {const node=${expression};node.scrollIntoView({block:'center'});const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point}, session);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button, clickCount: 1, ...point}, session);
}
async function fill(session, expression, value) {
  await click(session, expression); await cdp.evaluate(session, `${expression}.select()`);
  await cdp.send('Input.insertText', {text: value}, session);
}
async function openAppPicker() {
  const point = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect(); return {x:r.x+60,y:r.y+80};})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'right', clickCount:1, ...point}, shell);
  await until('card menu', () => cdp.evaluate(shell, `${element('.wb-context-menu')}.matches(':popover-open')`));
  await click(shell, `[...${element('.wb-context-menu')}.querySelectorAll('button')].find(button=>button.textContent==='New app')`);
}
async function appFrame(ready = "!!document.querySelector('input[name=title]')") {
  const target = await until('isolated app frame', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'iframe' && t.url.startsWith('chrome-untrusted://hydra-app/')));
  const session = await cdp.attach(target.targetId);
  await until('app ready', () => cdp.evaluate(session, ready));
  return session;
}
const appTabUrl = id => cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(tab => tab.id === ${JSON.stringify(id)})?.url`);
const section = name => `[...document.querySelectorAll('.ds-navbar a')].find(link => link.textContent === ${JSON.stringify(name)})`;
try {
  await start();
  assert.equal(await cdp.evaluate(shell, `!!${element('.apps-trigger')}`), false);
  await cdp.evaluate(shell, `(async () => {
    const id=crypto.randomUUID(); await hydra.whiteboards.client.dispatch('change',{type:'create',id});
    await hydra.workspaces.createTab('hydra-whiteboard://'+id);
  })()`);
  await until('whiteboard picker', () => cdp.evaluate(shell, `!!${element('.wb')}`));
  await openAppPicker();
  await until('Apps dialog', () => cdp.evaluate(shell, `${element('#hydra-apps')}.open`));
  await fill(shell, element('[aria-label="Built app directory"]'), output);
  await click(shell, element('#hydra-apps button[type=submit]'));
  // Installing states that the code runs as the user; cancelling installs nothing.
  await until('consent', () => cdp.evaluate(shell, `${element('#hydra-code-consent')}.open`));
  assert.match(await cdp.evaluate(shell, `${element('#hydra-code-consent')}.textContent`), /runs code with your user permissions/);
  await shot('00-install-consent');
  await click(shell, element('.code-consent-actions button'));
  await until('consent cancelled', () => cdp.evaluate(shell, `!${element('#hydra-code-consent')}.open && ${element('#hydra-apps')}.open`));
  assert.deepEqual(await cdp.evaluate(shell, `hydra.apps.request({type: 'list'})`), []);
  await click(shell, element('#hydra-apps button[type=submit]'));
  await until('consent', () => cdp.evaluate(shell, `${element('#hydra-code-consent')}.open`));
  await click(shell, element('#hydra-code-consent .ds-button--primary'));
  await until('installed', () => cdp.evaluate(shell, `${element('.apps-panel ul')}?.textContent.includes('Notebook')`));
  await shot('01-installed-app');
  await click(shell, `${element('.apps-panel li')}.querySelector('button')`);
  let frame = await appFrame();
  await shot('02-app-tab');
  await fill(frame, "document.querySelector('[name=title]')", 'Draft survives renaming');
  // Manage app lives in the app tab's right-click menu (app tabs have no top bar).
  await click(shell, `${root}.querySelector('.tab-row.selected')`, 'right');
  await until('tab menu', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('[role=menuitem]')].some(item => item.textContent === 'Manage app' && item.checkVisibility())`));
  // The app frame still holds pointer focus from typing above, so activate the
  // item directly (modules-browser.mjs covers the real mouse click).
  await cdp.evaluate(shell, `[...${root}.querySelectorAll('[role=menuitem]')].find(item => item.textContent === 'Manage app').click()`);
  await until('manage app editor', () => cdp.evaluate(shell, `!!${element('.app-appearance-editor')}`));
  assert.equal(await cdp.evaluate(shell, `!!${element('.apps-panel ul')}`), false, 'management replaces the app list');
  await fill(shell, element('[aria-label="App name"]'), 'Discard this name');
  await click(shell, element('[aria-label="Back to apps"]'));
  await until('back to app list', () => cdp.evaluate(shell, `!!${element('.apps-panel li')} && !${element('.app-appearance-editor')}`));
  await click(shell, `[...${element('.apps-panel li')}.querySelectorAll('button')].find(b=>b.textContent==='Manage')`);
  assert.equal(await cdp.evaluate(shell, `${element('[aria-label="App name"]')}.value`), 'Notebook', 'back discards unsaved edits');
  await fill(shell, element('[aria-label="App name"]'), 'Project Notebook');
  await shot('09-manage-app-page');
  await click(shell, element('[aria-label="Change app icon"]'));
  await shot('06-choose-emoji');
  await click(shell, element('[aria-label="Plant growth"]'));
  await click(shell, element('.app-appearance-editor button[type=submit]'));
  await until('renamed app', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.tab-row')].some(row => row.textContent.includes('Project Notebook')) && !${element('.app-appearance-editor')}`));
  await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
  await cdp.send('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
  assert.equal(await cdp.evaluate(frame, "document.querySelector('[name=title]').value"), 'Draft survives renaming');
  await shot('07-renamed-app-tab');
  await cdp.evaluate(frame, 'new Promise(resolve => setTimeout(resolve, 300))');
  await cdp.evaluate(frame, `(() => {
    window.appCalls = [];
    const call = hydraAppConnection.call;
    hydraAppConnection.call = (operation, input) => {appCalls.push(operation); return call(operation, input);};
  })()`);
  await cdp.evaluate(frame, 'new Promise(resolve => setTimeout(resolve, 1100))');
  assert.deepEqual(await cdp.evaluate(frame, 'appCalls'), [], 'idle app has no polling requests');

  const saved = await cdp.evaluate(shell, 'hydra.database.snapshot().tabs.find(tab => tab.url.startsWith("hydra-app://"))');
  assert.ok(saved && saved.url.startsWith('hydra-app://app-'));
  const pushedId = await cdp.evaluate(shell, `(async () => {
    const view = await hydra.apps.request({type:'open', id:${JSON.stringify(saved.url.slice('hydra-app://'.length))}});
    const id = crypto.randomUUID();
    await hydra.apps.request({type:'call', capability:view.capability, operation:'dispatch', input:JSON.stringify({command:'saveNote',input:{id,title:'Pushed from another view',body:''}})});
    await hydra.apps.request({type:'close', capability:view.capability}); return id;
  })()`);
  await until('cross-view push', () => cdp.evaluate(frame, "document.querySelector('nav[aria-label=Notes]')?.textContent.includes('Pushed from another view')"));
  await cdp.evaluate(shell, `(async () => {
    const view = await hydra.apps.request({type:'open', id:${JSON.stringify(saved.url.slice('hydra-app://'.length))}});
    await hydra.apps.request({type:'call', capability:view.capability, operation:'dispatch', input:JSON.stringify({command:'deleteNote',input:{id:${JSON.stringify(pushedId)}}})});
    await hydra.apps.request({type:'close', capability:view.capability});
  })()`);
  await until('cross-view delete', () => cdp.evaluate(frame, "!document.querySelector('nav[aria-label=Notes]')?.textContent.includes('Pushed from another view')"));

  assert.equal((await cdp.send('Target.getTargets')).targetInfos.some(t => /^http:\/\/127\.0\.0\.1/.test(t.url)), false);
  assert.equal(await cdp.evaluate(frame, "(()=>{try{return !!parent.document.body}catch{return false}})()"), false);
  // Apps fetch like an ordinary opaque-origin page: CORS resources load, others do not.
  assert.deepEqual(await cdp.evaluate(frame, `fetch(${JSON.stringify(origin + '/cors')}).then(r => r.json())`), {source: 'web'});
  assert.equal(await cdp.evaluate(frame, `fetch(${JSON.stringify(origin + '/private')}).then(()=>false,()=>true)`), true);
  // Whiteboard code cards keep their offline document policy.
  assert.equal(await cdp.evaluate(shell, `new Promise(resolve => {
    const frame = document.createElement('iframe'); frame.style.display = 'none';
    addEventListener('message', function receive(event) {if (event.source !== frame.contentWindow) return; removeEventListener('message', receive); frame.remove(); resolve(event.data);});
    frame.src = 'chrome-untrusted://hydra-whiteboard-preview/?' + encodeURIComponent('<script>fetch(${JSON.stringify(origin + '/cors')}).then(()=>parent.postMessage("loaded","*"),()=>parent.postMessage("blocked","*"))<\/script>');
    document.body.append(frame);
  })`), 'blocked');
  // Links open browser tabs; the app document never navigates away.
  // Opening a link selects the new tab; return to the app before continuing.
  const reopenApp = async () => {
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(saved.id)})`);
    return appFrame();
  };
  const tabUrls = () => cdp.evaluate(shell, 'hydra.database.snapshot().tabs.map(tab => tab.url)');
  const linkTabs = async url => (await tabUrls()).filter(value => value === url).length;
  for (const [index, markup] of [`<a href="${origin}/plain">Plain link</a>`, `<a href="${origin}/blank" target="_blank" rel="noopener">New window link</a>`].entries()) {
    await cdp.evaluate(frame, `(() => {const box=document.createElement('div'); box.id='link-${index}'; box.innerHTML=${JSON.stringify(markup)}; document.getElementById('root').prepend(box);})()`);
    const url = `${origin}/${index ? 'blank' : 'plain'}`;
    await click(frame, `document.querySelector('#link-${index} a')`);
    await until('link opened as a tab', async () => await linkTabs(url) === 1);
    frame = await reopenApp();
  }
  await cdp.evaluate(frame, `window.open(${JSON.stringify(origin + '/scripted')})`);
  await until('window.open opened a tab', async () => await linkTabs(origin + '/scripted') === 1);
  frame = await reopenApp();
  await cdp.evaluate(frame, `(() => {const box=document.createElement('div'); box.id='link-unsafe'; box.innerHTML='<a href="javascript:parent.postMessage(1)">Script link</a><a href="#notes">Fragment</a>'; document.getElementById('root').prepend(box);})()`);
  const before = (await tabUrls()).length;
  await click(frame, "document.querySelector('#link-unsafe a')");
  await click(frame, "document.querySelector('#link-unsafe a[href^=\"#\"]')");
  await cdp.evaluate(frame, 'new Promise(resolve => setTimeout(resolve, 300))');
  assert.equal((await tabUrls()).length, before, 'only http(s) links open tabs');
  assert.equal(await cdp.evaluate(frame, "!!document.querySelector('[name=title]') && !document.querySelector('[role=alert]')"), true, 'app stays loaded');
  assert.equal(await cdp.evaluate(shell, `${root}.textContent.includes('navigated away')`), false);
  await cdp.evaluate(frame, "document.querySelectorAll('[id^=link-]').forEach(node => node.remove())");
  assert.equal(await cdp.evaluate(frame, "hydraAppConnection.call('install',{directory:'/tmp'}).then(()=>false,()=>true)"), true);
  assert.equal(await cdp.evaluate(frame, "'capability' in hydraAppConnection"), false);
  await fill(frame, "document.querySelector('[name=title]')", 'A dedicated place for ideas');
  await fill(frame, "document.querySelector('[name=body]')", 'An app tab with its own data. No web server or localhost address.');
  await click(frame, "document.querySelector('button[type=submit]')");
  await until('saved note', () => cdp.evaluate(frame, "document.querySelector('[role=status]')?.textContent === 'Saved' && document.querySelector('nav[aria-label=Notes]')?.textContent.includes('dedicated')"));
  // The starter's server function recounts after the live query changes.
  await until('server function stats', () => cdp.evaluate(frame, "document.querySelector('#note-stats')?.textContent === '18 words across 1 note'"));
  // Paper alignment in the starter: nav pill, note stats and note rows share the edge line.
  const edges = await cdp.evaluate(frame, `(() => {const left = selector => Math.round(document.querySelector(selector).getBoundingClientRect().left);
    return {pill: left('.ds-navbar-item'), stats: left('#note-stats'), row: left('nav[aria-label=Notes] .ds-list-row')};})()`);
  assert.ok(edges.pill === edges.stats && edges.stats === edges.row, 'starter edges align: ' + JSON.stringify(edges));
  // App tabs have no top bar: the app fills the pane.
  assert.equal(await cdp.evaluate(shell, `${element('.app-view')}.getBoundingClientRect().top === ${element('.app-host')}.getBoundingClientRect().top`), true, 'the app starts at the top of its tab');
  // Saving a new note moves to its route, and the tab URL records it.
  const noteRoute = await until('note route saved in tab URL', async () => {const url = await appTabUrl(saved.id); return /^hydra-app:\/\/app-[a-z0-9-]+\/notes\/[0-9a-f-]{36}$/.test(url) && url.slice(saved.url.length);});
  await click(frame, section('Files'));
  await until('files route', () => cdp.evaluate(frame, "!!document.querySelector('input[type=file]') && !document.querySelector('[name=title]')"));
  const upload = path.join(artifacts, 'project-notes.txt'); await writeFile(upload, 'Reference notes stored through the private app channel.');
  const {result} = await cdp.send('Runtime.evaluate', {expression: "document.querySelector('input[type=file]')"}, frame);
  await cdp.send('DOM.setFileInputFiles', {objectId: result.objectId, files: [upload]}, frame);
  await until('uploaded file', () => cdp.evaluate(frame, "document.querySelector('[role=list][aria-label=Files]')?.textContent.includes('project-notes.txt')"));
  await until('files route saved in tab URL', async () => await appTabUrl(saved.id) === saved.url + '/files');
  await shot('03-persistent-app');
  // Leaving the tab and coming back reopens the same route.
  const otherTab = await cdp.evaluate(shell, 'hydra.database.snapshot().tabs.find(tab => tab.url.startsWith("hydra-whiteboard://")).id');
  await click(frame, section('Notes'));
  await click(frame, "document.querySelector('nav[aria-label=Notes] a')");
  await until('note route in tab', async () => await appTabUrl(saved.id) === saved.url + noteRoute);
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(otherTab)})`);
  await until('app tab closed', async () => !(await cdp.send('Target.getTargets')).targetInfos.some(t => t.type === 'iframe' && t.url.startsWith('chrome-untrusted://hydra-app/')));
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(saved.id)})`);
  frame = await appFrame("/No web server/.test(document.querySelector('textarea')?.value || '')");
  assert.equal(await cdp.evaluate(frame, "document.querySelector('nav[aria-label=Notes] a[aria-current] .ds-list-title')?.textContent"), 'A dedicated place for ideas');
  await shot('10-app-tab-route-restored');
  await click(frame, section('Files'));
  await until('files route saved before restart', async () => await appTabUrl(saved.id) === saved.url + '/files');
  await stop(); await start();
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(saved.id)})`);
  // The route also survives a browser restart.
  frame = await appFrame("document.querySelector('[role=list][aria-label=Files]')?.textContent.includes('project-notes.txt')");
  await click(frame, section('Notes'));
  await until('persisted notes', () => cdp.evaluate(frame, "document.querySelector('nav[aria-label=Notes]')?.textContent.includes('dedicated')"));
  await click(frame, "document.querySelector('nav[aria-label=Notes] a')");
  await until('note opened', () => cdp.evaluate(frame, "/No web server/.test(document.querySelector('textarea').value)"));
  const boardId = await cdp.evaluate(shell, `(async () => {
    const id=crypto.randomUUID(); await hydra.whiteboards.client.dispatch('change',{type:'create',id});
    await hydra.whiteboards.client.dispatch('change',{type:'rename',id,title:'My apps'});
    await hydra.workspaces.createTab('hydra-whiteboard://'+id); return id;
  })()`);
  await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb')}`));
  await openAppPicker();
  await until('Apps dialog', () => cdp.evaluate(shell, `${element('#hydra-apps')}.open`));
  await until('installed apps loaded', () => cdp.evaluate(shell, `!!${element('.apps-panel li')}`));
  await click(shell, `[...${element('.apps-panel li')}.querySelectorAll('button')].find(button=>button.textContent==='Add to whiteboard')`);
  frame = await appFrame();
  await until('app card', () => cdp.evaluate(shell, `!!${element('.wb-app-card iframe')}`));
  const board = await cdp.evaluate(shell, `hydra.whiteboards.snapshot().find(board=>board.id===${JSON.stringify(boardId)})`);
  assert.equal(board.cards[0].kind, 'app'); assert.equal(board.cards[0].content, saved.url, 'new cards open at the app root');
  const cardContent = () => cdp.evaluate(shell, `hydra.whiteboards.snapshot().find(board=>board.id===${JSON.stringify(boardId)}).cards[0].content`);
  assert.equal(await cdp.evaluate(shell, `!!${element('.wb-browser-surface')}`), false);
  // A narrow card shows the note list first; New note opens the editor.
  await click(frame, "[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'New note')");
  await until('card editor', () => cdp.evaluate(frame, "document.querySelector('[name=title]')?.getBoundingClientRect().width > 0"));
  await fill(frame, "document.querySelector('[name=title]')", 'Unsaved card draft');
  await cdp.evaluate(shell, `hydra.whiteboards.client.dispatch('change', {type:'patchCard', id:${JSON.stringify(boardId)}, cardId:${JSON.stringify(board.cards[0].id)}, patch:{width:920}})`);
  assert.equal(await cdp.evaluate(frame, "document.querySelector('[name=title]').value"), 'Unsaved card draft');
  await until('card uses app name', () => cdp.evaluate(shell, `${element('.wb-app-card .wb-conversation-label')}?.textContent.includes('Project Notebook')`));
  await click(shell, element('.wb-app-card [aria-label="Manage app"]'));
  await until('card manage app editor', () => cdp.evaluate(shell, `!!${element('.app-appearance-editor')}`));
  const sharp = (await import('sharp')).default;
  const appImage = path.join(artifacts, 'app-icon.png');
  await sharp(Buffer.from('<svg width="128" height="128"><rect width="128" height="128" rx="24" fill="#24715d"/><path d="M35 28h47l12 12v60H35z" fill="#fff"/><path d="M48 52h32M48 66h32M48 80h22" stroke="#24715d" stroke-width="5"/></svg>')).png().toFile(appImage);
  await click(shell, element('[aria-label="Change app icon"]'));
  await click(shell, `[...${element('.app-icon-picker')}.querySelectorAll('button')].find(b=>b.textContent==='Image')`);
  const imageInput = await cdp.send('Runtime.evaluate', {expression: element('[aria-label="App image"]')}, shell);
  await cdp.send('DOM.setFileInputFiles', {objectId:imageInput.result.objectId, files:[appImage]}, shell);
  await until('image preview', () => cdp.evaluate(shell, `!!${element('.app-appearance-preview img')}`));
  await click(shell, element('[aria-label="App name"]'));
  await shot('08-manage-app-image');
  await click(shell, element('.app-appearance-editor button[type=submit]'));
  await until('image saved', () => cdp.evaluate(shell, `!!${element('.wb-app-card .app-icon-image')} && !${element('.app-appearance-editor')}`));
  await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
  await cdp.send('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
  assert.equal(await cdp.evaluate(frame, "document.querySelector('[name=title]').value"), 'Unsaved card draft');
  await shot('04-dedicated-app-card');
  await click(shell, element('[aria-label="Fullscreen pane"]'));
  await until('fullscreen', () => cdp.evaluate(shell, `!!${element('.wb-app-card.wb-fullscreen')}`));
  await click(frame, "document.querySelector('nav[aria-label=Notes] a')");
  await until('note route saved in card', async () => await cardContent() === saved.url + noteRoute);
  await fill(frame, "document.querySelector('[name=body]')", 'Edited directly in a dedicated app card.');
  await cdp.evaluate(frame, "document.querySelector('form').requestSubmit()");
  await until('card saved', () => cdp.evaluate(frame, "document.querySelector('[role=status]')?.textContent==='Saved'"));
  await shot('05-fullscreen-app-card');
  await click(shell, element('[aria-label="Close fullscreen"]'));
  // Leaving the whiteboard and returning reopens the card on its route.
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(saved.id)})`);
  await until('card closed', async () => !await cdp.evaluate(shell, `!!${element('.wb-app-card')}`));
  const boardTab = await cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(tab => tab.url === 'hydra-whiteboard://' + ${JSON.stringify(boardId)}).id`);
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
  await until('card reopened', () => cdp.evaluate(shell, `!!${element('.wb-app-card iframe')}`));
  await until('only the card frame', async () => (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'iframe' && t.url.startsWith('chrome-untrusted://hydra-app/')).length === 1);
  frame = await appFrame("/Edited directly/.test(document.querySelector('textarea')?.value || '')");
  await shot('11-app-card-route-restored');
  await stop(); await start();
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
  await until('saved whiteboard app restored after restart', () => cdp.evaluate(shell, `!!${element('.wb-app-card iframe')}`));
  frame = await appFrame("/Edited directly/.test(document.querySelector('textarea')?.value || '')");
  assert.equal(await cdp.evaluate(shell, `${element('.wb-app-card')}.textContent.includes("reading 'tables'")`), false);
  await shot('12-app-card-after-restart');
  // Changing the card URL (as an agent would) navigates the running app in place.
  await cdp.evaluate(frame, 'window.sameDocument = true');
  await cdp.evaluate(shell, `hydra.whiteboards.client.dispatch('change', {type:'patchCard', id:${JSON.stringify(boardId)}, cardId:${JSON.stringify(board.cards[0].id)}, patch:{content:${JSON.stringify(saved.url + '/files')}}})`);
  await until('host navigation', () => cdp.evaluate(frame, "!!document.querySelector('input[type=file]')"));
  assert.equal(await cdp.evaluate(frame, 'window.sameDocument'), true, 'route changes do not reload the app');
  await click(frame, section('Notes'));
  await click(frame, "document.querySelector('nav[aria-label=Notes] a')");
  await until('card route after host navigation', async () => await cardContent() === saved.url + noteRoute);
  await cdp.evaluate(shell, `hydra.apps.request({type:'install', consent: true, id:${JSON.stringify(saved.url.slice('hydra-app://'.length))}, directory:${JSON.stringify(output)}})`);
  frame = await appFrame();
  await until('updated app reconnects', () => cdp.evaluate(frame, "document.querySelector('nav[aria-label=Notes]')?.textContent.includes('dedicated')"));
  // Updating the app keeps the card's route.
  await until('updated app keeps its route', () => cdp.evaluate(frame, "!!document.querySelector('nav[aria-label=Notes] a[aria-current]')"));
  assert.equal(await cdp.evaluate(frame, "document.querySelector('textarea').value"), 'Edited directly in a dedicated app card.');
  assert.equal(await cdp.evaluate(frame, "!!document.querySelector('[role=alert]')"), false);
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed: true, screenshots, checks: ['install UI', 'dedicated internal app tab', 'no localhost page', 'parent isolation', 'web network policy with CORS', 'whiteboard code stays offline', 'links open browser tabs', 'server function',  'capability scope', 'gateway save', 'asset upload', 'browser restart persistence', 'embedded app data and route survive browser restart', 'dedicated app card', 'fullscreen edit', 'tab route restored after leaving and restart', 'card route restored after leaving the board', 'host navigation without reload', 'route kept across app update']}, null, 2));
  console.log('PASS: dedicated apps without localhost', artifacts, screenshots);
} catch (error) {await shot('failure').catch(() => {}); throw error;}
finally {await stop(); web.close(); log.end(); events.end();}
