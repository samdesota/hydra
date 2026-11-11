import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {repoRoot} from './paths.mjs';
import {CDP, until} from './cdp.mjs';
import {headless, displayArgs, browserBinary} from './test-browser.mjs';
import './ui.mjs';
const stamp = new Date().toISOString().replaceAll(':', '-');
const logs = path.join(repoRoot, '.logs', 'navigation-' + stamp);
const profile = path.join(repoRoot, '.local/test-profiles', 'navigation-' + stamp);
await mkdir(logs, {recursive:true}); await mkdir(profile, {recursive:true});
console.log('Artifacts:', logs);
const events = createWriteStream(path.join(logs, 'cdp.jsonl'));
const browserLog = createWriteStream(path.join(logs, 'browser.log'));
const server = http.createServer((req,res) => {
  if (req.url === '/redirect') { res.writeHead(302, {Location: '/destination'}); res.end(); return; }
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
  child=spawn(browserBinary,[
    ...displayArgs,
    `--user-data-dir=${profile}`,'--remote-debugging-port=0','--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--restore-last-session','--no-first-run','--no-default-browser-check','--use-mock-keychain','--enable-logging=stderr',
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
async function clickShell(selector) {
  const point = await cdp.evaluate(shell, `(() => {
    const element = document.querySelector('webui-browser-app').shadowRoot.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error('Control not found: ' + ${JSON.stringify(selector)});
    element.scrollIntoView({block:'nearest',inline:'nearest'});
    const r = element.getBoundingClientRect();
    if (!r.width || !r.height) throw new Error('Control is not visible');
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point}, shell);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'left', clickCount:1, ...point}, shell);
}
async function loaded(url) {
  const target = await until('target ' + url, async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url === url));
  const session = await cdp.attach(target.targetId);
  await until('loaded ' + url, () => cdp.evaluate(session, '!!window.created && document.readyState === "complete"'));
  return session;
}
try {
  await start();
  await check('address toolbar navigates, follows history and redirects, reloads, and preserves edits', async () => {
    const root = "document.querySelector('webui-browser-app').shadowRoot";
    const address = `${root}.querySelector('[aria-label="Address"]')`;
    const button = label => `${root}.querySelector('.navigation-bar [aria-label="${label}"]')`;
    const tab = await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/navigation')})`);
    const waitAddress = path => until('address ' + path, () => cdp.evaluate(shell, `${address}.title.startsWith(${JSON.stringify(origin + path + '\n')}) && ${address}.value === 'Same title'`));
    const enter = async text => {
      await clickShell('[aria-label="Address"]');
      await cdp.evaluate(shell, `${address}.select()`);
      await cdp.send('Input.insertText', {text}, shell);
      for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key:'Enter', code:'Enter', windowsVirtualKeyCode:13, text: type === 'keyDown' ? '\r' : ''}, shell);
    };
    await waitAddress('/navigation');
    await until('no forward history', () => cdp.evaluate(shell, `${button('Forward')}.disabled`));
    await clickShell('[aria-label="Address"]');
    await cdp.send('Input.insertText', {text:'javascript:alert(1)'}, shell);
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('.address-suggestions:popover-open [role=option]')?.textContent.includes('Search Google')`), true);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().native.find(t=>t.local&&t.active).url'), origin + '/navigation');
    await enter(origin + '/redirect');
    await waitAddress('/destination');
    assert.equal(await cdp.evaluate(shell, `!!${root}.querySelector('.error')`), false);
    await until('back enabled', () => cdp.evaluate(shell, `!${button('Back')}.disabled`));
    await screenshot('navigation-toolbar');
    await clickShell('.navigation-bar [aria-label="Back"]');
    await waitAddress('/navigation');
    await until('forward enabled', () => cdp.evaluate(shell, `!${button('Forward')}.disabled`));
    await screenshot('navigation-back');
    await clickShell('.navigation-bar [aria-label="Forward"]');
    await waitAddress('/destination');
    const page = await loaded(origin + '/destination');
    const before = await cdp.evaluate(page, 'window.created');
    await clickShell('.navigation-bar [aria-label="Reload"]');
    await until('document reloaded', async () => (await cdp.evaluate(page, 'window.created')) > before);
    await clickShell('[aria-label="Address"]');
    await cdp.send('Input.insertText', {text:'unfinished.example/path'}, shell);
    await cdp.evaluate(shell, 'hydra.workspaces.reconcile()');
    assert.equal(await cdp.evaluate(shell, `${address}.value`), 'unfinished.example/path');
    await screenshot('navigation-editing');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, shell);
    await waitAddress('/destination');
    const other = await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/other')})`);
    await waitAddress('/other');
    await until('new tab has no back history', () => cdp.evaluate(shell, `${button('Back')}.disabled`));
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(tab.id)})`);
    await waitAddress('/destination');
    await cdp.send('Emulation.setDeviceMetricsOverride', {width:720, height:600, deviceScaleFactor:1, mobile:false}, shell);
    assert.equal(await cdp.evaluate(shell, `${address}.getBoundingClientRect().right <= 720 && ${address}.getBoundingClientRect().width > 100`), true);
    await screenshot('navigation-narrow');
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, shell);
    await cdp.evaluate(shell, `${root}.host.setAttribute('fullscreen-mode', 'tab')`);
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${root}.querySelector('#hydra-shell')).visibility`), 'hidden');
    await screenshot('navigation-fullscreen');
    await cdp.evaluate(shell, `${root}.host.removeAttribute('fullscreen-mode')`);
    await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(other.id)})`);
    await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(tab.id)})`);
  });
  console.log('All navigation smoke tests passed.');
} catch (error) {
  console.error(error.stack);
  await screenshot('failure').catch(() => {});
  process.exitCode = 1;
} finally { await stop(); server.close(); events.end(); browserLog.end(); }
