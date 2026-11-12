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
const logs = path.join(repoRoot, '.logs', 'tab-lifecycle-' + stamp);
const profile = path.join(repoRoot, '.local/test-profiles', 'tab-lifecycle-' + stamp);
await mkdir(logs, {recursive:true}); await mkdir(profile, {recursive:true});
console.log('Artifacts:', logs);
const events = createWriteStream(path.join(logs, 'cdp.jsonl'));
const browserLog = createWriteStream(path.join(logs, 'browser.log'));
const server = http.createServer((req,res) => {
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('X-Frame-Options','DENY');
  res.end('<!doctype html><title>Same title</title><style>body{background:#e7efe7;font:24px system-ui;padding:48px}</style><h1>A live browser tab</h1><p>History and identity belong to Chromium.</p><input id="value"><script>window.created=Date.now()</script>');
});
await new Promise((resolve, reject) => {server.once('error', reject); server.listen(0,'127.0.0.1', resolve);});
const origin = `http://127.0.0.1:${server.address().port}`;
let child, cdp, shell;
const results=[];
async function check(name, action) {
  try { await action(); results.push({name, passed:true}); console.log('PASS',name); }
  catch(error) {results.push({name, passed:false, error:String(error.stack)});throw error;}
  finally {await writeFile(path.join(logs,'results.json'),JSON.stringify(results,null,2));}
}
async function start(urls = []) {
  await rm(path.join(profile,'DevToolsActivePort'),{force:true});
  child=spawn(browserBinary,[
    ...displayArgs,
    `--user-data-dir=${profile}`,'--remote-debugging-port=0','--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--no-first-run','--no-default-browser-check','--use-mock-keychain','--enable-logging=stderr',
    ...(!process.argv.includes('--packaged') ? ['--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',`--hydra-ui-dir=${path.join(repoRoot,'.local/ui-dev')}`]:[]),
    '--window-size=1280,850', ...urls,
  ],{stdio:['ignore','pipe','pipe']});
  child.on('error', error => console.error('Browser launch failed:', error.message));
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
  let forced = false;
  const kill=setTimeout(()=>{forced = true; child.kill('SIGKILL');},8000);
  await exited;clearTimeout(kill);cdp?.socket.close();
  assert.equal(forced, false, 'explicit Quit must exit without forced termination');
}
async function screenshot(name) {
  const {data}=await cdp.send('Page.captureScreenshot',{},shell);
  await writeFile(path.join(logs,name+'.png'),Buffer.from(data,'base64'));
}
async function state() {
  await cdp.evaluate(shell, 'hydra.workspaces.reconcile()');
  return cdp.evaluate(shell, '({saved:hydra.database.snapshot(), current:hydra.workspaces.state()})');
}
async function assertEmpty() {
  await until('zero native and saved tabs', async () => {
    const value = await state();
    return value.current.native.length === 0 && value.saved.tabs.length === 0 && value.current.selectedId === '';
  });
  assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').hasAttribute('hydra-empty')"), true);
}
async function clickTabClose(id) {
  const point = await cdp.evaluate(shell, `(() => {
    const button = document.querySelector('webui-browser-app').shadowRoot.querySelector('[data-tab-id="${id}"] .tab-close');
    button.scrollIntoView({block: 'nearest'});
    const r = button.getBoundingClientRect();
    return {x: r.x + r.width / 2, y: r.y + r.height / 2};
  })()`);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point}, shell);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...point}, shell);
  }
}
async function closeAll() {
  const ids = (await state()).saved.tabs.map(tab => tab.id);
  for (const id of ids) await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(id)})`);
  await assertEmpty();
}
try {
  await check('fresh launch is an empty workspace', async () => {
    await start();
    await assertEmpty();
  });
  await check('close buttons keep the window alive across empty and repopulated cycles', async () => {
    const timeOrigin = await cdp.evaluate(shell, 'performance.timeOrigin');
    for (let round = 0; round < 3; round++) {
      const ids = [];
      for (let i = 0; i < 8; i++) {
        ids.push((await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/close-')}+${round}+"-"+${i})`)).id);
      }
      const remaining = new Set(ids);
      // Exercise active and background closes, including while pages load.
      for (const index of [7, 0, 3, 6, 1, 2, 4, 5]) {
        await clickTabClose(ids[index]);
        remaining.delete(ids[index]);
        await until('clicked tab removed without closing other tabs', async () => {
          const value = await state();
          return value.current.native.length === remaining.size &&
            value.saved.tabs.length === remaining.size &&
            value.saved.tabs.every(tab => remaining.has(tab.id));
        });
        assert.equal(await cdp.evaluate(shell, 'performance.timeOrigin'), timeOrigin);
        if (round === 1 && index === 7) await screenshot('close-after-reopening');
      }
      await assertEmpty();
    }
  });
  await check('sidebar and native closes stay in their workspace and restore its previous tab', async () => {
    const home = (await state()).current.workspaceId;
    const first = await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/local-first')})`);
    const previous = await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/local-previous')})`);
    const other = await cdp.evaluate(shell, "hydra.workspaces.createWorkspace('Other workspace')");
    const foreign = await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/foreign')})`);
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(home)})`);
    const closing = await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/local-closing')})`);
    await cdp.evaluate(shell, `window.closeWorkspaces = [];
      window.observeCloseWorkspace = () => window.closeWorkspaces.push(hydra.workspaces.state().workspaceId);
      hydra.workspaces.changes.addEventListener('change', window.observeCloseWorkspace);`);
    const assertSelection = async id => {
      await until('workspace-local close selection', async () => {
        const value = await state();
        return value.current.workspaceId === home && value.current.selectedId === id;
      });
      // Subsequent events and polling must not adopt Chromium's foreign fallback.
      for (let i = 0; i < 2; i++) {
        const value = await state();
        assert.equal(value.current.workspaceId, home);
        assert.equal(value.current.selectedId, id);
        if (id) assert.equal(value.current.native.find(tab => tab.local && tab.active)?.id, id);
      }
      assert.ok((await cdp.evaluate(shell, 'window.closeWorkspaces')).every(id => id === home));
    };
    await clickTabClose(closing.id);
    await assertSelection(previous.id);
    await screenshot('workspace-close-previous-tab');
    const target = await until('previous page target', async () =>
      (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin + '/local-previous'));
    await cdp.send('Target.closeTarget', {targetId: target.targetId});
    await assertSelection(first.id);
    await clickTabClose(first.id);
    await assertSelection('');
    assert.equal(await cdp.evaluate(shell, "document.querySelector('webui-browser-app').hasAttribute('hydra-empty')"), true);
    assert.deepEqual((await state()).saved.tabs.map(tab => tab.id), [foreign.id]);
    await screenshot('workspace-close-empty');
    await cdp.evaluate(shell, 'hydra.workspaces.changes.removeEventListener("change", window.observeCloseWorkspace)');
    await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(foreign.id)})`);
    await cdp.evaluate(shell, `hydra.workspaces.removeWorkspace(${JSON.stringify(other.id)}, ${JSON.stringify(home)})`);
    await assertEmpty();
  });
  let workspaceId, expectedIds;
  await check('ordinary restart restores exactly the saved pages, including an intentional New Tab', async () => {
    workspaceId = (await state()).current.workspaceId;
    await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/saved')})`);
    await cdp.evaluate(shell, 'hydra.workspaces.createTab()');
    await until('both pages commit before quitting', async () => {
      const targets = (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page');
      if (targets.length !== 2) return false;
      for (const target of targets) {
        const page = await cdp.attach(target.targetId);
        if (!await cdp.evaluate(page, "document.readyState === 'complete' && location.href !== 'about:blank'")) return false;
      }
      return true;
    });
    expectedIds = (await state()).saved.tabs.map(tab => tab.id).sort();
    for (let restart = 0; restart < 2; restart++) {
      await stop(); await start();
      await until('restored identities', async () => {const value = await state(); return expectedIds.every(id => value.current.native.some(tab => tab.id === id));});
      const restored = await state();
      assert.deepEqual(restored.saved.tabs.map(tab => tab.id).sort(), expectedIds);
      assert.equal(restored.current.native.length, 2);
    }
    await screenshot('restored-tabs');
  });
  await check('explicit launch URL opens alongside restored pages', async () => {
    await stop(); await start([origin + '/explicit']);
    await until('explicit URL and restored pages', async () => (await state()).current.native.length === 3);
    const value = await state();
    assert.equal(value.saved.tabs.length, 3);
    assert.ok(value.saved.tabs.some(tab => tab.url === origin + '/explicit'));
    assert.ok(expectedIds.every(id => value.saved.tabs.some(tab => tab.id === id)));
  });
  await check('closing every tab keeps the same shell and workspace alive', async () => {
    const timeOrigin = await cdp.evaluate(shell, 'performance.timeOrigin');
    await closeAll();
    assert.equal((await state()).current.workspaceId, workspaceId);
    assert.equal(await cdp.evaluate(shell, 'performance.timeOrigin'), timeOrigin);
    await screenshot('last-tab-closed');
  });
  await check('empty workspace survives Quit and relaunch', async () => {
    await stop(); await start();
    await assertEmpty();
    assert.equal((await state()).current.workspaceId, workspaceId);
    await screenshot('empty-after-restart');
  });
  await check('New tab works after an empty restart and cancelled beforeunload keeps it', async () => {
    await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(origin + '/beforeunload')})`);
    const target = await until('page target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin + '/beforeunload'));
    const page = await cdp.attach(target.targetId);
    await cdp.send('Page.enable', {}, page);
    await cdp.evaluate(page, "window.onbeforeunload = event => {event.preventDefault(); event.returnValue = '';}", true);
    let dialogSeen = false;
    const onDialog = event => {
      const message = JSON.parse(event.data);
      if (message.sessionId === page && message.method === 'Page.javascriptDialogOpening') dialogSeen = true;
    };
    cdp.socket.addEventListener('message', onDialog);
    const id = (await state()).current.selectedId;
    const closing = cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(id)})`);
    try {
      await until('beforeunload prompt', () => dialogSeen);
      await cdp.send('Page.handleJavaScriptDialog', {accept: false}, page);
      await closing;
      const value = await state();
      assert.equal(value.current.selectedId, id);
      assert.deepEqual(value.saved.tabs.map(tab => tab.id), [id]);
    } finally {
      cdp.socket.removeEventListener('message', onDialog);
      await cdp.evaluate(page, 'window.onbeforeunload = null');
      await closing;
    }
    await screenshot('reopened-tab');
    // Close through Chromium rather than the shell controller (e.g. a shortcut).
    await cdp.send('Target.closeTarget', {targetId: target.targetId});
    await assertEmpty();
  });
  await check('canceling one subtab close retains it while the rest of its group closes', async () => {
    const group = await cdp.evaluate(shell, `(async () => {
      const parent = await hydra.workspaces.createTab(${JSON.stringify(origin + '/group-parent')});
      const child = await hydra.workspaces.createTab(${JSON.stringify(origin + '/group-unsaved')}, 'Unsaved child', parent.id);
      await hydra.workspaces.createTab(${JSON.stringify(origin + '/group-sibling')}, 'Sibling', parent.id);
      await hydra.workspaces.selectTab(child.id);
      return {parent: parent.id, child: child.id};
    })()`);
    const target = await until('unsaved subtab target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin + '/group-unsaved'));
    const page = await cdp.attach(target.targetId);
    await cdp.send('Page.enable', {}, page);
    await until('unsaved subtab ready', () => cdp.evaluate(page, "document.readyState === 'complete'"));
    await cdp.evaluate(page, "window.onbeforeunload = event => {event.preventDefault(); event.returnValue = '';}", true);
    let dialogSeen = false;
    const onDialog = event => {
      const message = JSON.parse(event.data);
      if (message.sessionId === page && message.method === 'Page.javascriptDialogOpening') dialogSeen = true;
    };
    cdp.socket.addEventListener('message', onDialog);
    const closing = cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(group.parent)})`);
    try {
      await until('subtab beforeunload prompt', () => dialogSeen);
      await cdp.send('Page.handleJavaScriptDialog', {accept: false}, page);
      await closing;
      await until('only canceled subtab remains', async () => {
        const tabs = (await state()).saved.tabs;
        return tabs.length === 1 && tabs[0].id === group.child && !tabs[0].parentTabId;
      });
      await screenshot('canceled-group-subtab');
    } finally {
      cdp.socket.removeEventListener('message', onDialog);
      await cdp.evaluate(page, 'window.onbeforeunload = null');
      await closing;
    }
    await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(group.child)})`);
    await assertEmpty();
  });
  await check('explicit window Close works with and without tabs', async () => {
    for (const empty of [false, true]) {
      const before = new Set((await cdp.send('Target.getTargets')).targetInfos.map(t => t.targetId));
      await cdp.send('Target.createTarget', {url: 'about:blank', newWindow: true});
      const target = await until('second shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => !before.has(t.targetId) && t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
      const other = await cdp.attach(target.targetId);
      await until('second shell ready', () => cdp.evaluate(other, "document.documentElement.dataset.hydraReady === 'true'"));
      if (empty) {
        await cdp.evaluate(other, '(async () => {for (const tab of hydra.database.snapshot().tabs) await hydra.workspaces.closeTab(tab.id);})()');
        await until('second window has no tabs', () => cdp.evaluate(other, 'hydra.tabs.list().length === 0'));
      }
      await cdp.evaluate(other, "import('/browser.mojom-webui.js').then(({browserProxyFactory}) => {setTimeout(() => browserProxyFactory.getInstance().handler.close(), 0);})");
      await until('explicit window close destroys shell', async () => !(await cdp.send('Target.getTargets')).targetInfos.some(t => t.targetId === target.targetId));
      assert.equal(await cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true'"), true);
    }
  });
  await check('explicit Quit works with zero tabs', stop);
  console.log('All tab lifecycle checks passed.');
} catch (error) {
  console.error(error.stack);
  await screenshot('failure').catch(() => {});
  await writeFile(path.join(logs, 'state.json'), JSON.stringify(await state().catch(error => ({error: String(error)})), null, 2));
  process.exitCode = 1;
} finally {await stop();server.close();events.end();browserLog.end();}
