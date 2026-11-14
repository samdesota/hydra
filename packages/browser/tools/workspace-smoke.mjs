import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {repoRoot} from './paths.mjs';
import {CDP, until} from './cdp.mjs';
import {headless, displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';
const stamp = new Date().toISOString().replaceAll(':', '-');
const logs = path.join(repoRoot, '.logs', 'workspaces-' + stamp);
const profile = path.join(repoRoot, '.local/test-profiles', 'workspaces-' + stamp);
await mkdir(logs, {recursive:true}); await mkdir(profile, {recursive:true});
console.log('Artifacts:', logs);
const events = createWriteStream(path.join(logs, 'cdp.jsonl'));
const browserLog = createWriteStream(path.join(logs, 'browser.log'));
const server = http.createServer((req,res) => {
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('X-Frame-Options','DENY');
  res.end('<!doctype html><title>Same title</title><style>body{background:#e7efe7;font:24px system-ui;padding:48px}</style><h1>A live browser tab</h1><p>History and identity belong to Chromium.</p><input id="value"><script>window.created=Date.now()</script>');
});
await new Promise(resolve => server.listen(0,'127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let child, cdp, shell;
const results=[];
async function check(name, action) {
  try { await action(); results.push({name, passed:true}); console.log('PASS',name); }
  catch(error) {results.push({name, passed:false, error:String(error.stack)});throw error;}
  finally {await writeFile(path.join(logs,'results.json'),JSON.stringify(results,null,2));}
}
async function start() {
  await rm(path.join(profile,'DevToolsActivePort'),{force:true});
  child=spawnBrowser([
    ...displayArgs,
    `--user-data-dir=${profile}`,'--remote-debugging-port=0','--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--no-first-run','--no-default-browser-check','--use-mock-keychain','--enable-logging=stderr',
    ...(!process.argv.includes('--packaged') ? ['--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',`--hydra-ui-dir=${path.join(repoRoot,'.local/ui-dev')}`]:[]),
    '--window-size=1280,850',
  ],{stdio:['ignore','pipe','pipe']});
  child.stdout.pipe(browserLog,{end:false});child.stderr.pipe(browserLog,{end:false});
  const info=await until('debugging port',()=>readFile(path.join(profile,'DevToolsActivePort'),'utf8'),90000);
  const [port,endpoint]=info.trim().split('\n');
  cdp=await CDP.open(`ws://127.0.0.1:${port}${endpoint}`,events);
  const target=await until('shell target',async()=> (await cdp.send('Target.getTargets')).targetInfos.find(t=>t.type!=='tab'&&t.url.startsWith('chrome://webui-browser')));
  shell=await cdp.attach(target.targetId);
  await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]}, shell);
  await until('Solid workspace shell',()=>cdp.evaluate(shell,"document.documentElement.dataset.hydraReady === 'true' && !!hydra.workspaces"));
}
async function stop() {
  if (!child || child.exitCode!==null || child.signalCode!==null) return;
  const exited=new Promise(resolve=>child.once('close',resolve));
  await cdp?.send('Browser.close').catch(()=>{});
  const kill=setTimeout(()=>child.kill('SIGKILL'),8000);
  await exited;clearTimeout(kill);cdp?.socket.close();
}
async function screenshot(name) {
  const {data}=await cdp.send('Page.captureScreenshot',{},shell);
  await writeFile(path.join(logs,name+'.png'),Buffer.from(data,'base64'));
}
async function clickShell(selector, button = 'left') {
  // Settings lives in the sidebar menu.
  if (selector === '[aria-label="Settings"]') {await clickShell('.sidebar-menu-trigger'); selector = '#hydra-sidebar-menu .settings-trigger';}
  const point = await cdp.evaluate(shell, `(() => {
    const element = document.querySelector('webui-browser-app').shadowRoot.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error('Control not found: ' + ${JSON.stringify(selector)});
    element.scrollIntoView({block:'nearest',inline:'nearest'});
    const r = element.getBoundingClientRect();
    if (!r.width || !r.height) throw new Error('Control is not visible');
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point}, shell);
  await until('control accepts pointer input', ()=>cdp.evaluate(shell, `(() => {
    const root = document.querySelector('webui-browser-app').shadowRoot;
    const control = root.querySelector(${JSON.stringify(selector)});
    const hit = root.elementFromPoint(${point.x}, ${point.y});
    if (!control?.contains(hit)) throw new Error(JSON.stringify({selector:${JSON.stringify(selector)}, point:${JSON.stringify(point)}, rect:control?.getBoundingClientRect(), hit:hit && {tag:hit.tagName,id:hit.id,class:hit.className}, pointer:control && getComputedStyle(control).pointerEvents}));
    return true;
  })()`));
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button, clickCount:1, ...point}, shell);
}
const pillOrder = () => cdp.evaluate(shell, "[...document.querySelector('webui-browser-app').shadowRoot.querySelectorAll('.workspace-pill')].map(b=>b.dataset.workspaceId)");
async function barShot(name) {
  const clip = await cdp.evaluate(shell, `(() => {const r = document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-bar').getBoundingClientRect(); return {x:r.x, y:r.y - 12, width:r.width, height:r.height + 16, scale:2};})()`);
  const {data}=await cdp.send('Page.captureScreenshot',{clip},shell);
  await writeFile(path.join(logs,name+'.png'),Buffer.from(data,'base64'));
}
// Presses a workspace pill, moves it horizontally to `toX` in small steps, and releases (or cancels with Escape).
async function dragPill(id, toX, {shot, cancel, sample} = {}) {
  const point = await cdp.evaluate(shell, `(() => {const r = document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-pill[data-workspace-id="${id}"]').getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2};})()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', buttons:1, clickCount:1, ...point}, shell);
  const steps = 8;
  for (let i = 1; i <= steps; i++) await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', button:'left', buttons:1, x:point.x + (toX - point.x) * i / steps, y:point.y}, shell);
  assert.equal(await cdp.evaluate(shell, `!!document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-pill.dragging[data-workspace-id="${id}"]')`), true, 'pill lifts while dragged');
  if (shot) await barShot(shot);
  if (sample) await cdp.evaluate(shell, `(() => {
    const pill = document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-pill[data-workspace-id="${id}"]');
    const samples = window.__pillSamples = [], end = performance.now() + 900;
    const tick = () => {samples.push(pill.getBoundingClientRect().left); if (performance.now() < end) requestAnimationFrame(tick);};
    requestAnimationFrame(tick);
  })()`);
  if (cancel) for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27},shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', buttons:0, clickCount:1, x:toX, y:point.y}, shell);
}
// Workspace actions open from a pill's context menu.
async function workspaceMenu(id) {
  await clickShell(id ? `[data-workspace-id="${id}"]` : '.workspace-pill[aria-current="true"]', 'right');
  await until('workspace menu', () => cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-pill-menu').matches(':popover-open')"));
}
async function sidebarWidth(session = shell) {
  return cdp.evaluate(session, "document.querySelector('webui-browser-app').shadowRoot.querySelector('.sidebar').getBoundingClientRect().width");
}
async function resizeSidebar(width, session = shell, cancel = false) {
  await cdp.send('Page.bringToFront', {}, session);
  const point = await cdp.evaluate(session, `(() => {
    const root = document.querySelector('webui-browser-app').shadowRoot;
    const r = root.querySelector('.sidebar-resizer').getBoundingClientRect();
    // Keep the drag in the same part of the page when toolbar height changes.
    // New Tab's untrusted header has a native focus crash even on the baseline.
    const content = root.querySelector('#main');
    return {x:r.x+r.width/2, y:content.getBoundingClientRect().top+80};
  })()`);
  const before = await sidebarWidth(session);
  // Other windows can reconcile tabs during a drag; inspect the saved resize
  // preference rather than treating every database write as a resize write.
  const preferences = await cdp.evaluate(session, 'hydra.database.snapshot().preferences');
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point}, session);
  await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', clickCount:1, ...point}, session);
  const end = {...point, x:point.x + width - before};
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', button:'left', buttons:1, ...end}, session);
  await until('sidebar drag reaches requested width', async () => Math.abs(await sidebarWidth(session) - Math.max(200, Math.min(480, width))) < 1, 5000);
  const resized = await sidebarWidth(session);
  assert.ok(Math.abs(resized - Math.max(200, Math.min(480, width))) < 1, `expected width ${width}, got ${resized}`);
  assert.deepEqual(await cdp.evaluate(session, 'hydra.database.snapshot().preferences'), preferences, 'dragging must not save the sidebar width');
  const contentLeft = await cdp.evaluate(session, `(() => {
    const app = document.querySelector('webui-browser-app');
    return app.shadowRoot.querySelector(app.hasAttribute('hydra-empty') ? '.empty-state' : '#main').getBoundingClientRect().left - app.getBoundingClientRect().left;
  })()`);
  assert.ok(Math.abs(contentLeft - resized) < 1, 'content follows the sidebar while dragging');
  if (cancel) await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, session);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', clickCount:1, ...end}, session);
  if (cancel) {
    assert.equal(await sidebarWidth(session), before);
    assert.deepEqual(await cdp.evaluate(session, 'hydra.database.snapshot().preferences'), preferences, 'cancel must not save the sidebar width');
  } else if (resized !== before) {
    await until('sidebar default saved', () => cdp.evaluate(session, `hydra.database.snapshot().preferences.find(p=>p.id==='profile')?.sidebarWidth===${resized}`));
  }
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', x:point.x+20, y:point.y}, session);
  assert.equal(await sidebarWidth(session), cancel ? before : resized, 'release stops resizing');
  assert.equal(await cdp.evaluate(session, "!!document.querySelector('webui-browser-app').shadowRoot.querySelector('.sidebar-resize-shield:popover-open')"), false);
}
async function loaded(url) {
  const target = await until('target ' + url, async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url === url));
  const session = await cdp.attach(target.targetId);
  await until('loaded ' + url, () => cdp.evaluate(session, '!!window.created && document.readyState === "complete"'));
}
async function pageFor(nativeId) {
  const targets=(await cdp.send('Target.getTargets')).targetInfos.filter(t=>t.type==='page'&&t.url===origin+'/same');
  for (const t of targets) {
    const session=await cdp.attach(t.targetId);
    const history=await cdp.send('Page.getNavigationHistory',{},session);
    if (history.entries.some(e=>e.url===origin+'/'+nativeId)) return {session,history};
  }
  throw new Error('Missing navigation history for '+nativeId);
}
let first, second, work;
try {
  await check('Solid shell starts with workspace pills at the bottom of the sidebar',async()=>{
    await start();
    assert.equal(await cdp.evaluate(shell,"!!document.querySelector('webui-browser-app').shadowRoot.querySelector('.sidebar .workspace-bar .workspace-pill[aria-current=\"true\"]')"),true);
    assert.equal(await cdp.evaluate(shell,"document.querySelector('webui-browser-app').shadowRoot.querySelector('#address').getBoundingClientRect().width"),0);
  });
  await check('workspace pills open their actions from the keyboard and dismiss', async()=>{
    const root = "document.querySelector('webui-browser-app').shadowRoot";
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('.workspace-bar').getAttribute('role')`), 'toolbar');
    await cdp.evaluate(shell, `${root}.querySelector('.workspace-pill[aria-current="true"]').focus()`);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'F10', code:'F10', modifiers:8, windowsVirtualKeyCode:121}, shell);
    await until('menu opened from the keyboard', () => cdp.evaluate(shell, `${root}.querySelector('.workspace-pill-menu').matches(':popover-open')`));
    assert.equal(await cdp.evaluate(shell, `${root}.activeElement.textContent.trim()`), 'Edit workspace…');
    await screenshot('workspace-pill-menu');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
    assert.equal(await cdp.evaluate(shell, `${root}.activeElement.classList.contains('workspace-pill')`), true);
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('.workspace-pill-menu').matches(':popover-open')`), false);
  });
  await check('Settings and extensions live in the sidebar menu', async()=>{
    assert.equal(await cdp.evaluate(shell, `(() => {
      const root = document.querySelector('webui-browser-app').shadowRoot;
      return !!root.querySelector('.sidebar-header .sidebar-menu-trigger') && !!root.querySelector('#hydra-sidebar-menu .settings-trigger') &&
        !root.querySelector('.sidebar-tools') && !root.querySelector('.sidebar-profile') &&
        !root.querySelector('.sidebar .appearance-controls') && getComputedStyle(root.querySelector('#extensionsBar')).display === 'none';
    })()`), true);
    await screenshot('new-tab-settings-button');
    await clickShell('[aria-label="Settings"]');
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-settings').open"), true);
    await screenshot('new-tab-settings-modal');
    await clickShell('[aria-label="System theme"]');
    for (const value of ['dark', 'light']) {
      await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme',value}]}, shell);
      await until('system theme follows OS', ()=>cdp.evaluate(shell, `document.querySelector('webui-browser-app').dataset.theme === '${value}'`));
    }
    await clickShell('#hydra-settings [aria-label="Close dialog"]');
    await until('settings focus returns to the menu button', ()=>cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.activeElement?.getAttribute('aria-label') === 'Extensions & More'"));
    await clickShell('[aria-label="Settings"]');
    for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
    await until('Escape closes settings', ()=>cdp.evaluate(shell, "!document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-settings').open"));
  });
  await check('New Tab sidebar drags both ways, clamps, and cancels without saving', async()=>{
    assert.equal(await sidebarWidth(), 224);
    await resizeSidebar(304);
    await resizeSidebar(260, shell, true);
    await resizeSidebar(224);
    await resizeSidebar(150);
    await resizeSidebar(600);
    await resizeSidebar(224);
    await screenshot('resizable-new-tab');
  });
  await check('sidebar separator supports keyboard resizing', async()=>{
    await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('.sidebar-resizer').focus()");
    for (const [key, windowsVirtualKeyCode, expected] of [['ArrowRight',39,234], ['ArrowLeft',37,224], ['Home',36,200], ['End',35,480]]) {
      for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code:key, windowsVirtualKeyCode}, shell);
      assert.equal(await sidebarWidth(), expected);
      await until('keyboard width saved', ()=>cdp.evaluate(shell, `hydra.database.snapshot().preferences.find(p=>p.id==='profile')?.sidebarWidth===${expected}`));
    }
    await resizeSidebar(224);
  });
  await check('capture widget is embedded only in the development shell', async()=>{
    assert.equal(await cdp.evaluate(shell, "!!document.querySelector('webui-browser-app').shadowRoot.querySelector('.factory-capture-widget')"), !process.argv.includes('--packaged'));
    if (process.env.FACTORY_SMOKE === '1') {
      assert.equal(await cdp.evaluate(shell, "(async()=>{const response=await fetch('http://127.0.0.1:4310/api/config');return response.ok && typeof (await response.json()).token==='string';})()"), true);
    }
  });
  await check('workspace actions protect the last workspace', async()=>{
    assert.equal(await cdp.evaluate(shell, "!!document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-heading')"), false);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', x:600, y:400}, shell);
    await workspaceMenu();
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-pill-menu .workspace-remove').disabled"), true);
    await screenshot('workspace-caret-menu');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27}, shell);
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.activeElement.classList.contains('workspace-pill')"), true);
  });
  await check('workspace creation, selection, rename and empty state',async()=>{
    work=await cdp.evaluate(shell,"hydra.workspaces.createWorkspace('Research')");
    assert.equal(await cdp.evaluate(shell,"document.querySelector('webui-browser-app').hasAttribute('hydra-empty')"),true);
    await resizeSidebar(280);
    await resizeSidebar(224);
    await cdp.evaluate(shell,`hydra.workspaces.renameWorkspace(${JSON.stringify(work.id)},'Studio')`);
    await screenshot('empty-workspace');
  });
  await check('two tabs with identical URLs and titles retain distinct stable identities',async()=>{
    first=await cdp.evaluate(shell,`hydra.workspaces.createTab(${JSON.stringify(origin+'/first')})`);
    await loaded(origin+'/first');
    let native=await cdp.evaluate(shell,`hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(first.id)})`);
    await cdp.evaluate(shell,`hydra.tabs.navigate(${JSON.stringify(native.nativeId)},${JSON.stringify(origin+'/same')})`);
    await until('first history',()=>pageFor('first'));
    second=await cdp.evaluate(shell,`hydra.workspaces.createTab(${JSON.stringify(origin+'/second')})`);
    await loaded(origin+'/second');
    native=await cdp.evaluate(shell,`hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(second.id)})`);
    await cdp.evaluate(shell,`hydra.tabs.navigate(${JSON.stringify(native.nativeId)},${JSON.stringify(origin+'/same')})`);
    await until('second history',()=>pageFor('second'));
    await cdp.evaluate(shell,'hydra.workspaces.reconcile()');
    const saved=await cdp.evaluate(shell,'hydra.database.snapshot()');
    const pair=saved.tabs.filter(t=>[first.id,second.id].includes(t.id));
    assert.equal(pair.length,2);assert.ok(pair.every(t=>t.url===origin+'/same'));
    assert.notEqual(first.id,second.id);
    await screenshot('solid-workspace');
  });
  await check('sidebar resizing updates the live page viewport without reloading it', async()=>{
    const page = await pageFor('second');
    const before = await cdp.evaluate(page.session, '({width:innerWidth,created:window.created})');
    await resizeSidebar(304);
    await until('embedded page resized', async()=>Math.abs(await cdp.evaluate(page.session, 'innerWidth') - (before.width - 80)) < 2);
    assert.equal(await cdp.evaluate(page.session, 'window.created'), before.created);
    await resizeSidebar(224);
  });
  const captureSkipReason = process.argv.includes('--packaged') ? 'development-only shortcut' :
    headless ? 'native screenshot picker requires --headed' :
    process.argv.includes('--skip-capture-shortcut') ? '--skip-capture-shortcut requested' : null;
  const captureCheck = 'Hyper T reaches capture from a focused web page without repeating';
  if (captureSkipReason) {
    console.log('SKIP', captureCheck + ':', captureSkipReason);
    results.push({name:captureCheck, skipped:true, reason:captureSkipReason});
    await writeFile(path.join(logs,'results.json'),JSON.stringify(results,null,2));
  } else await check(captureCheck, async()=>{
    const page = await pageFor('second');
    await cdp.evaluate(shell, "window.captureShortcutCount=0; window.captureShortcutProbe=e=>{e.stopImmediatePropagation();window.captureShortcutCount++;};window.addEventListener('factory-capture',window.captureShortcutProbe,true)");
    try {
      await cdp.evaluate(page.session, "document.querySelector('#value').focus()");
      const key = {type:'rawKeyDown',key:'T',code:'KeyT',windowsVirtualKeyCode:84,nativeVirtualKeyCode:17,modifiers:15};
      await cdp.send('Input.dispatchKeyEvent',key,page.session);
      await until('Hyper T routed into shell',()=>cdp.evaluate(shell,'window.captureShortcutCount===1'));
      await cdp.send('Input.dispatchKeyEvent',{...key,autoRepeat:true},page.session);
      await cdp.send('Input.dispatchKeyEvent',{...key,type:'keyUp'},page.session);
      assert.equal(await cdp.evaluate(shell,'window.captureShortcutCount'),1);
      assert.equal(await cdp.evaluate(shell,"!!document.querySelector('webui-browser-app').shadowRoot.querySelector('.fc-trigger')"),false);
    } finally {await cdp.evaluate(shell,"window.removeEventListener('factory-capture',window.captureShortcutProbe,true);delete window.captureShortcutProbe;delete window.captureShortcutCount");}
  });
  await check('HTML dialog overlays the website and accepts input',async()=>{
    await clickShell('[aria-label="New workspace"]');
    await until('workspace dialog open', ()=>cdp.evaluate(shell,"document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu').open"));
    await cdp.send('Input.insertText',{text:'Overlay test'},shell);
    await screenshot('dialog-over-tab');
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu input').value"), 'Overlay test');
    await clickShell('#hydra-menu button[type="submit"]');
    await until('workspace saved from shared dialog', ()=>cdp.evaluate(shell, "hydra.database.snapshot().workspaces.some(w=>w.name==='Overlay test') && !document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu').open"));
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(work.id)})`);
  });
  await check('workspace emoji and hue edits preview, cancel and save independently', async()=>{
    await clickShell('[aria-label="Settings"]');
    await clickShell('[aria-label="Light theme"]');
    assert.equal(await cdp.evaluate(shell, "!!document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-settings .ds-hue-picker')"), false);
    await clickShell('#hydra-settings [aria-label="Close dialog"]');
    const before = await cdp.evaluate(shell, 'hydra.database.snapshot().workspaces');
    const openEditor = async id => {
      await workspaceMenu(id);
      await clickShell('.workspace-pill-menu:popover-open [role="menuitem"]');
    };
    await openEditor(work.id);
    await clickShell('[aria-label="Computer coding"]');
    await clickShell('[aria-label="Customize workspace hue"]');
    await clickShell('[aria-label="Lilac hue"]');
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue')"), '250', 'preview does not change saved shell');
    await screenshot('workspace-appearance-preview');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu').open"), true);
    await clickShell('#hydra-menu .dialog-actions button[type="button"]');
    assert.deepEqual(await cdp.evaluate(shell, 'hydra.database.snapshot().workspaces'), before);
    await openEditor(work.id);
    await clickShell('.emoji-picker input');
    await cdp.send('Input.insertText', {text:'👩🏽‍💻'}, shell);
    await clickShell('[aria-label="Use this emoji"]');
    await clickShell('[aria-label="Customize workspace hue"]');
    await clickShell('[aria-label="Lilac hue"]');
    await clickShell('#hydra-menu button[type="submit"]');
    await until('workspace appearance saved', ()=>cdp.evaluate(shell, `hydra.database.snapshot().workspaces.find(w=>w.id===${JSON.stringify(work.id)}).hue===300 && document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue')==='300'`));
    const love = before.find(w=>w.id!==work.id);
    await openEditor(love.id);
    await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu input').select()");
    await cdp.send('Input.insertText', {text:'Love'}, shell);
    await clickShell('[aria-label="Love heart"]');
    // Arrow keys move within the picker without submitting.
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'ArrowRight', code:'ArrowRight', windowsVirtualKeyCode:39}, shell);
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.activeElement.getAttribute('aria-label')"), 'Star favorite');
    await clickShell('[aria-label="Love heart"]');
    await clickShell('[aria-label="Customize workspace hue"]');
    await clickShell('[aria-label="Rose hue"]');
    await clickShell('#hydra-menu button[type="submit"]');
    await until('inactive workspace appearance saved', ()=>cdp.evaluate(shell, `hydra.database.snapshot().workspaces.find(w=>w.id===${JSON.stringify(love.id)}).hue===15`));
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId'), work.id);
    // Pills show each workspace's emoji; the others keep their own hue.
    const appearance = async id => cdp.evaluate(shell, `(() => {
      const pill = document.querySelector('webui-browser-app').shadowRoot.querySelector('[data-workspace-id="${id}"]');
      return {emoji:pill.querySelector('.workspace-pill-icon.emoji')?.textContent, hue:pill.style.getPropertyValue('--pill-hue')};
    })()`);
    const hueOf = id => cdp.evaluate(shell, `String(hydra.database.snapshot().workspaces.find(w=>w.id===${JSON.stringify(id)}).hue)`);
    assert.deepEqual(await appearance(love.id), {emoji:'❤️', hue:await hueOf(love.id)});
    assert.deepEqual(await appearance(work.id), {emoji:'👩🏽‍💻', hue:await hueOf(work.id)});
    await screenshot('workspace-colors-light');
    await clickShell(`[data-workspace-id="${love.id}"]`);
    await until('selected workspace tints shell', ()=>cdp.evaluate(shell, "document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue')==='15'"));
    assert.deepEqual(await appearance(work.id), {emoji:'👩🏽‍💻', hue:await hueOf(work.id)});
    await clickShell(`[data-workspace-id="${work.id}"]`);
    await clickShell('[aria-label="Settings"]');
    await clickShell('[aria-label="Dark theme"]');
    await clickShell('#hydra-settings [aria-label="Close dialog"]');
    assert.deepEqual(await appearance(love.id), {emoji:'❤️', hue:await hueOf(love.id)});
    assert.deepEqual(await appearance(work.id), {emoji:'👩🏽‍💻', hue:await hueOf(work.id)});
    await screenshot('workspace-colors-dark');
  });
  await check('shell reload preserves saved IDs and live page state',async()=>{
    await resizeSidebar(304);
    const {session}=await pageFor('first');
    const created=await cdp.evaluate(session,'window.created');
    const before=await cdp.evaluate(shell,'performance.timeOrigin');
    await cdp.send('Page.reload',{},shell);
    await until('reloaded Solid shell',()=>cdp.evaluate(shell,`!!window.hydra?.workspaces && performance.timeOrigin!==${before} && document.documentElement.dataset.hydraReady==='true'`));
    assert.equal(await sidebarWidth(), 304);
    assert.equal(await cdp.evaluate(session,'window.created'),created);
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').dataset.theme"), 'dark');
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue')"), '300');
    assert.equal(await cdp.evaluate(shell,`hydra.database.snapshot().tabs.filter(t=>[${JSON.stringify(first.id)},${JSON.stringify(second.id)}].includes(t.id)).length`),2);
  });
  await check('browser restart restores exact UUIDs, workspaces, and distinct navigation histories',async()=>{
    const ids = await cdp.evaluate(shell, 'hydra.database.snapshot().tabs.map(t=>t.id).sort()');
    for (let restart = 0; restart < 2; restart++) {
      await stop(); await start();
      await until('all native tabs restored', ()=>cdp.evaluate(shell, `hydra.workspaces.state().native.filter(t=>t.local).length===${ids.length}`), 30000);
      await cdp.evaluate(shell, 'hydra.workspaces.reconcile()');
      assert.deepEqual(await cdp.evaluate(shell, 'hydra.database.snapshot().tabs.map(t=>t.id).sort()'), ids, 'restart must not add a tab');
    }
    assert.equal(await sidebarWidth(), 304);
    await until('restored native identities',()=>cdp.evaluate(shell,`[${JSON.stringify(first.id)},${JSON.stringify(second.id)}].every(id=>hydra.workspaces.state().native.some(t=>t.id===id))`),30000);
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue')"), '300');
    const saved=await cdp.evaluate(shell,'hydra.database.snapshot()');
    assert.equal(saved.workspaces.find(w=>w.id===work.id).name,'Studio');
    assert.equal(saved.workspaces.find(w=>w.id===work.id).emoji,'👩🏽‍💻');
    assert.equal(saved.workspaces.find(w=>w.name==='Love').hue,15);
    for(const row of [first,second]) assert.equal(saved.tabs.find(t=>t.id===row.id).workspaceId,work.id);
    const one=await pageFor('first'),two=await pageFor('second');
    assert.ok(one.history.entries.some(e=>e.url===origin+'/first'));
    assert.ok(!one.history.entries.some(e=>e.url===origin+'/second'));
    assert.ok(two.history.entries.some(e=>e.url===origin+'/second'));
    await cdp.evaluate(shell,`hydra.workspaces.selectTab(${JSON.stringify(first.id)})`);
    await cdp.evaluate(shell, `hydra.tabs.back(hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(first.id)}).nativeId)`);
    await until('back navigation after restore',()=>cdp.evaluate(one.session,`location.href===${JSON.stringify(origin+'/first')}`));
    await resizeSidebar(224);
    await screenshot('restored-workspace');
  });
  await check('closing one duplicate tab preserves the other record',async()=>{
    await cdp.evaluate(shell,`hydra.workspaces.closeTab(${JSON.stringify(second.id)})`);
    await until('closed record',()=>cdp.evaluate(shell,`!hydra.database.snapshot().tabs.some(t=>t.id===${JSON.stringify(second.id)})`));
    assert.equal(await cdp.evaluate(shell,`hydra.database.snapshot().tabs.some(t=>t.id===${JSON.stringify(first.id)})`),true);
  });
  await check('moving a tab changes workspace membership without recreating its page', async()=>{
    const target = await cdp.evaluate(shell, "hydra.workspaces.createWorkspace('Reading')");
    const before = await cdp.evaluate(shell, `hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(first.id)}).nativeId`);
    await cdp.evaluate(shell, `hydra.workspaces.moveTab(${JSON.stringify(first.id)},${JSON.stringify(target.id)})`);
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(target.id)})`);
    assert.equal(await cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(first.id)}).workspaceId`), target.id);
    assert.equal(await cdp.evaluate(shell, `hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(first.id)}).nativeId`), before);
  });
  await check('two windows share workspace updates while keeping selection local', async()=>{
    const current = await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId');
    const oldTargets = new Set((await cdp.send('Target.getTargets')).targetInfos.map(t=>t.targetId));
    await cdp.send('Target.createTarget', {url:'about:blank', newWindow:true});
    const otherTarget = await until('second shell', async()=> (await cdp.send('Target.getTargets')).targetInfos.find(t=>!oldTargets.has(t.targetId) && t.type!=='tab' && t.url.startsWith('chrome://webui-browser')));
    const other = await cdp.attach(otherTarget.targetId);
    await until('second Solid shell',()=>cdp.evaluate(other, "document.documentElement.dataset.hydraReady==='true'"));
    await cdp.evaluate(other, `hydra.workspaces.selectWorkspace(${JSON.stringify(current)})`);
    assert.equal(await cdp.evaluate(other, "document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue')"), '250');
    await cdp.evaluate(other, `(() => {
      const root = document.querySelector('webui-browser-app').shadowRoot;
      root.querySelector('#hydra-sidebar-menu .settings-trigger').click();
      root.querySelector('[aria-label="Light theme"]').click();
      root.querySelector('#hydra-settings [aria-label="Close dialog"]').click();
    })()`);
    await cdp.evaluate(other, `hydra.workspaces.updateWorkspace(${JSON.stringify(current)}, {name:'Reading', emoji:'📚', hue:145})`);
    await until('theme and workspace appearance shared between windows', ()=>cdp.evaluate(shell, `(() => {
      const app = document.querySelector('webui-browser-app');
      return app.dataset.theme === 'light' && app.style.getPropertyValue('--ds-hue') === '145';
    })()`));
    assert.equal(await cdp.evaluate(shell, `hydra.database.snapshot().workspaces.find(w=>w.id===${JSON.stringify(work.id)}).hue`), 300, 'other workspaces keep their own hue');
    await cdp.evaluate(other, `hydra.workspaces.selectWorkspace(${JSON.stringify(work.id)})`);
    assert.equal(await cdp.evaluate(other, "document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue')"), '300');
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue')"), '145');
    const row = await cdp.evaluate(other, "hydra.workspaces.createWorkspace('Other window')");
    await until('shared workspace',()=>cdp.evaluate(shell, `hydra.database.snapshot().workspaces.some(w=>w.id===${JSON.stringify(row.id)})`));
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId'), current);
    const left={id:crypto.randomUUID(),name:'Left write',position:'0000000000099000'};
    const right={id:crypto.randomUUID(),name:'Right write',position:'0000000000100000'};
    await Promise.all([
      cdp.evaluate(shell, `hydra.database.client.dispatch('putWorkspace',${JSON.stringify(left)})`),
      cdp.evaluate(other, `hydra.database.client.dispatch('putWorkspace',${JSON.stringify(right)})`),
    ]);
    await until('both writes visible in both windows', async()=>{
      for(const session of [shell,other]) if (!await cdp.evaluate(session, `[${JSON.stringify(left.id)},${JSON.stringify(right.id)}].every(id=>hydra.database.snapshot().workspaces.some(w=>w.id===id))`)) return false;
      return true;
    });
    await resizeSidebar(314, other);
    await until('default reaches original repository', ()=>cdp.evaluate(shell, "hydra.database.snapshot().preferences.find(p=>p.id==='profile')?.sidebarWidth===314"));
    assert.equal(await sidebarWidth(shell), 224, 'existing window keeps its width');
    const targetsBefore = new Set((await cdp.send('Target.getTargets')).targetInfos.map(t=>t.targetId));
    const thirdPage = await cdp.send('Target.createTarget', {url:'about:blank', newWindow:true});
    try {
      const thirdTarget = await until('third shell', async()=> (await cdp.send('Target.getTargets')).targetInfos.find(t=>!targetsBefore.has(t.targetId) && t.type!=='tab' && t.url.startsWith('chrome://webui-browser')));
      const third = await cdp.attach(thirdTarget.targetId);
      await until('third Solid shell', ()=>cdp.evaluate(third, "document.documentElement.dataset.hydraReady==='true'"));
      assert.equal(await sidebarWidth(third), 314, 'new window inherits latest completed resize');
      await resizeSidebar(284, shell);
      await until('new default reaches third repository', ()=>cdp.evaluate(third, "hydra.database.snapshot().preferences.find(p=>p.id==='profile')?.sidebarWidth===284"));
      assert.equal(await sidebarWidth(other), 314);
      assert.equal(await sidebarWidth(third), 314);
      const {windowId} = await cdp.send('Browser.getWindowForTarget', {targetId:thirdPage.targetId});
      await cdp.send('Browser.setWindowBounds', {windowId, bounds:{width:500, height:760}});
      await until('sidebar fits narrow window', async()=>await sidebarWidth(third) < 314);
      assert.equal(await cdp.evaluate(third, "hydra.database.snapshot().preferences.find(p=>p.id==='profile').sidebarWidth"), 284, 'window resizing does not overwrite the saved default');
      await cdp.send('Browser.setWindowBounds', {windowId, bounds:{width:1280, height:850}});
      await until('window restores its own preferred width', async()=>await sidebarWidth(third) === 314);
    } finally {await cdp.send('Target.closeTarget', {targetId:thirdPage.targetId});}
    await resizeSidebar(224, shell);
  });
  await check('inactive workspace menu edits without switching', async()=>{
    const selected = await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId');
    const inactive = await cdp.evaluate(shell, `hydra.database.snapshot().workspaces.find(w=>w.id!==${JSON.stringify(selected)})`);
    await workspaceMenu(inactive.id);
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId'), selected);
    await clickShell('.workspace-pill-menu:popover-open [role="menuitem"]');
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu').open"), true);
    await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu input').select()");
    await cdp.send('Input.insertText', {text:'Menu renamed'}, shell);
    await clickShell('#hydra-menu button[type="submit"]');
    await until('inactive workspace renamed', ()=>cdp.evaluate(shell, `hydra.database.snapshot().workspaces.find(w=>w.id===${JSON.stringify(inactive.id)}).name==='Menu renamed'`));
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId'), selected);
    await workspaceMenu(inactive.id);
    await clickShell('.workspace-pill-menu:popover-open [role="menuitem"]');
    assert.equal(await cdp.evaluate(shell,"document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu input').value"),'Menu renamed');
    // The preceding multi-window checks can leave another window active.
    await cdp.send('Page.bringToFront', {}, shell);
    for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27},shell);
    await until('workspace editor dismissed', ()=>cdp.evaluate(shell, "!document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu').open"));
  });
  await check('workspace removal keeps live tab identity and propagates to another window', async()=>{
    const source = await cdp.evaluate(shell, "hydra.workspaces.createWorkspace('Remove me')");
    await cdp.evaluate(shell, `hydra.workspaces.moveTab(${JSON.stringify(first.id)},${JSON.stringify(source.id)})`);
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(source.id)})`);
    const before = await cdp.evaluate(shell, `hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(first.id)}).nativeId`);
    const otherTarget = (await cdp.send('Target.getTargets')).targetInfos.filter(t=>t.type!=='tab'&&t.url.startsWith('chrome://webui-browser'));
    const sessions = await Promise.all(otherTarget.map(t=>cdp.attach(t.targetId)));
    await cdp.evaluate(shell, 'hydra.workspaces.idle()');
    await workspaceMenu(source.id);
    await clickShell('.workspace-pill-menu:popover-open .workspace-remove');
    await screenshot('remove-workspace-dialog');
    const targetId = await cdp.evaluate(shell,"document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-remove-workspace select').value");
    await clickShell('#hydra-remove-workspace button[type="submit"]');
    await until('workspace removed in every window', async()=>{
      for(const session of sessions) if(await cdp.evaluate(session, `hydra.database.snapshot().workspaces.some(w=>w.id===${JSON.stringify(source.id)})`)) return false;
      return true;
    });
    assert.equal(await cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(first.id)}).workspaceId`),targetId);
    assert.equal(await cdp.evaluate(shell, `hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(first.id)}).nativeId`),before);
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId'),targetId);
  });
  await check('workspace pills drag to reorder, including icon-only and active pills', async()=>{
    await cdp.send('Page.bringToFront', {}, shell);
    const garden = await cdp.evaluate(shell, "hydra.workspaces.createWorkspace('Garden', {emoji:'🌸', hue:330})");
    const fox = await cdp.evaluate(shell, "hydra.workspaces.createWorkspace('Fox', {emoji:'🦊', hue:30})");
    await cdp.evaluate(shell, 'hydra.workspaces.idle()');
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId'), fox.id);
    // Wide enough that every pill is in view, so the screenshots show the whole row.
    await resizeSidebar(480);
    await until('all pills in view', () => cdp.evaluate(shell, "(p => p.scrollWidth <= p.clientWidth)(document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-pills'))"));
    const saved = async () => (await cdp.evaluate(shell, 'hydra.database.snapshot().workspaces')).sort((a, b) => a.position.localeCompare(b.position)).map(w => w.id);
    const before = await pillOrder();
    await barShot('workspace-reorder-before');
    const leftEdge = await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-pill').getBoundingClientRect().x + 2");
    // An icon-only pill dragged to the front; the pills it passes shift aside mid-drag.
    // With motion on, the pill glides into its slot and never jumps when the saved order re-renders the row.
    await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'no-preference'}]}, shell);
    await dragPill(garden.id, leftEdge, {shot:'workspace-reorder-dragging-icon', sample:true});
    const expected = [garden.id, ...before.filter(id => id !== garden.id)];
    await until('icon-only pill saved at the front', async () => JSON.stringify(await saved()) === JSON.stringify(expected) && JSON.stringify(await pillOrder()) === JSON.stringify(expected));
    await new Promise(resolve => setTimeout(resolve, 1000));
    const samples = await cdp.evaluate(shell, 'window.__pillSamples');
    const jump = Math.max(...samples.slice(1).map((x, i) => Math.abs(x - samples[i])));
    assert.ok(samples.length > 10 && jump < 12, `pill moved smoothly after the drop (largest frame step ${jump}px over ${samples.length} frames)`);
    await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]}, shell);
    await until('offsets cleared after the drop', () => cdp.evaluate(shell, "![...document.querySelector('webui-browser-app').shadowRoot.querySelectorAll('.workspace-pill')].some(b => b.style.getPropertyValue('--reorder-x'))"));
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId'), fox.id, 'dropping does not select the dragged workspace');
    // The active (named) pill dragged to second place.
    // Aim the active pill's left edge just inside the second slot (it was grabbed at its centre).
    const secondX = await cdp.evaluate(shell, `(() => {const root = document.querySelector('webui-browser-app').shadowRoot;
      const second = root.querySelectorAll('.workspace-pill')[1].getBoundingClientRect(), fox = root.querySelector('.workspace-pill[data-workspace-id="${fox.id}"]').getBoundingClientRect();
      return second.x + 2 + fox.width / 2;})()`);
    await dragPill(fox.id, secondX, {shot:'workspace-reorder-dragging-active'});
    const expected2 = [garden.id, fox.id, ...expected.filter(id => id !== garden.id && id !== fox.id)];
    await until('active pill saved in second place', async () => JSON.stringify(await saved()) === JSON.stringify(expected2) && JSON.stringify(await pillOrder()) === JSON.stringify(expected2));
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId'), fox.id);
    await barShot('workspace-reorder-after');
    const ends = () => cdp.evaluate(shell, "(() => {const all = document.querySelector('webui-browser-app').shadowRoot.querySelectorAll('.workspace-pill'); return {left: all[0].getBoundingClientRect().left, right: all[all.length - 1].getBoundingClientRect().right};})()");
    // The wide active pill dragged past either end swaps with the narrow item there.
    await dragPill(fox.id, (await ends()).right + 30, {shot:'workspace-reorder-dragging-end'});
    const atEnd = [...expected2.filter(id => id !== fox.id), fox.id];
    await until('active pill saved last', async () => JSON.stringify(await saved()) === JSON.stringify(atEnd) && JSON.stringify(await pillOrder()) === JSON.stringify(atEnd));
    await barShot('workspace-reorder-at-end');
    await dragPill(fox.id, (await ends()).left - 30);
    const atStart = [fox.id, ...atEnd.filter(id => id !== fox.id)];
    await until('active pill saved first', async () => JSON.stringify(await saved()) === JSON.stringify(atStart) && JSON.stringify(await pillOrder()) === JSON.stringify(atStart));
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId'), fox.id);
    // Escape cancels: nothing moves or saves.
    await dragPill(garden.id, secondX + 60, {cancel:true});
    await until('cancelled drag settles back', () => cdp.evaluate(shell, "!document.querySelector('webui-browser-app').shadowRoot.querySelector('.workspace-pill.dragging')"));
    assert.deepEqual(await saved(), atStart); assert.deepEqual(await pillOrder(), atStart);
    // A plain click still switches workspace.
    await clickShell(`.workspace-pill[data-workspace-id="${garden.id}"]`);
    await until('click selects the workspace', async () => await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId') === garden.id);
    await resizeSidebar(224);
  });
  await check('long workspace lists scroll in a narrow sidebar', async()=>{
    await cdp.send('Page.bringToFront', {}, shell);
    await cdp.evaluate(shell, `(async () => {
      for (let i = 0; i < 20; i++) await hydra.workspaces.createWorkspace('Workspace ' + (i + 1));
      await hydra.workspaces.createWorkspace('A workspace with a very long name that should truncate gracefully');
    })()`);
    await resizeSidebar(200);
    await until('pills fit and the current one is in view', () => cdp.evaluate(shell, `(() => {
      const root = document.querySelector('webui-browser-app').shadowRoot;
      const pills = root.querySelector('.workspace-pills'), box = pills.getBoundingClientRect();
      const current = root.querySelector('.workspace-pill[aria-current="true"]').getBoundingClientRect();
      const add = root.querySelector('.workspace-add').getBoundingClientRect(), sidebar = root.querySelector('.sidebar').getBoundingClientRect();
      return pills.scrollWidth > pills.clientWidth && current.left >= box.left - 1 && current.right <= box.right + 1
        && add.right <= sidebar.right && sidebar.bottom === innerHeight;
    })()`));
    await screenshot('workspace-dropdown-narrow-long-list');
  });
  console.log(results.some(result=>result.skipped) ? 'Selected workspace smoke tests passed; exclusions are recorded in results.json.' : 'All workspace smoke tests passed.');
} catch(error) {
  console.error(error.stack);
  await screenshot('failure').catch(()=>{});
  if(cdp&&shell) await writeFile(path.join(logs,'state.json'),JSON.stringify(await cdp.evaluate(shell,'({state:window.hydra?.database?.snapshot(),native:window.hydra?.workspaces?.state(),body:document.body.innerText})').catch(error=>({error:String(error)})),null,2));
  process.exitCode=1;
} finally {await stop();server.close();events.end();browserLog.end();}
