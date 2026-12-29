// End-to-end checks against the actual macOS Chromium app, never a mock shell.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {root, repoRoot} from './paths.mjs';
import {CDP, until} from './cdp.mjs';
import {headless, displayArgs, spawnBrowser} from './test-browser.mjs';

// --release checks a distribution build as Finder would launch it: no feature
// flags, and development switches that must have no effect.
const release = process.argv.includes('--release');
if (release && !process.env.HYDRA_TEST_BINARY) throw new Error('--release needs HYDRA_TEST_BINARY: the packaged Hydra.app executable.');
const development = !release && !process.argv.includes('--packaged');
const skipNativeFocus = process.argv.includes('--skip-native-focus');
const skipExtensionUi = skipNativeFocus;
if (development) await import('./ui.mjs');
// The process ID keeps runs started together from sharing a profile.
const stamp = `${new Date().toISOString().replaceAll(':', '-')}-${process.pid}`;
const logs = path.join(repoRoot, '.logs', 'smoke-' + stamp);
const profile = path.join(repoRoot, '.local', 'test-profiles', stamp);
await mkdir(logs, {recursive: true});
await mkdir(profile, {recursive: true});
const uiResources = path.join(logs, 'ui');
if (development) await cp(path.join(repoRoot, '.local/ui-dev'), uiResources, {recursive: true});
const events = createWriteStream(path.join(logs, 'cdp.jsonl'));
const output = createWriteStream(path.join(logs, 'browser.log'));
const results = [];
console.log('Smoke-test artifacts:', logs);

const server = http.createServer((request, response) => {
  events.write(JSON.stringify({time: Date.now(), event: 'fixture-request', url: request.url}) + '\n');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8">
    <title>Hydra test ${request.url === '/second' ? 'second' : 'first'}</title>
    <body style="background:#d9ece4;font:20px system-ui;padding:36px">
    <h1>Live embedded page</h1><label>Type here <input id="input"></label>
    <button id="click">Count clicks</button><p id="count">0</p>
    <script>let clicks=0;document.querySelector('#click').onclick=()=>{
      document.querySelector('#count').textContent=++clicks;};
    window.probe={created:Date.now(),ticks:0};setInterval(()=>probe.ticks++,100);
    probe.composition=[];for(const type of ['compositionstart','compositionupdate','compositionend']){
      document.querySelector('#input').addEventListener(type,event=>probe.composition.push(event.type));}
    </script></body></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const extension = path.join(root, 'tests/extension');
const disabledFeatures = [
  ...(development ? ['WebUIInProcessResourceLoading', 'WebUIInProcessResourceLoadingV2'] : []),
  // Chromium denies fullscreen to an unfocused view. A headless window never
  // takes focus, so tab fullscreen would always be refused there.
  ...(headless ? ['SuppressFullscreenFromUnfocusedView'] : []),
];
const child = spawnBrowser([
  ...displayArgs,
  `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  ...(release ? [`--hydra-ui-dir=${logs}/ignored/ui`, `--hydra-agent-runtime=${logs}/ignored/agents`] :
    ['--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl']),
  ...(disabledFeatures.length ? ['--disable-features=' + disabledFeatures.join(',')] : []),
  ...(development ? [`--hydra-ui-dir=${uiResources}`] : []),
  `--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
  '--enable-logging=stderr', '--no-first-run', '--no-default-browser-check',
  // Match Chromium's test launcher: isolated tests must not wait on a
  // macOS Keychain access prompt. Normal Hydra profiles use the real Keychain.
  '--use-mock-keychain',
  `--log-net-log=${path.join(logs, 'netlog.json')}`,
  '--window-size=1200,850', 'about:blank',
], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(output, {end: false});
child.stderr.pipe(output, {end: false});
let launchError;
child.on('error', error => { launchError = error; });
let cdp;
let shell;
let page;

function activateTestApplication() {
  if (headless || skipNativeFocus) return;
  // A CLI-launched macOS app can have a visible window without being the
  // active application. Activate only this test process before focus checks.
  const result = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
    `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${child.pid}).activateWithOptions(3);`],
    {encoding: 'utf8'});
  events.write(JSON.stringify({time: Date.now(), event: 'activate-test-app', result: result.trim()}) + '\n');
}

async function check(name, action) {
  const start = Date.now();
  try {
    await action();
    results.push({name, passed: true, ms: Date.now() - start});
    console.log('PASS', name);
  } catch (error) {
    results.push({name, passed: false, ms: Date.now() - start, error: error.stack});
    throw error;
  } finally {
    await writeFile(path.join(logs, 'results.json'), JSON.stringify(results, null, 2));
  }
}

async function target(match) {
  return until('target', async () => {
    const {targetInfos} = await cdp.send('Target.getTargets');
    return targetInfos.find(info => info.type !== 'tab' && match(info));
  });
}

async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {}, shell);
  await writeFile(path.join(logs, name + '.png'), Buffer.from(data, 'base64'));
}

try {
  await check('browser and JavaScript shell start', async () => {
    const activePort = await until('debugging port', async () => {
      if (launchError) throw launchError;
      return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');
    }, 300000);
    const [port, endpoint] = activePort.trim().split('\n');
    cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
    const info = await target(info => info.url.startsWith('chrome://webui-browser'));
    shell = await cdp.attach(info.targetId);
    await until('Hydra API', () => cdp.evaluate(shell, "!!window.hydra && document.documentElement.dataset.hydraReady === 'true'"));
    assert.equal(await cdp.evaluate(shell, 'hydra.version'), 1);
    if (!headless && !skipNativeFocus) {
      activateTestApplication();
      const workerInfo = await target(info => info.type === 'service_worker' && info.url.endsWith('/worker.js'));
      const worker = await cdp.attach(workerInfo.targetId);
      await cdp.evaluate(worker, `(async () => {
        const [window] = await chrome.windows.getAll({windowTypes: ['normal']});
        if (!window) throw new Error('Test browser window is missing');
        await chrome.windows.update(window.id, {focused: true});
      })()`);
    }
  });

  if (release) await check('Sparkle loads, and stays off for a custom profile folder', async () => {
    const state = await cdp.evaluate(shell, "import('chrome://resources/js/cr.js').then(cr => cr.sendWithPromise('hydraUpdaterState'))");
    assert.deepEqual([state.supported, state.active], [true, false]);
  });

  if (release) await check('bundled agent worker starts without the repository', async () => {
    const reply = await cdp.evaluate(shell, `import('chrome://resources/js/cr.js').then(({sendWithPromise}) =>
      sendWithPromise('hydraAgentRequest', JSON.stringify({path: '/modules'}))).then(JSON.parse)`);
    assert.equal(reply.error, undefined);
    assert.deepEqual(reply.result, {registry: {repo: 'https://github.com/samdesota/hydra', path: 'modules', branch: 'main'}, root: null,
      remote: {commit: null, checkedAt: null, refreshing: false}, modules: []});
    const accounts = await cdp.evaluate(shell, `import('chrome://resources/js/cr.js').then(({sendWithPromise}) =>
      sendWithPromise('hydraAgentRequest', JSON.stringify({path: '/accounts'}))).then(JSON.parse)`);
    assert.equal(accounts.result.available, false);
    assert.equal(await cdp.evaluate(shell,
      "!!document.querySelector('webui-browser-app').shadowRoot.querySelector('.factory-capture-widget')"), false);
  });

  let first;
  let second;
  let pageTarget;
  let created;
  await check('create and navigate a real browser tab', async () => {
    first = await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(origin + '/first')})`);
    const info = await target(info => info.url === origin + '/first');
    pageTarget = info.targetId;
    page = await cdp.attach(info.targetId);
    await cdp.send('Network.enable', {}, page);
    await cdp.send('Page.enable', {}, page);
    await until('page loaded', () => cdp.evaluate(page, '!!window.probe'), 60000);
    created = await cdp.evaluate(page, 'probe.created');
    assert.equal(await cdp.evaluate(page, 'typeof window.hydra'), 'undefined');
    assert.equal(await cdp.evaluate(page, 'window.top === window.self'), true);
  });

  await check('extension content script, messaging, storage and tab identity', async () => {
    const probe = await until('extension content script', () => cdp.evaluate(page,
      'document.documentElement.dataset.hydraExtension'));
    const result = JSON.parse(probe);
    assert.equal(result.installed, true);
    assert.equal(result.shellAccessible, false);
    assert.equal(typeof result.tabId, 'number');
    assert.equal(typeof result.windowId, 'number');
  });

  await check('extension request-blocking rules apply to embedded tabs', async () => {
    const blocked = await cdp.evaluate(page,
      "fetch('/hydra-blocked').then(()=>false).catch(()=>true)");
    assert.equal(blocked, true);
    const allowed = await cdp.evaluate(page, "fetch('/allowed').then(response=>response.ok)");
    assert.equal(allowed, true);
  });

  let popupInfo;
  let popup;
  if (!skipExtensionUi) {
    await check('extension action popup', async () => {
      activateTestApplication();
      const workerInfo = await target(info => info.type === 'service_worker' && info.url.endsWith('/worker.js'));
      const worker = await cdp.attach(workerInfo.targetId);
      await cdp.evaluate(worker, `(async () => {
        const [window] = await chrome.windows.getAll({windowTypes: ['normal']});
        if (!window) throw new Error('Test browser window is missing');
        await chrome.windows.update(window.id, {focused: true});
        const deadline = Date.now() + 5000;
        while (!(await chrome.windows.get(window.id)).focused) {
          if (Date.now() > deadline) throw new Error('Native test window did not become active');
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        await chrome.action.openPopup({windowId: window.id});
      })()`, true);
      popupInfo = await target(info => info.url.endsWith('/popup.html'));
      popup = await cdp.attach(popupInfo.targetId);
      assert.equal(await cdp.evaluate(popup, "document.querySelector('h1').textContent"), 'Extension popup works');
    });

  } else {
    const reason = '--skip-native-focus requested';
    results.push({name: 'extension action popup', skipped: true, reason});
    console.log('SKIP extension action popup:', reason);
    await writeFile(path.join(logs, 'results.json'), JSON.stringify(results, null, 2));
  }

  await check('extension side panel', async () => {
    if (!popup) {
      // The extension page can open its side panel even when a macOS system
      // dialog prevents activation of the native popup window.
      const workerInfo = await target(info => info.type === 'service_worker' && info.url.endsWith('/worker.js'));
      const url = workerInfo.url.replace('/worker.js', '/popup.html');
      await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(url)})`);
      popupInfo = await target(info => info.url === url);
      popup = await cdp.attach(popupInfo.targetId);
      await until('extension page loaded', () => cdp.evaluate(popup, "!!document.querySelector('#panel')"));
    }
    await cdp.evaluate(popup, "document.querySelector('#panel').click()", true);
    const panelInfo = await target(info => info.url.endsWith('/panel.html'));
    const panel = await cdp.attach(panelInfo.targetId);
    await until('extension side panel', () => cdp.evaluate(panel, "!!document.querySelector('#probe-panel')"));
    await screenshot('extension-side-panel');
    await cdp.evaluate(shell, "document.querySelector('webui-browser-app').shadowRoot.querySelector('side-panel').close()");
    await cdp.send('Target.closeTarget', {targetId: popupInfo.targetId}).catch(() => {});
  });

  await check('HTML menu renders and receives input above a web surface', async () => {
    let point;
    for (const selector of ['[aria-label="New workspace"]']) {
      point = await cdp.evaluate(shell, `(() => {
        const button = document.querySelector('webui-browser-app').shadowRoot.querySelector(${JSON.stringify(selector)});
        const r = button.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
      })()`);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...point}, shell);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...point}, shell);
    }
    assert.equal(await cdp.evaluate(shell,
      "document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu').open"), true);
    await screenshot('menu-over-web-page');
    const ax = await cdp.send('Accessibility.getFullAXTree', {}, shell);
    assert.ok(ax.nodes.some(node => node.role?.value === 'dialog' && node.name?.value === 'New workspace'));
    const overlayPoint = await cdp.evaluate(shell, `(() => {
      const menu=document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu');
      const r=menu.querySelector('button[type="button"]').getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...overlayPoint}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...overlayPoint}, shell);
    await until('overlay received click', () => cdp.evaluate(shell,
      "!document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu').open"));
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...point}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...point}, shell);
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
    await until('menu dismissed', () => cdp.evaluate(shell,
      "!document.querySelector('webui-browser-app').shadowRoot.querySelector('#hydra-menu').open"));
  });

  await check('two tabs remain live in split panes', async () => {
    second = await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(origin + '/second')})`);
    await cdp.evaluate(shell, `hydra.layout.split(${JSON.stringify(first.id)},${JSON.stringify(second.id)})`);
    await until('two visible surfaces', () => cdp.evaluate(shell,
      `[${JSON.stringify(first.id)},${JSON.stringify(second.id)}].every(id => {
        const view=hydra.tabs.surface(id);return view && getComputedStyle(view).visibility==='visible' && view.clientWidth>200;
      })`));
    assert.equal(await cdp.evaluate(page, 'document.visibilityState'), 'visible');
    assert.equal(await cdp.evaluate(page, 'probe.created'), created);
    const other = await target(info => info.url === origin + '/second');
    const otherPage = await cdp.attach(other.targetId);
    await until('second page loaded', () => cdp.evaluate(otherPage, '!!window.probe'));
    assert.equal(await cdp.evaluate(otherPage, 'document.visibilityState'), 'visible');
    const ticks = await cdp.evaluate(page, 'probe.ticks');
    await until('inactive pane remains live', async () => await cdp.evaluate(page, 'probe.ticks') > ticks);
    await screenshot('split-panes');
  });

  await check('clicking a split pane changes the native active tab', async () => {
    const view = await cdp.evaluate(shell,
      `hydra.tabs.surface(${JSON.stringify(first.id)}).getBoundingClientRect().toJSON()`);
    const input = await cdp.evaluate(page, "document.querySelector('#input').getBoundingClientRect().toJSON()");
    const point = {x: view.x + input.x + input.width / 2, y: view.y + input.y + input.height / 2};
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...point}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...point}, shell);
    await until('native active tab changed', () => cdp.evaluate(shell,
      `hydra.tabs.list().find(tab=>tab.id===${JSON.stringify(first.id)}).isActive`));
    const other = await target(info => info.url === origin + '/second');
    const otherPage = await cdp.attach(other.targetId);
    assert.equal(await cdp.evaluate(otherPage, 'document.visibilityState'), 'visible');
  });

  await check('keyboard input reaches the embedded page', async () => {
    await cdp.evaluate(shell, `hydra.tabs.activate(${JSON.stringify(first.id)})`);
    await cdp.evaluate(page, "document.querySelector('#input').focus()");
    await cdp.send('Input.insertText', {text: 'Hydra input ✓'}, shell);
    assert.equal(await cdp.evaluate(page, "document.querySelector('#input').value"), 'Hydra input ✓');
  });

  await check('IME composition reaches the embedded page', async () => {
    await cdp.send('Input.imeSetComposition', {text: '日本', selectionStart: 2, selectionEnd: 2}, shell);
    await cdp.send('Input.insertText', {text: '日本語'}, shell);
    assert.equal(await cdp.evaluate(page, "document.querySelector('#input').value"), 'Hydra input ✓日本語');
    const composition = await cdp.evaluate(page, 'probe.composition');
    assert.ok(composition.includes('compositionstart'));
    assert.ok(composition.includes('compositionend'));
  });

  await check('minimal shell omits the URL bar', async () => {
    assert.equal(await cdp.evaluate(shell,
      "document.querySelector('webui-browser-app').shadowRoot.querySelector('#address').getBoundingClientRect().width"), 0);
  });

  await check('extension keyboard command uses Chromium command dispatch', async () => {
    const info = await target(info => info.type === 'service_worker' && info.url.endsWith('/worker.js'));
    const worker = await cdp.attach(info.targetId);
    await cdp.evaluate(worker, "chrome.storage.local.remove('command')");
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: 'Y', code: 'KeyY', modifiers: 12, windowsVirtualKeyCode: 89,
      nativeVirtualKeyCode: 16, text: 'Y', unmodifiedText: 'y',
    }, shell);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Y', code: 'KeyY', modifiers: 12, windowsVirtualKeyCode: 89,
      nativeVirtualKeyCode: 16, text: 'Y', unmodifiedText: 'y',
    }, shell);
    await until('extension keyboard command', () => cdp.evaluate(worker,
      "chrome.storage.local.get('command').then(state=>state.command==='probe-command')"));
  });

  await check('resizing updates embedded-surface bounds', async () => {
    const {windowId} = await cdp.send('Browser.getWindowForTarget', {targetId: pageTarget});
    const width = await cdp.evaluate(shell, 'innerWidth');
    await cdp.send('Browser.setWindowBounds', {windowId, bounds: {width: 1000, height: 760}});
    await until('window resize', () => cdp.evaluate(shell, `innerWidth < ${width}`));
    const boxes = await cdp.evaluate(shell, `hydra.layout.state().panes.map(id=>{
      const r=hydra.tabs.surface(id).getBoundingClientRect();return {left:r.left,right:r.right,width:r.width};
    })`);
    assert.equal(boxes.length, 2);
    assert.ok(Math.abs(boxes[0].right - boxes[1].left) < 2);
    assert.ok(boxes.every(box => box.width > 200));
    await until('child viewport resized', async () =>
      Math.abs(await cdp.evaluate(page, 'innerWidth') - boxes[0].width) < 2);
  });

  await check('tab fullscreen enters and exits', async () => {
    await cdp.evaluate(shell, 'hydra.layout.single()');
    await cdp.evaluate(page, 'document.documentElement.requestFullscreen()', true);
    await until('tab fullscreen', () => cdp.evaluate(shell,
      "document.querySelector('webui-browser-app').getAttribute('fullscreen-mode') === 'tab'"));
    await cdp.evaluate(page, 'document.exitFullscreen()');
    await until('fullscreen exit', () => cdp.evaluate(shell,
      "document.querySelector('webui-browser-app').getAttribute('fullscreen-mode') !== 'tab'"));
  });

  await check('shell reload preserves tab state and reconnects surfaces', async () => {
    const before = await cdp.evaluate(shell, 'performance.timeOrigin');
    const resource = path.join(uiResources, 'api.js');
    const original = development ? await readFile(resource, 'utf8') : null;
    try {
      if (development) {
        await writeFile(resource, original + `\nglobalThis.__hydraResourceProbe=${JSON.stringify(stamp)};\n`);
      }
      const reloadStart = performance.now();
      await cdp.send('Page.reload', {}, shell);
      await until('shell reconnected', () => cdp.evaluate(shell,
        `!!window.hydra && performance.timeOrigin !== ${before}`));
      if (development) {
        assert.equal(await cdp.evaluate(shell, 'globalThis.__hydraResourceProbe'), stamp);
      }
      await writeFile(path.join(logs, 'ui-reload-timing.json'), JSON.stringify({
        development, reload_ms: Math.round(performance.now() - reloadStart),
      }, null, 2));
    } finally {
      if (original !== null) await writeFile(resource, original);
    }
    await until('tab reattached', () => cdp.evaluate(shell,
      `!!hydra.tabs.surface(${JSON.stringify(first.id)})?.guestId`));
    assert.equal(await cdp.evaluate(page, 'probe.created'), created);
    assert.equal(await cdp.evaluate(page, "document.querySelector('#input').value"), 'Hydra input ✓日本語');
  });

  await check('close tabs through native tab service', async () => {
    await cdp.evaluate(shell, `hydra.tabs.close(${JSON.stringify(second.id)})`);
    assert.equal(await cdp.evaluate(shell,
      `hydra.tabs.list().some(tab=>tab.id===${JSON.stringify(second.id)})`), false);
  });

  await check('shell renderer crash recovers while tabs survive', async () => {
    // Page.crash deliberately never returns successfully. Recovery should
    // create a fresh shell execution context in the same WebContents.
    const before = await cdp.evaluate(shell, 'performance.timeOrigin');
    const crash = cdp.send('Page.crash', {}, shell).catch(() => {});
    await until('recovered shell', () => cdp.evaluate(shell,
      `!!window.hydra && performance.timeOrigin !== ${before}`), 30000);
    assert.equal(await cdp.evaluate(page, 'probe.created'), created);
    await screenshot('recovered-shell');
    await crash;
  });
  await check('surviving tab navigates with history after shell recovery', async () => {
    const sameSite = origin + '/recovered';
    const crossSite = origin.replace('127.0.0.1', 'localhost') + '/recovered';
    const committed = url => until('recovered tab navigation', () => cdp.evaluate(page,
      `location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`));
    for (const url of [sameSite, crossSite]) {
      await cdp.evaluate(shell,
        `hydra.tabs.navigate(${JSON.stringify(first.id)}, ${JSON.stringify(url)})`);
      await committed(url);
    }
    await cdp.evaluate(shell, `hydra.tabs.back(${JSON.stringify(first.id)})`);
    await committed(sameSite);
    await cdp.evaluate(shell, `hydra.tabs.forward(${JSON.stringify(first.id)})`);
    await committed(crossSite);
    assert.equal(await cdp.evaluate(shell,
      `hydra.tabs.list().some(tab => tab.id === ${JSON.stringify(first.id)})`), true);
    assert.equal((await cdp.send('Target.getTargetInfo', {targetId: pageTarget})).targetInfo.url, crossSite);
  });
  console.log(skipExtensionUi ? 'Selected smoke tests passed; exclusions are recorded in results.json.' : 'All smoke tests passed.');
} catch (error) {
  console.error(error.stack);
  if (cdp) {
    if (page) await writeFile(path.join(logs, 'page-state.json'), JSON.stringify(
      await cdp.evaluate(page, `({url:location.href,ready:document.readyState,
        visibility:document.visibilityState,html:document.documentElement.outerHTML,
        timing:performance.getEntriesByType('navigation').map(item=>item.toJSON())})`)
        .catch(error => ({error: error.message})), null, 2));
    await writeFile(path.join(logs, 'targets.json'),
      JSON.stringify(await cdp.send('Target.getTargets').catch(() => ({})), null, 2));
    if (shell) await screenshot('failure').catch(() => {});
  }
  process.exitCode = 1;
  if (process.argv.includes('--pause-on-failure') && child.exitCode === null && child.signalCode === null) {
    console.log('Paused on failure for inspection. Close the test browser to finish.');
    await new Promise(resolve => child.once('close', resolve));
  }
} finally {
  if (cdp) await cdp.send('Browser.close').catch(() => {});
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    await new Promise(resolve => {
      const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
      child.once('close', () => { clearTimeout(timeout); resolve(); });
      child.kill('SIGTERM');
    });
  }
  cdp?.socket.close();
  server.close();
  events.end();
  output.end();
}
