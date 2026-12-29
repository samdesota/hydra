import {checkFullscreen} from './whiteboard-fullscreen-check.mjs';
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, headless, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';
import {createServer} from 'node:http';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-browser-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
let child, exited, cdp, shell;
let launches = 0;
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('X-Frame-Options', 'DENY');
  res.end(`<title>Browser fixture</title><style>body{font:18px system-ui;margin:32px;background:#f6f4ef;color:#253545}h1{font-weight:500}section{height:1400px}input{padding:8px}</style><h1>${req.url === '/second' ? 'Second page' : 'Research notes'}</h1><p>A real browser, right on your whiteboard.</p><input aria-label="Page input" placeholder="Keep a note here"><p><a href="/second">Next page</a></p><section>Scroll to explore</section><p>Bottom of page</p>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const results = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    // Headless windows never take focus; Chromium denies fullscreen to unfocused views.
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2' +
      (headless ? ',SuppressFullscreenFromUnfocusedView' : ''),
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--restore-last-session',
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,950', ...(launches++ === 0 ? ['about:blank'] : [])], {stdio: ['ignore', 'pipe', 'pipe']});
  let launchError;
  child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 120000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type !== 'tab' && target.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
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
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
}
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
async function point(selector) {
  return cdp.evaluate(shell, `(() => {const node = ${element(selector)}; if (!node) throw new Error('Missing control'); const r = node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
}
async function click(selector) {
  const p = await point(selector);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...p}, shell);
}
async function fill(selector, text) {
  await click(selector);
  await cdp.evaluate(shell, `${element(selector)}.select()`);
  await cdp.send('Input.insertText', {text}, shell);
}
async function drag(selector, dx, dy, cancel = false) {
  const p = await point(selector);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...p}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: p.x + dx, y: p.y + dy}, shell);
  if (cancel) await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: p.x + dx, y: p.y + dy}, shell);
}
async function saved() {await until('saved', () => cdp.evaluate(shell, `${element('.wb')}?.dataset.saveState === 'Saved locally'`));}
let fixtureBoardId;
async function board() {
  // Repository row order can change when the viewport test creates a second board.
  const value = await cdp.evaluate(shell, fixtureBoardId
    ? `hydra.whiteboards.snapshot().find(board => board.id === ${JSON.stringify(fixtureBoardId)})` : 'hydra.whiteboards.snapshot()[0]');
  fixtureBoardId ||= value?.id;
  return value;
}
async function viewportState() {
  return cdp.evaluate(shell, `(() => {
    const card=${element('.wb-card')}, r=card?.getBoundingClientRect();
    return {transform:${element('.wb-world')}.style.transform, zoom:${element('[aria-label="Reset view"]')}.textContent,
      card:r ? {x:r.x,y:r.y,width:r.width,height:r.height} : null};
  })()`);
}
const evaluate = code => cdp.evaluate(shell, code);
async function key(key, code) {for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code: key, windowsVirtualKeyCode: code, text: key === 'Enter' && type === 'keyDown' ? '\r' : ''}, shell);}
try {
  await start();
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  // The sidebar control can render before the shell handles it; retry until the popup opens.
  await until('new-tab popup ready', async () => {
    if (await evaluate(`!!${element('.new-tab-popup')}?.open`)) return true;
    await click('.new-tab');
    await evaluate('new Promise(resolve => setTimeout(resolve, 250))');
    return evaluate(`!!${element('.new-tab-popup')}?.open`);
  });
  await key('Enter', 13);
  await until('whiteboard', () => evaluate(`!!${element('.wb')}`));
  await check('new panes preview and place at a default size centered on the pointer', async () => {
    const mouse = (type, p, button = 'left', buttons = 0) => cdp.send('Input.dispatchMouseEvent', {type, button: type === 'mouseMoved' && !buttons ? 'none' : button, buttons, clickCount: 1, ...p}, shell);
    const near = (actual, expected, label) => {for (const name of Object.keys(expected)) assert.ok(Math.abs(actual[name] - expected[name]) < 1.5, `${label}: ${name} is ${actual[name]}, expected ${expected[name]}`);};
    const box = selector => evaluate(`(() => {const r=${element(selector)}.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height};})()`);
    const arm = async (label, p) => {
      await mouse('mousePressed', p, 'right'); await mouse('mouseReleased', p, 'right');
      await until('menu', () => evaluate(`${element('.wb-context-menu')}.matches(':popover-open')`));
      const item = await evaluate(`(() => {const r=[...${element('.wb-context-menu')}.querySelectorAll('button')].find(button => button.textContent === ${JSON.stringify(label)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
      await mouse('mouseMoved', item); await mouse('mousePressed', item); await mouse('mouseReleased', item);
      await until('placement preview', () => evaluate(`!!${element('.wb-placement')}`));
      return item;
    };
    // The card must land exactly where the preview was.
    const placed = async (kind, preview) => {
      await until('placed', async () => (await board()).cards.length === 1); await saved();
      const card = (await board()).cards[0]; assert.equal(card.kind, kind);
      near(await box(`[data-card-id="${card.id}"]`), preview, 'placed card');
      assert.equal(await evaluate(`!!${element('.wb-placement')}`), false);
      return card;
    };
    const remove = async card => {
      await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'removeCard',id:${JSON.stringify((await board()).id)},cardId:${JSON.stringify(card.id)}})`);
      await until('removed', () => evaluate(`!${element('.wb-card')}`));
    };
    const middle = await point('.wb-viewport');
    for (const [label, kind] of [['New conversation', 'conversation'], ['New Web Pane', 'browser']]) {
      const item = await arm(label, middle);
      near(await box('.wb-placement'), {...item, width: 520, height: 576}, 'preview before moving');
      const p = {x: middle.x + 40, y: middle.y - 20};
      await mouse('mouseMoved', p);
      const preview = {...p, width: 520, height: 576};
      near(await box('.wb-placement'), preview, 'hover preview'); await screenshot(`placement-hover-${kind}`);
      // A slight wobble is still a click.
      await mouse('mousePressed', p, 'left', 1); await mouse('mouseMoved', {x: p.x + 2, y: p.y + 2}, 'left', 1); await mouse('mouseReleased', {x: p.x + 2, y: p.y + 2});
      const card = await placed(kind, preview);
      assert.equal(card.width, 520); assert.equal(card.height, 576);
      await screenshot(`placement-clicked-${kind}`); await remove(card);

      await arm(label, middle); await mouse('mouseMoved', p); await mouse('mousePressed', p, 'left', 1);
      for (const [dx, dy] of [[-200, -150], [200, -150], [-200, 150], [300, 200]]) {
        await mouse('mouseMoved', {x: p.x + dx, y: p.y + dy}, 'left', 1);
        near(await box('.wb-placement'), {...p, width: Math.abs(dx) * 2, height: Math.abs(dy) * 2}, 'drag preview');
      }
      await screenshot(`placement-drag-${kind}`);
      await mouse('mouseReleased', {x: p.x + 300, y: p.y + 200});
      await remove(await placed(kind, {...p, width: 600, height: 400}));

      await arm(label, middle); await mouse('mousePressed', p, 'left', 1); await mouse('mouseMoved', {x: p.x + 200, y: p.y + 150}, 'left', 1);
      await key('Escape', 27); await mouse('mouseReleased', p);
      assert.equal(await evaluate(`!!${element('.wb-placement')}`), false); assert.equal((await board()).cards.length, 0);
    }
    // Panning a zoomed board keeps the preview under the pointer; Enter places it there.
    await click('[aria-label="Zoom out"]');
    await arm('New Web Pane', middle); await mouse('mouseMoved', middle);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseWheel', modifiers: 4, ...middle, deltaX: 30, deltaY: 50}, shell);
    const scale = await evaluate(`new DOMMatrix(getComputedStyle(${element('.wb-world')}).transform).a`);
    assert.ok(scale < 1);
    const zoomed = {...middle, width: 520 * scale, height: 576 * scale};
    near(await box('.wb-placement'), zoomed, 'zoomed preview'); await screenshot('placement-hover-zoomed');
    await key('Enter', 13); await remove(await placed('browser', zoomed));
    await click('[aria-label="Reset view"]');
  });
  await check('create browser from board menu', async () => {
    const edge = await evaluate(`({x:innerWidth-8,y:innerHeight-45})`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'right', clickCount:1, ...edge}, shell);
    await until('edge menu', () => evaluate(`${element('.wb-context-menu')}.matches(':popover-open')`));
    assert.equal(await evaluate(`${element('.wb-context-menu')}.getBoundingClientRect().bottom <= innerHeight`), true);
    await key('Escape', 27);
    const p = await point('.wb-viewport');
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'right', clickCount:1, ...p}, shell);
    await until('menu', () => evaluate(`${element('.wb-context-menu')}.matches(':popover-open')`));
    await evaluate(`[...${element('.wb-context-menu')}.querySelectorAll('button')].find(button => button.textContent === 'New Web Pane').click()`);
    await key('Enter', 13);
    await until('surface', () => evaluate(`!!${element('.wb-browser-surface cr-tab-webview')}`));
    await saved();
    assert.equal((await board()).cards[0].kind, 'browser');
    await drag('.wb-browser-drag', -200, -52); await saved();
  });
  await check('navigate native browser', async () => {
    await fill('[aria-label="Browser address"]', origin + '/first'); await key('Enter', 13);
    await until('saved URL', async () => (await board()).cards[0].content === origin + '/first');
    await screenshot('browser-inactive');
  });
  const pageTarget = await until('page target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin + '/first'));
  let page = await cdp.attach(pageTarget.targetId);
  await check('fullscreen and double-click centering', async () => {
    await cdp.evaluate(page, "document.querySelector('input').value = 'Keep through fullscreen'");
    await checkFullscreen({cdp, shell, root, selector: '.wb-browser-card', screenshot, whileFullscreen: async () => {
      // Same-document navigations save the pane URL (a card update) without losing page state.
      await cdp.evaluate(page, "location.hash = 'fullscreen'");
      await until('saved fullscreen URL', async () => (await board()).cards[0].content === origin + '/first#fullscreen');
      await cdp.evaluate(page, 'history.back()');
      await until('restored URL', async () => (await board()).cards[0].content === origin + '/first');
    }});
    assert.equal(await cdp.evaluate(page, "document.querySelector('input').value"), 'Keep through fullscreen');
    await cdp.evaluate(page, "document.querySelector('input').value = ''");
  });
  await check('page fullscreen fills the window and restores the board', async () => {
    const state = () => evaluate(`(() => {const view=${element('.wb-browser-surface cr-tab-webview')} || ${root}.querySelector('#hydra-fullscreen cr-tab-webview');
      const r=view?.getBoundingClientRect(), shellNode=${element('#hydra-shell')};
      return {mode:${root}.host.getAttribute('fullscreen-mode'), empty:${root}.host.hasAttribute('hydra-empty'), selected:hydra.workspaces.state().selectedId,
        inCard:!!view?.closest('.wb-browser-surface'), shellDisplay:getComputedStyle(shellNode).display, shellVisibility:getComputedStyle(shellNode).visibility, board:!!${element('.wb')},
        view:r ? {x:r.x,y:r.y,width:r.width,height:r.height,visibility:getComputedStyle(view).visibility} : null, size:{width:innerWidth,height:innerHeight}};})()`);
    const before = await state();
    await cdp.evaluate(page, "document.querySelector('input').value = 'Keep through page fullscreen'");
    // Like clicking a video's fullscreen button: focus the embedded page first.
    const p = await point('.wb-browser-surface');
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...p}, shell);
    await until('page focus', () => cdp.evaluate(page, 'document.hasFocus()'));
    await cdp.evaluate(page, 'document.documentElement.requestFullscreen()', true);
    await until('tab fullscreen', async () => (await state()).mode === 'tab');
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const during = await state();
    await screenshot('browser-page-fullscreen');
    await cdp.evaluate(page, 'document.exitFullscreen()');
    await until('fullscreen exit', async () => {const s = await state(); return s.mode !== 'tab' && s.inCard && s.size.width === before.size.width;});
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const after = await state();
    await writeFile(path.join(artifacts, 'page-fullscreen.json'), JSON.stringify({before, during, after}, null, 2));
    await screenshot('browser-page-fullscreen-exit');
    assert.equal(during.view?.visibility, 'visible'); assert.equal(during.inCard, false); assert.equal(during.shellVisibility, 'hidden');
    assert.deepEqual([during.view.x, during.view.y, during.view.width, during.view.height], [0, 0, during.size.width, during.size.height], 'fullscreen page fills the window');
    assert.equal(after.inCard, true, 'page returns to its card');
    assert.equal(after.empty, before.empty); assert.equal(after.selected, before.selected);
    assert.equal(after.shellDisplay, 'block'); assert.equal(after.shellVisibility, 'visible'); assert.equal(after.board, true);
    assert.deepEqual(after.view, before.view, 'card geometry is restored');
    assert.equal(await cdp.evaluate(page, "document.querySelector('input').value"), 'Keep through page fullscreen');
    await cdp.evaluate(page, "document.querySelector('input').value = ''");
  });
  // A native keycode makes CDP exercise the browser keyboard handler; without
  // it Chromium deliberately bypasses native shortcuts and notifications.
  const frames = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  // Holding Command alone leaves pages interactive (Command-click must reach
  // links); only a Command trackpad gesture raises the shield.
  async function command(held) {
    await cdp.send('Input.dispatchKeyEvent', {type:held?'rawKeyDown':'keyUp',key:'Meta',code:'MetaLeft',windowsVirtualKeyCode:91,nativeVirtualKeyCode:55,modifiers:held?4:0}, shell);
    await frames();
    assert.equal(await evaluate(`!!${element('.wb-command-shield')}`), false, 'Command alone never shields pages');
  }
  // Patch 0024 delivers raw touches before AppKit's matching wheel/magnify events.
  const trackpad = async (touches, command = true) => {
    const anchor = await point('.wb-browser-surface');
    await evaluate(`window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail:${JSON.stringify({command,cancelled:false,anchor,touches})}}))`);
    await frames();
  };
  const wheel = async (modifiers = 0) => {
    await frames();
    const p = await point('.wb-browser-surface');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', modifiers, ...p}, shell);
    await frames();
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel', modifiers, ...p, deltaX:0, deltaY:80}, shell);
  };
  await check('hover scrolls page; Command scroll pans only the board', async () => {
    const before = await viewportState();
    await wheel();
    await until('page scroll without activation', () => cdp.evaluate(page, 'scrollY > 0'));
    assert.deepEqual(await viewportState(), before);
    const scroll = await cdp.evaluate(page, 'scrollY');
    await command(true);
    await trackpad([{id:'a',x:0,y:0},{id:'b',x:100,y:0}]);
    assert.equal(await evaluate(`!!${element('.wb-command-shield')}`), true, 'Command gesture shields the page');
    await wheel(4);
    await trackpad([{id:'a',x:0,y:20},{id:'b',x:100,y:20}]);
    await until('Command board pan', async () => (await viewportState()).transform !== before.transform);
    await trackpad([]);
    await command(false);
    assert.equal(await cdp.evaluate(page, 'scrollY'), scroll, 'Command scroll never reaches the page');
    await click('[aria-label="Reset view"]');
    await cdp.evaluate(page, 'scrollTo(0, 0)');
    await screenshot('browser-hover-scroll');
  });
  async function pageClick(selector, options = {}) {
    const offset = await evaluate(`(() => {const r=${element('.wb-browser-surface')}.getBoundingClientRect();return {x:r.x,y:r.y,scale:r.width/${element('.wb-browser-surface')}.offsetWidth};})()`);
    const p = await cdp.evaluate(page, `(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'left', clickCount:1,x:offset.x+p.x*offset.scale,y:offset.y+p.y*offset.scale,...options}, shell);
  }
  await check('hover pinch zoom leaves shell and whiteboard unchanged', async () => {
    const before = await viewportState();
    const shellScale = await evaluate('visualViewport.scale');
    const pageScale = await cdp.evaluate(page, 'visualViewport.scale');
    const p = await point('.wb-browser-surface');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...p}, shell);
    for (const session of [shell, page]) await cdp.evaluate(session, `(() => {
      window.pinchProbe = {events:[],controller:new AbortController()};
      addEventListener('wheel', e => pinchProbe.events.push({x:e.clientX,y:e.clientY,ctrl:e.ctrlKey,target:e.composedPath()[0].tagName}),
        {capture:true,passive:true,signal:pinchProbe.controller.signal});
    })()`);
    await cdp.send('Input.synthesizePinchGesture', {
      ...p, scaleFactor:1.5, relativeSpeed:400, gestureSourceType:'mouse',
    }, shell);
    const probes = [];
    for (const session of [shell, page]) probes.push(await cdp.evaluate(session,
      '(pinchProbe.controller.abort(), {scale:visualViewport.scale,events:pinchProbe.events})'));
    await writeFile(path.join(artifacts, 'pinch-routing.json'), JSON.stringify({point:p,probes}, null, 2));
    assert.ok(probes[1].events.length > 0, 'native pinch must target the embedded page');
    assert.equal(await evaluate('visualViewport.scale'), shellScale, 'shell viewport must not zoom');
    await until('embedded page viewport zooms', () => cdp.evaluate(page,
      `visualViewport.scale > ${pageScale + .1}`));
    assert.deepEqual(await viewportState(), before, 'canvas and card geometry must not change');
    await screenshot('browser-page-pinch');
    const zoomedScale = await cdp.evaluate(page, 'visualViewport.scale');
    await cdp.send('Input.synthesizePinchGesture', {
      ...p, scaleFactor:pageScale/zoomedScale, relativeSpeed:400, gestureSourceType:'mouse',
    }, shell);
    await until('page viewport zoom restored', () => cdp.evaluate(page,
      `Math.abs(visualViewport.scale - ${pageScale}) < .01`));
    assert.equal(await evaluate('visualViewport.scale'), shellScale);
    await click('[aria-label="Whiteboard title"]');
  });
  await check('pinch over shell chrome never zooms the shell', async () => {
    const before = await viewportState();
    const shellScale = await evaluate('visualViewport.scale');
    for (const selector of ['#hydra-sidebar', '.wb-toolbar']) {
      const p = await point(selector);
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...p}, shell);
      await cdp.send('Input.synthesizePinchGesture', {...p, scaleFactor:1.5, relativeSpeed:400, gestureSourceType:'mouse'}, shell);
      assert.equal(await evaluate('visualViewport.scale'), shellScale, `pinch over ${selector} must not zoom the shell`);
    }
    assert.deepEqual(await viewportState(), before, 'unmodified pinch must not change the board');
    await screenshot('shell-chrome-pinch');
  });
  await check('Command pinch over focused page zooms only the board; release restores page input', async () => {
    await pageClick('input');
    const before = await viewportState();
    const pageScale = await cdp.evaluate(page, 'visualViewport.scale');
    const scroll = await cdp.evaluate(page, 'scrollY');
    const p = await point('.wb-browser-surface');
    await command(true);
    await trackpad([{id:'a',x:0,y:0},{id:'b',x:100,y:0}]);
    assert.equal(await cdp.evaluate(page, "document.activeElement === document.querySelector('input')"), true, 'shield preserves page keyboard focus');
    await cdp.send('Input.synthesizePinchGesture', {...p, scaleFactor:1.3, relativeSpeed:400, gestureSourceType:'mouse'}, shell);
    await trackpad([{id:'a',x:-20,y:0},{id:'b',x:120,y:0}]);
    await until('Command pinch zoom', async () => (await viewportState()).zoom !== before.zoom);
    await trackpad([]);
    await screenshot('browser-command-zoom');
    const rawAnchor = await point('.wb-browser-surface');
    const rawFrame = touches => evaluate(`window.dispatchEvent(new CustomEvent('hydra-trackpad', {
      detail:${JSON.stringify({command:true,cancelled:false,anchor:rawAnchor,touches})}})); new Promise(requestAnimationFrame)`);
    const beforeCombined = await viewportState();
    await rawFrame([{x:0,y:0},{x:90,y:0}]);
    await rawFrame([{x:0,y:0},{x:100,y:0}]);
    await rawFrame([{x:10,y:25},{x:130,y:25}]);
    const combined = await viewportState();
    assert.notEqual(combined.zoom, beforeCombined.zoom, 'raw pinch changes board scale');
    assert.notEqual(combined.transform, beforeCombined.transform, 'raw translation and scale update the board');
    assert.equal(await cdp.evaluate(page, "document.activeElement === document.querySelector('input')"), true);
    await screenshot('browser-combined-trackpad');
    await rawFrame([]);
    await command(false);
    assert.ok(Math.abs(await cdp.evaluate(page, 'visualViewport.scale') - pageScale) < .00001, 'page scale is unchanged');
    assert.equal(await cdp.evaluate(page, 'scrollY'), scroll);
    await click('[aria-label="Reset view"]');
    await wheel();
    await until('page scroll after Command release', () => cdp.evaluate(page, `scrollY > ${scroll}`));
    await screenshot('browser-command-gestures');
    await cdp.evaluate(page, 'scrollTo(0, 0)');
  });
  await check('background gesture shields a focused embedded page until release', async () => {
    await pageClick('input');
    const anchor = await evaluate(`(() => {const r = ${element('.wb-viewport')}.getBoundingClientRect(); return {x:r.right-30,y:r.bottom-30};})()`);
    const pair = [{id:'a',x:0,y:0},{id:'b',x:100,y:0}];
    const emit = (timestamp, touches, position = anchor) => evaluate(`window.dispatchEvent(new CustomEvent('hydra-trackpad', {
      detail:${JSON.stringify({anchor:position,touches,timestamp,command:false,cancelled:false})}})); new Promise(requestAnimationFrame)`);
    const before = await viewportState();
    const scroll = await cdp.evaluate(page, 'scrollY');
    await emit(160, pair);
    assert.equal(await evaluate(`!!${element('.wb-command-shield')}`), true);
    // Movement past the intent threshold confirms the contact; later movement pans.
    await emit(170, pair.map(t => ({...t,y:10})));
    await emit(180, pair.map(t => ({...t,y:20})), await point('.wb-browser-surface'));
    assert.notEqual((await viewportState()).transform, before.transform);
    await wheel();
    assert.equal(await cdp.evaluate(page, 'scrollY'), scroll, 'active gesture shields page scrolling');
    assert.equal(await cdp.evaluate(page, "document.activeElement === document.querySelector('input')"), true);
    await screenshot('browser-background-pan');
    await emit(320, []);
    assert.equal(await evaluate(`!!${element('.wb-command-shield')}`), false);
    await click('[aria-label="Reset view"]');
    await wheel();
    await until('page scroll after fingers lift', () => cdp.evaluate(page, `scrollY > ${scroll}`));
    await cdp.evaluate(page, 'scrollTo(0, 0)');
  });
  await check('shield resets on blur and ordinary browser shortcuts retain page input', async () => {
    await pageClick('input');
    await cdp.evaluate(page, "document.querySelector('input').value = 'Command still edits the page'");
    await command(true);
    await trackpad([{id:'a',x:0,y:0},{id:'b',x:100,y:0}]);
    assert.equal(await evaluate(`!!${element('.wb-command-shield')}`), true);
    await cdp.send('Input.dispatchKeyEvent', {type:'rawKeyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:4,commands:['selectAll']}, shell);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:4}, shell);
    assert.equal(await cdp.evaluate(page, "document.activeElement === document.querySelector('input')"), true);
    assert.equal(await cdp.evaluate(page, "(() => {const input=document.querySelector('input');return input.selectionStart===0 && input.selectionEnd===input.value.length;})()"), true, 'Command+A reaches the page');
    await evaluate("window.dispatchEvent(new Event('blur'))");
    assert.equal(await evaluate(`!!${element('.wb-command-shield')}`), false);
    await command(false);
    await wheel();
    await until('page scroll after reset', () => cdp.evaluate(page, 'scrollY > 0'));
    await cdp.evaluate(page, 'scrollTo(0,0)');
    await cdp.evaluate(page, "document.querySelector('input').value = ''");
  });
  await check('canvas zoom preserves page viewport, proportions and edge input', async () => {
    // A fixed-size marker near the lower-right edge catches a surface that is
    // clipped or scaled independently of its card, including input routing.
    await cdp.evaluate(page, `(() => {
      const marker = document.createElement('button'); marker.id = 'zoom-marker';
      marker.textContent = 'Zoom target';
      marker.style.cssText = 'position:fixed;right:20px;bottom:20px;width:120px;height:80px;background:#26d98c;color:#10261b;border:4px solid #10261b;z-index:9999';
      marker.onclick = () => marker.dataset.clicks = String(Number(marker.dataset.clicks || 0) + 1);
      document.body.append(marker);
    })()`);
    const dimensions = () => cdp.evaluate(page, '({width:innerWidth,height:innerHeight})');
    const baseline = await dimensions();
    async function zoomTo(scale) {
      await evaluate(`(() => {
        const viewport=${element('.wb-viewport')}, card=${element('.wb-card')}.getBoundingClientRect();
        const current=new DOMMatrix(getComputedStyle(${element('.wb-world')}).transform).a;
        viewport.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,ctrlKey:true,metaKey:true,
          deltaY:-Math.log(${scale}/current)/.01,clientX:card.x+card.width/2,clientY:card.y+card.height/2}));
      })()`);
      await saved();
      // Wait for compositor frames before reading the guest's asynchronous size.
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    }
    async function assertViewport(expected) {
      await until('untransformed page viewport', async () => {
        const actual = await dimensions();
        return Math.abs(actual.width-expected.width) <= 1 && Math.abs(actual.height-expected.height) <= 1;
      });
    }
    let clicks = 0;
    for (const scale of [1, .75, .5, .25, 1]) {
      await zoomTo(scale);
      await assertViewport(baseline);
      const geometry = await evaluate(`(() => {
        const host=${element('.wb-browser-surface')}, r=host.getBoundingClientRect();
        return {width:r.width,height:r.height,logicalWidth:host.clientWidth,logicalHeight:host.clientHeight};
      })()`);
      assert.ok(Math.abs(geometry.width-geometry.logicalWidth*scale) <= 1);
      assert.ok(Math.abs(geometry.height-geometry.logicalHeight*scale) <= 1);
      await pageClick('#zoom-marker');
      clicks++;
      await until('scaled edge target receives click', () => cdp.evaluate(page,
        `Number(document.querySelector('#zoom-marker').dataset.clicks) === ${clicks}`));
      await screenshot(`browser-scale-${Math.round(scale*100)}-${clicks}`);
      await click('[aria-label="Whiteboard title"]');
    }
    await zoomTo(.5);
    await drag('.wb-resize', 40, 20); await saved();
    const resized = {width:baseline.width+80,height:baseline.height+40};
    await assertViewport(resized);
    await zoomTo(1); await assertViewport(resized);
    await screenshot('browser-resized-after-zoom');
    await cdp.evaluate(page, "document.querySelector('#zoom-marker').remove()");
  });
  await check('web-pane link menu, placement, and toolbar history', async () => {
    await pageClick('input');
    await cdp.send('Input.insertText', {text:'Persistent page state'}, shell);
    await until('page input', () => cdp.evaluate(page, `document.querySelector('input').value === 'Persistent page state'`));
    const supportsLinks = await evaluate(`(async () => {const {sendWithPromise}=await import('chrome://resources/js/cr.js');return (await sendWithPromise('hydraNativeTabs')).every(tab=>tab.whiteboardLinks);})()`);
    assert.equal(supportsLinks, true, 'Native link routing requires a Hydra binary rebuilt with patch 0022');
    const browserId = (await board()).cards[0].id;
    await pageClick('a');
    await until('same-tab link navigates inline', async () => (await board()).cards[0].content === origin + '/second');
    assert.equal(await evaluate(`${element('.wb-link-menu')}.matches(':popover-open')`), false, 'Same-tab links bypass the menu');
    await screenshot('native-link-inline');
    await click('.wb-browser-navigation [aria-label="Back"]');
    await until('back to link page', async () => (await board()).cards[0].content === origin + '/first');
    for (const options of [{modifiers:4}, {button:'middle'}]) {
      // Hold Command natively, as a user does, so the shell sees Command state.
      if (options.modifiers) await command(true);
      await pageClick('a', options);
      await until('new-tab gesture link menu', () => evaluate(`${element('.wb-link-menu')}.matches(':popover-open')`));
      if (options.modifiers) {await screenshot('command-click-link-menu'); await command(false);}
      assert.equal((await board()).cards[0].content, origin + '/first', 'New-tab gestures do not navigate the pane');
      await evaluate(`${element('.wb-link-menu')}.hidePopover()`);
    }
    const openNewWindowMenu = async () => {
      await until('link page ready', () => cdp.evaluate(page, `!!document.querySelector('a')`));
      await cdp.evaluate(page, `document.querySelector('a').target = '_blank'`);
      await pageClick('a');
      await until('new-window link menu', () => evaluate(`${element('.wb-link-menu')}.matches(':popover-open')`));
    };
    const tabsBeforeLink = await evaluate('hydra.database.snapshot().tabs.length');
    await openNewWindowMenu();
    assert.equal(await evaluate('hydra.database.snapshot().tabs.length'), tabsBeforeLink, 'target=_blank opens the menu without creating a tab');
    assert.deepEqual(await evaluate(`[...${element('.wb-link-menu')}.querySelectorAll('button')].map(button=>button.textContent.trim())`), ['Open inline', 'Open in new tab', 'Place on whiteboard']);
    await screenshot('native-link-menu');
    await click('.wb-link-menu button:first-child');
    await until('open inline navigates the pane', async () => (await board()).cards[0].content === origin + '/second');
    assert.equal(await evaluate('hydra.database.snapshot().tabs.length'), tabsBeforeLink, 'Open inline does not create a tab');
    await click('.wb-browser-navigation [aria-label="Back"]');
    await until('back after open inline', async () => (await board()).cards[0].content === origin + '/first');
    await openNewWindowMenu();
    await click('.wb-link-menu button:last-child'); await key('Escape', 27);
    assert.equal((await board()).cards.length, 1, 'Escape cancels native-link placement');
    await openNewWindowMenu();
    await click('.wb-link-menu button:last-child'); await key('Enter', 13);
    await until('linked pane', async () => (await board()).cards.length === 2);
    const placed = (await board()).cards.find(card => card.id !== browserId);
    assert.equal(placed.content, origin + '/second');
    await until('linked surface mounted', () => evaluate(`!!${element(`[data-card-id="${placed.id}"] .wb-browser-surface cr-tab-webview`)}`));
    await until('linked page loaded', () => evaluate(`${element(`[data-card-id="${placed.id}"] [aria-label="Browser address"]`)}.parentElement.querySelector('.address-page-title')?.textContent === 'Browser fixture'`));
    await saved();
    await screenshot('native-link-placed');
    await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'removeCard',id:${JSON.stringify(fixtureBoardId)},cardId:${JSON.stringify(placed.id)}})`);
    await fill('[aria-label="Browser address"]', origin + '/second'); await key('Enter', 13);
    await until('address navigation', async () => (await board()).cards[0].content === origin + '/second');
    await click('.wb-browser-navigation [aria-label="Back"]');
    await until('back', async () => (await board()).cards[0].content === origin + '/first');
    await click('.wb-browser-navigation [aria-label="Forward"]');
    await until('forward', async () => (await board()).cards[0].content === origin + '/second');
  });
  await check('move, resize, zoom and live page survives board switching', async () => {
    await click('[aria-label="Whiteboard title"]');
    const before = (await board()).cards[0];
    await drag('.wb-browser-drag', 60, 20); await saved();
    await drag('.wb-resize', 100, 40); await saved();
    const after = (await board()).cards[0];
    assert.equal(after.x, before.x+60); assert.equal(after.width, before.width+100);
    await click('[aria-label="Zoom out"]');
    await screenshot('browser-zoomed');
    const target = (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === origin+'/second');
    page = await cdp.attach(target.targetId);
    await pageClick('input');
    await cdp.send('Input.insertText', {text:'Survives board switch'}, shell);
    const current = await evaluate('hydra.workspaces.state().selectedId');
    await evaluate(`hydra.workspaces.createTab('hydra-whiteboard://' + crypto.randomUUID(), 'Other board')`);
    await until('other board', () => evaluate(`!!${element('.wb-missing')}`));
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(current)})`);
    await until('restored surface', () => evaluate(`!!${element('.wb-browser-surface cr-tab-webview')}`));
    assert.equal(await cdp.evaluate(page, `document.querySelector('input').value`), 'Survives board switch');
    await pageClick('input');
    await cdp.send('Input.insertText', {text:'!'}, shell);
    assert.equal((await cdp.evaluate(page, `document.querySelector('input').value`)).replace('!', ''), 'Survives board switch');
    await screenshot('browser-restored');
    await saved();
  });
  await check('restart restores browser URL and geometry without sidebar duplicate', async () => {
    const before = (await board()).cards[0];
    await stop(); await start();
    await evaluate(`hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(tab => tab.url === 'hydra-whiteboard://${fixtureBoardId}').id)`);
    await until('restored card', () => evaluate(`!!${element('.wb-browser-surface cr-tab-webview')}`));
    assert.deepEqual((await board()).cards[0], before);
    assert.equal(await evaluate(`hydra.database.snapshot().tabs.some(tab => tab.id === ${JSON.stringify(before.id)})`), false);
    await until('restored address', () => evaluate(`${element('[aria-label="Browser address"]')}.parentElement.querySelector('.address-page-title')?.textContent === 'Browser fixture'`));
    await screenshot('browser-restarted');
  });
  await check('delete closes the owned native page', async () => {
    const id = await evaluate(`${element('.wb-browser-surface cr-tab-webview')}.tabId`);
    await click('[aria-label="Delete card"]'); await saved();
    await until('native closed', () => evaluate(`!hydra.tabs.list().some(tab => tab.id === ${JSON.stringify(id)})`));
    assert.equal((await board()).cards.length, 0);
  });
  console.log('ARTIFACTS', artifacts);
} catch (error) {await screenshot('failure').catch(() => {}); throw error;}
finally {await stop(); await new Promise(resolve => server.close(resolve)); browserLog.end(); events.end();}
