// Floating windows (ui/floating-windows.tsx) in the real shell: launching from
// a page with Command+Option+F, pinning and unpinning, staying fixed over a
// panned whiteboard, minimizing into the taskbar, dragging, and closing with
// the pinned tab.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';

const artifacts = await mkdtemp(path.join(repoRoot, '.logs', 'floating-windows-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html');
  const page = request.url === '/float' ? ['Floating notes', '#e9f3ea', 'A page that floats above everything.']
    : request.url === '/other' ? ['Second tab', '#eef0f8', 'Switching here hides windows pinned elsewhere.']
    : request.url === '/pinned' ? ['Board notes', '#f8eef2', 'A page pinned to a whiteboard tab.']
    : ['Research article', '#f6f4ef', 'The page you are reading underneath.'];
  response.end(`<title>${page[0]}</title><style>body{font:18px system-ui;margin:40px;background:${page[1]};color:#253545}h1{font-weight:600}p{max-width:46em;line-height:1.6}</style><h1>${page[0]}</h1><p>${page[2]}</p>${'<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>'.repeat(6)}`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const root = "document.querySelector('webui-browser-app').shadowRoot";
const results = [];
let cdp, shell, child, exited, launches = 0;
// Launches Hydra on the test profile; a relaunch restores the saved session.
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--restore-last-session', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
    '--enable-logging=stderr', '--window-size=1400,900', ...(launches++ === 0 ? ['about:blank'] : [])], {stdio: ['ignore', 'pipe', 'pipe']});
  child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
  let launchError;
  child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', resolve));
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 120000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(item => item.type !== 'tab' && item.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close();}
}
const evaluate = expression => cdp.evaluate(shell, expression);
async function check(name, action) {
  try {await action(); results.push({name, passed: true}); console.log('PASS', name);}
  catch (error) {results.push({name, passed: false, error: String(error.stack)}); throw error;}
  finally {await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));}
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png');
  await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
}
async function point(selector) {
  return evaluate(`(() => {const r = ${root}.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};})()`);
}
async function click(selector) {
  const at = await point(selector);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...at}, shell);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...at}, shell);
}
// The state control opens a menu: pin to this tab, float over every tab, or open as tab.
async function placement(item) {
  await click('.floating-window .floating-state');
  await until('placement menu', () => evaluate(`${root}.querySelector('.floating-state-menu:popover-open') !== null`));
  await evaluate(`[...${root}.querySelector('.floating-state-menu:popover-open').querySelectorAll('button')].find(row => row.textContent.includes(${JSON.stringify(item)})).click()`);
}
const stateIcon = () => evaluate(`${root}.querySelector('.floating-window .floating-state').getAttribute('aria-label')`);
const windows = () => evaluate(`hydra.database.snapshot().floatingWindows`);
const shown = () => evaluate(`[...${root}.querySelectorAll('.floating-window')].map(item => item.querySelector('.floating-title').textContent)`);
const popup = `${root}.querySelector('.new-tab-popup')`;
async function launch(url) {
  await until('floating launcher', () => evaluate(`${popup}?.open && ${popup}.classList.contains('floating')`));
  await evaluate(`(() => {const input = ${popup}.querySelector('textarea'); input.value = ${JSON.stringify(url)}; input.dispatchEvent(new Event('input', {bubbles: true, composed: true}));})()`);
  await until('launcher result', () => evaluate(`${popup}.querySelector('[role="option"][aria-selected="true"] strong')?.textContent === ${JSON.stringify(url)}`));
  // The agent composer's model menu also has a selected option; click the result.
  await evaluate(`[...${popup}.querySelectorAll('[role="option"][aria-selected="true"]')].find(row => row.querySelector('strong')?.textContent === ${JSON.stringify(url)}).click()`);
  await until('launcher closed', () => evaluate(`!${popup}`));
}

try {
  await start();
  const article = await evaluate(`hydra.workspaces.createTab(${JSON.stringify(origin + '/article')}, 'Research article').then(row => row.id)`);
  const other = await evaluate(`hydra.workspaces.createTab(${JSON.stringify(origin + '/other')}, 'Second tab').then(row => row.id)`);
  await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(article)})`);
  const page = await cdp.attach((await until('article page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(item => item.type === 'page' && item.url === origin + '/article'))).targetId);
  await until('article loaded', () => cdp.evaluate(page, "document.readyState === 'complete'"));

  await check('Command+Option+F opens the launcher pinned to the focused tab', async () => {
    // The native shortcut table (patch 0036) turns Command+Option+F in a page into
    // this event. DevTools key injection bypasses Chromium's keyboard pre-handler,
    // so send the event directly.
    await cdp.evaluate(page, 'document.body.focus()');
    await evaluate(`window.dispatchEvent(new CustomEvent('hydra-shortcut', {detail: 'new-floating-window'}))`);
    await until('floating launcher', () => evaluate(`${popup}?.open && ${popup}.classList.contains('floating')`));
    assert.equal(await evaluate(`${popup}.querySelector('.launcher-placement').getAttribute('aria-label')`), 'Floating, pinned to Research article');
    // The placement menu offers New tab first, then the two floating choices.
    await evaluate(`${popup}.querySelector('.launcher-placement').click()`);
    await until('placement menu', () => evaluate(`${root}.querySelector('.launcher-placement-menu:popover-open') !== null`));
    // New tab, New subtab (under the current group's parent), then the two floating choices.
    const items = await evaluate(`[...${root}.querySelectorAll('.launcher-placement-menu [role="menuitemradio"]')].map(item => [item.textContent, item.getAttribute('aria-checked')])`);
    assert.equal(items.length, 4);
    ['New tab', 'New subtab', 'Pin to this tab', 'Float over every tab'].forEach((label, index) => assert.ok(items[index][0].startsWith(label), `${label} is item ${index + 1}`));
    assert.match(items[1][0], /Under Research article/);
    assert.deepEqual(items.map(item => item[1]), ['false', 'false', 'true', 'false']);
    await screenshot('01b-launcher-placement-menu');
    await evaluate(`${root}.querySelector('.launcher-placement-menu').hidePopover()`);
    await screenshot('01-launcher-floating-mode');
    await launch(origin + '/float');
    await until('floating window shows its page', async () => (await shown()).includes('Floating notes'));
    const [row] = await windows();
    assert.equal(row.pinnedTabId, article);
    assert.equal(row.url, origin + '/float');
    // The window's page is embedded, not a sidebar tab.
    assert.equal((await evaluate('hydra.database.snapshot().tabs')).some(tab => tab.id === row.id), false);
    await screenshot('02-pinned-web-window');
  });

  await check('floating web windows put their controls in the URL row, with shared back, forward and reload', async () => {
    const win = `${root}.querySelector('.floating-window')`, nav = `${win}.querySelector('.wb-browser-navigation')`;
    // Like whiteboard browser cards: no title bar, the window controls share the URL row.
    assert.equal(await evaluate(`getComputedStyle(${win}.querySelector('.floating-title')).display`), 'none');
    const rows = await evaluate(`[${nav}, ${win}.querySelector('.floating-controls'), ${win}.querySelector('.floating-grip')].map(item => {const r = item.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)];})`);
    assert.ok(rows.slice(1).every(([top, bottom]) => top >= rows[0][0] && bottom <= rows[0][1]), `controls sit inside the URL row: ${JSON.stringify(rows)}`);
    assert.equal(await evaluate(`${win}.querySelector('.floating-body').getBoundingClientRect().top - ${win}.getBoundingClientRect().top < 2`), true, 'the page starts at the top of the window');
    assert.deepEqual(await evaluate(`[...${nav}.querySelectorAll('.ds-icon-button')].map(button => button.getAttribute('aria-label'))`), ['Back', 'Forward', 'Reload']);
    const nativeId = await evaluate(`hydra.tabs.list().find(tab => tab.url === ${JSON.stringify(origin + '/float')})?.id`);
    await evaluate(`hydra.tabs.navigate(${JSON.stringify(nativeId)}, ${JSON.stringify(origin + '/other')})`);
    await until('navigated', async () => (await windows())[0].url === origin + '/other');
    await until('back enabled', () => evaluate(`!${nav}.querySelector('[aria-label="Back"]').disabled`));
    await click('.floating-window .wb-browser-navigation [aria-label="Back"]');
    await until('back to the first page', async () => (await windows())[0].url === origin + '/float');
    await until('title restored', async () => (await shown()).includes('Floating notes'));
  });

  await check('address bars show an outline, not a fill, on hover', async () => {
    for (const [name, selector] of [['floating', '.floating-window .address-control'], ['tab', '.navigation-bar .address-control']]) {
      const at = await point(selector);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...at}, shell);
      await until(`${name} address hovered`, () => evaluate(`${root}.querySelector(${JSON.stringify(selector)}).matches(':hover')`));
      const style = await evaluate(`(() => {const s = getComputedStyle(${root}.querySelector(${JSON.stringify(selector)})); return {background: s.backgroundColor, border: s.borderTopColor};})()`);
      assert.equal(style.background, 'rgba(0, 0, 0, 0)', `${name} address has no hover fill`);
      assert.notEqual(style.border, 'rgba(0, 0, 0, 0)', `${name} address shows an outline`);
      await screenshot(`02c-address-hover-${name}`);
    }
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 400, y: 500}, shell);
  });

  await check('a pinned window shows only while its tab is visible', async () => {
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(other)})`);
    await until('pinned window hidden', async () => (await shown()).length === 0);
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(article)})`);
    await until('pinned window back', async () => (await shown()).includes('Floating notes'));
  });

  await check('unpinned windows float over every tab, and the agent window too', async () => {
    assert.equal(await stateIcon(), 'Pinned to Research article');
    await click('.floating-window .floating-state');
    await until('placement menu', () => evaluate(`${root}.querySelector('.floating-state-menu:popover-open') !== null`));
    await screenshot('02b-placement-menu');
    await evaluate(`${root}.querySelector('.floating-state-menu:popover-open').hidePopover()`);
    await placement('Float over every tab');
    await until('unpinned', async () => (await windows())[0].pinnedTabId === null);
    assert.equal(await stateIcon(), 'Floating over every tab');
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ƒ', code: 'KeyF', metaKey: true, altKey: true, bubbles: true}))`);
    await until('floating launcher', () => evaluate(`${popup}?.open && ${popup}.classList.contains('floating')`));
    // Unpin from the launcher, then start an agent conversation.
    await evaluate(`${popup}.querySelector('.launcher-placement').click()`);
    await until('placement menu', () => evaluate(`${root}.querySelector('.launcher-placement-menu:popover-open') !== null`));
    await evaluate(`[...${root}.querySelectorAll('.launcher-placement-menu [role="menuitemradio"]')].find(item => item.textContent.includes('Float over every tab')).click()`);
    await until('launcher unpinned', () => evaluate(`${popup}.querySelector('.launcher-placement').getAttribute('aria-label') === 'Floating over every tab'`));
    await evaluate(`[...${popup}.querySelectorAll('[role="option"]')].find(row => row.textContent.includes('New agent')).click()`);
    await until('launcher closed', () => evaluate(`!${popup}`));
    await until('agent window', async () => (await windows()).length === 2);
    const agent = (await windows()).find(row => row.url.startsWith('chrome://hydra-agent/'));
    assert.equal(agent.pinnedTabId, null);
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(other)})`);
    await until('both windows over the other tab', async () => (await shown()).length === 2);
    await screenshot('03-unpinned-windows-over-other-tab');
  });

  await check('raising a window never moves or re-creates any window', async () => {
    // Moving a node detaches it: embedded pages lose their surface and scroll positions reset.
    await evaluate(`(() => {
      const layer = ${root}.querySelector('.floating-layer');
      window.__floatingMoves = 0;
      window.__floatingObserver?.disconnect();
      window.__floatingObserver = new MutationObserver(records => {for (const record of records) for (const node of record.removedNodes) if (node.classList?.contains('floating-window')) window.__floatingMoves++;});
      window.__floatingObserver.observe(layer, {childList: true});
      const top = () => [...layer.querySelectorAll('.floating-window')].sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex))[0]?.getAttribute('aria-label');
      window.__floatingTops = [top()];
      window.__floatingStacking?.disconnect();
      window.__floatingStacking = new MutationObserver(() => {const next = top(); if (next !== window.__floatingTops.at(-1)) window.__floatingTops.push(next);});
      window.__floatingStacking.observe(layer, {attributes: true, attributeFilter: ['style'], subtree: true});
      window.__floatingNodes = [...layer.querySelectorAll('.floating-window')];
    })()`);
    for (const title of ['Floating notes', 'Agent session', 'Floating notes']) {
      // The web window raises from its URL row's grip; the agent window (partly
      // under it) from the bottom of its content, which stays uncovered.
      const at = await evaluate(`(() => {const win = [...${root}.querySelectorAll('.floating-window')].find(item => item.getAttribute('aria-label') === ${JSON.stringify(title)});
        if (win.classList.contains('compact')) {const r = win.querySelector('.floating-grip').getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};}
        const r = win.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.bottom - 30};})()`);
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...at}, shell);
      await until(`${title} raised`, async () => {const rows = await windows(); return rows.find(row => row.title === title || (title === 'Agent session' && row.url.startsWith('chrome://hydra-agent/'))).z === Math.max(...rows.map(row => row.z));});
    }
    // Clicking into a web page (not the shell's controls) also raises its window.
    const agentBottom = await evaluate(`(() => {const r = [...${root}.querySelectorAll('.floating-window')].find(item => item.getAttribute('aria-label') === 'Agent session').getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.bottom - 30};})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...agentBottom}, shell);
    await until('agent raised', async () => {const rows = await windows(); return rows.find(row => row.url.startsWith('chrome://hydra-agent/')).z === Math.max(...rows.map(row => row.z));});
    const inPage = await evaluate(`(() => {const r = [...${root}.querySelectorAll('.floating-window')].find(item => item.getAttribute('aria-label') === 'Floating notes').querySelector('.wb-browser-surface').getBoundingClientRect(); return {x: r.x + 40, y: r.y + 120};})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...inPage}, shell);
    await until('web window raised by a click in its page', async () => {const rows = await windows(); return rows.find(row => row.title === 'Floating notes').z === Math.max(...rows.map(row => row.z));});
    assert.equal(await evaluate('window.__floatingMoves'), 0, 'no window node was removed or moved');
    assert.equal(await evaluate(`window.__floatingNodes.every(node => node.isConnected)`), true);
    // Each raise switches the top window once; it never flips back while the new order saves.
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.deepEqual(await evaluate('window.__floatingTops'), ['Agent session', 'Floating notes', 'Agent session', 'Floating notes', 'Agent session', 'Floating notes']);
    await evaluate('window.__floatingStacking.disconnect()');
    await evaluate('window.__floatingObserver.disconnect()');
  });

  await check('clicks outside windows still reach the page underneath', async () => {
    const otherPage = await cdp.attach((await until('other page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(item => item.type === 'page' && item.url === origin + '/other'))).targetId);
    await cdp.evaluate(otherPage, "addEventListener('click', () => {document.title = 'clicked'})");
    const surface = await evaluate(`(() => {const tab = hydra.workspaces.state().native.find(item => item.id === ${JSON.stringify(other)}); const r = hydra.tabs.surface(tab.nativeId).getBoundingClientRect(); return {x: r.x + 60, y: r.y + r.height - 60};})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...surface}, shell);
    await until('page received click', () => cdp.evaluate(otherPage, "document.title === 'clicked'"));
  });

  await check('dragging the title bar moves the window and saves its place', async () => {
    const before = (await windows()).find(row => row.url === origin + '/float');
    const start = await evaluate(`(() => {const bar = [...${root}.querySelectorAll('.floating-window')].find(item => item.textContent.includes('Floating notes')).querySelector('.floating-grip').getBoundingClientRect(); return {x: bar.x + bar.width / 2, y: bar.y + bar.height / 2};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...start}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...start}, shell);
    for (let step = 1; step <= 5; step++) await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: start.x - step * 60, y: start.y + step * 30}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: start.x - 300, y: start.y + 150}, shell);
    await until('position saved', async () => {const row = (await windows()).find(item => item.id === before.id); return row.x === before.x - 300 && row.y === before.y + 150;});
  });

  await check('dragging the address moves a web window; clicking it still edits the address', async () => {
    const id = (await windows()).find(row => row.url === origin + '/float').id;
    const input = `${root}.querySelector('[data-floating-id="${id}"] .address-input')`;
    const before = (await windows()).find(row => row.id === id);
    const at = await evaluate(`(() => {const r = ${input}.getBoundingClientRect(); return {x: r.x + 40, y: r.y + r.height / 2};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...at}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...at}, shell);
    for (let step = 1; step <= 4; step++) await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: at.x + step * 15, y: at.y + step * 10}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: at.x + 60, y: at.y + 40}, shell);
    await until('moved by the address', async () => {const row = (await windows()).find(item => item.id === id); return row.x === before.x + 60 && row.y === before.y + 40;});
    assert.equal(await evaluate(`${input}.getAttribute('aria-expanded')`), 'false', 'a drag does not start editing');
    await click(`[data-floating-id="${id}"] .address-input`);
    await until('click edits the address', () => evaluate(`${input}.getAttribute('aria-expanded') === 'true'`));
    const clicked = (await windows()).find(item => item.id === id);
    assert.deepEqual([clicked.x, clicked.y], [before.x + 60, before.y + 40], 'a click does not move it');
    await evaluate(`${input}.blur()`);
  });

  await check('windows resize from their left and top edges', async () => {
    const id = (await windows()).find(row => row.url === origin + '/float').id;
    const before = (await windows()).find(row => row.id === id);
    const drag = async (edge, dx, dy) => {
      const at = await evaluate(`(() => {const r = ${root}.querySelector('[data-floating-id="${id}"] .floating-edge-${edge}').getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};})()`);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...at}, shell);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...at}, shell);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: at.x + dx, y: at.y + dy}, shell);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: at.x + dx, y: at.y + dy}, shell);
    };
    await drag('w', -60, 0);
    await until('left edge resized', async () => {const row = (await windows()).find(item => item.id === id); return row.x === before.x - 60 && row.width === before.width + 60;});
    await drag('n', 0, 40);
    await until('top edge resized', async () => {const row = (await windows()).find(item => item.id === id); return row.y === before.y + 40 && row.height === before.height - 40;});
  });

  await check('an agent window is a native conversation page with no blank scroll space below its content', async () => {
    const row = (await windows()).find(row => row.url.startsWith('chrome://hydra-agent/'));
    assert.equal(await evaluate(`!!${root}.querySelector('[data-floating-id="${row.id}"] .agent-app')`), false, 'the shell no longer draws conversations');
    assert.equal(await evaluate(`!!${root}.querySelector('[data-floating-id="${row.id}"] .wb-browser-bare .wb-browser-surface')`), true);
    const target = await until('conversation page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === row.url));
    const page = await cdp.attach(target.targetId);
    const host = `document.querySelector('.agent-host')`;
    await until('agent view rendered', () => cdp.evaluate(page, `!!${host}?.querySelector('.setup, .conversation')`));
    const size = await cdp.evaluate(page, `({scroll: ${host}.scrollHeight, client: ${host}.clientHeight})`);
    assert.ok(size.scroll <= size.client + 1, `agent window scrolls ${size.scroll - size.client}px past its content`);
    // ...and still fills the window, so the composer sits at the bottom.
    const view = await cdp.evaluate(page, `${host}.querySelector('.setup, .conversation').getBoundingClientRect().height`);
    assert.ok(Math.abs(view - size.client) <= 1, `agent view is ${view}px tall in a ${size.client}px window`);
    await screenshot('03b-agent-window-native-page');
  });

  await check('windows stay fixed while a whiteboard pans underneath', async () => {
    await evaluate(`window.dispatchEvent(new Event('hydra-new-tab'))`);
    await until('launcher', () => evaluate(`${popup}?.open`));
    // The normal new-tab shortcut opens with New tab chosen.
    assert.equal(await evaluate(`${popup}.querySelector('.launcher-placement').getAttribute('aria-label')`), 'Open as a new tab');
    assert.equal(await evaluate(`${popup}.classList.contains('floating')`), false);
    await evaluate(`[...${popup}.querySelectorAll('[role="option"]')].find(row => row.textContent.includes('New whiteboard')).click()`);
    await until('whiteboard', () => evaluate(`!!${root}.querySelector('.wb-viewport')`));
    const before = await evaluate(`[...${root}.querySelectorAll('.floating-window')].map(item => item.getBoundingClientRect().toJSON())`);
    const world = () => evaluate(`${root}.querySelector('.wb-world').style.transform`);
    const panned = await world();
    // Pan the canvas with a two-finger Command drag, as whiteboard-smoke does.
    const anchor = await point('.wb-viewport');
    const emit = touches => evaluate(`window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail: ${JSON.stringify({anchor, touches, command: true, cancelled: false})}})); new Promise(requestAnimationFrame)`);
    await emit([{x: 0, y: 0}, {x: 100, y: 0}]);
    await emit([{x: 160, y: 120}, {x: 260, y: 120}]);
    await until('board panned', async () => (await world()) !== panned);
    assert.deepEqual(await evaluate(`[...${root}.querySelectorAll('.floating-window')].map(item => item.getBoundingClientRect().toJSON())`), before);
    await screenshot('04-windows-over-panned-whiteboard');
  });

  await check('minimized windows collect in a corner taskbar that expands on hover', async () => {
    for (let i = 2; i > 0; i--) {
      await click('.floating-window [aria-label="Minimize"]');
      await until('one fewer open window', async () => (await shown()).length === i - 1);
    }
    await until('both minimized', async () => (await shown()).length === 0 && (await windows()).every(row => row.minimized === 1));
    assert.equal(await evaluate(`${root}.querySelector('.floating-taskbar-count').textContent`), '2');
    await screenshot('05-taskbar-collapsed');
    const badge = await point('.floating-taskbar-badge');
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...badge}, shell);
    await until('taskbar expanded', () => evaluate(`${root}.querySelector('.floating-taskbar').classList.contains('expanded')`));
    assert.equal(await evaluate(`${root}.querySelectorAll('.floating-taskbar-item').length`), 2);
    await screenshot('06-taskbar-expanded');
    await evaluate(`[...${root}.querySelectorAll('.floating-taskbar-restore')].find(row => row.textContent.includes('Floating notes')).click()`);
    await until('restored', async () => (await shown()).includes('Floating notes'));
    assert.equal(await evaluate(`${root}.querySelector('.floating-taskbar-count').textContent`), '1');
  });

  await check('a saved web window keeps its page after restart and a whiteboard change', async () => {
    const floatPage = async () => (await cdp.send('Target.getTargets')).targetInfos.some(item => item.type === 'page' && item.url === origin + '/float');
    await stop(); await start();
    await until('restored window', async () => (await shown()).includes('Floating notes'));
    await until('restored page', floatPage);
    // Any whiteboard edit notifies the shell; it must not close floating pages.
    await evaluate(`window.dispatchEvent(new Event('hydra-new-tab'))`);
    await until('launcher', () => evaluate(`${popup}?.open`));
    await evaluate(`[...${popup}.querySelectorAll('[role="option"]')].find(row => row.textContent.includes('New whiteboard')).click()`);
    await until('whiteboard', () => evaluate(`!!${root}.querySelector('.wb-viewport')`));
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.ok(await floatPage(), 'the floating page was closed');
    assert.equal(await evaluate(`${root}.querySelector('.floating-window')?.textContent.includes('This browser was closed')`), false);
    await screenshot('07-window-after-restart');
  });

  await check('a web window pinned to a whiteboard tab moves and closes from its own controls', async () => {
    // A window removed while its content still reads it used to throw during
    // cleanup, which left every window stuck on screen, unmovable and unclosable.
    await evaluate(`(() => {window.__shellErrors = [];
      addEventListener('error', event => window.__shellErrors.push(String(event.message)));
      addEventListener('unhandledrejection', event => window.__shellErrors.push(String(event.reason?.stack || event.reason)));})()`);
    const board = await evaluate('hydra.workspaces.state().selectedId');
    assert.match(await evaluate(`hydra.database.snapshot().tabs.find(tab => tab.id === ${JSON.stringify(board)}).url`), /whiteboard/);
    await evaluate(`window.dispatchEvent(new CustomEvent('hydra-shortcut', {detail: 'new-floating-window'}))`);
    await launch(origin + '/pinned');
    const row = await until('pinned to the board', async () => (await windows()).find(item => item.url === origin + '/pinned' && item.pinnedTabId === board));
    const win = `[data-floating-id="${row.id}"]`;
    await until('board window shows', () => evaluate(`!!${root}.querySelector('${win} .wb-browser-surface')`));
    // Switching away and back remounts the pinned window.
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(other)})`);
    await until('hidden with its board', () => evaluate(`!${root}.querySelector('${win}')`));
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(board)})`);
    await until('back with its board', () => evaluate(`!!${root}.querySelector('${win} .wb-browser-surface')`));
    const start = await point(`${win} .floating-grip`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...start}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...start}, shell);
    for (let step = 1; step <= 4; step++) await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: start.x - step * 30, y: start.y + step * 20}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: start.x - 120, y: start.y + 80}, shell);
    await until('moved', async () => {const saved = (await windows()).find(item => item.id === row.id); return saved.x === row.x - 120 && saved.y === row.y + 80;});
    await screenshot('07b-window-pinned-to-whiteboard');
    await click(`${win} [aria-label="Close window"]`);
    await until('closed', async () => !(await windows()).some(item => item.id === row.id));
    await until('removed from the screen', () => evaluate(`!${root}.querySelector('${win}')`));
    // A whiteboard floating on the board's tab closes the same way.
    await evaluate(`window.dispatchEvent(new CustomEvent('hydra-shortcut', {detail: 'new-floating-window'}))`);
    await until('floating launcher', () => evaluate(`${popup}?.open && ${popup}.classList.contains('floating')`));
    await evaluate(`[...${popup}.querySelectorAll('[role="option"]')].find(row => row.textContent.includes('New whiteboard')).click()`);
    await until('launcher closed', () => evaluate(`!${popup}`));
    const sketch = await until('floating whiteboard', async () => (await windows()).find(item => item.url.includes('whiteboard') && item.pinnedTabId === board));
    await until('floating whiteboard shows', () => evaluate(`!!${root}.querySelector('[data-floating-id="${sketch.id}"] .wb-viewport')`));
    await click(`[data-floating-id="${sketch.id}"] [aria-label="Close window"]`);
    await until('whiteboard window closed', async () => !(await windows()).some(item => item.id === sketch.id));
    await until('whiteboard window removed from the screen', () => evaluate(`!${root}.querySelector('[data-floating-id="${sketch.id}"]')`));
    // The remaining window still moves after the close.
    const rest = (await windows()).find(item => item.url === origin + '/float');
    const grip = await point(`[data-floating-id="${rest.id}"] .floating-grip`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...grip}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...grip}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: grip.x + 40, y: grip.y + 30}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, x: grip.x + 40, y: grip.y + 30}, shell);
    await until('other window moved', async () => {const saved = (await windows()).find(item => item.id === rest.id); return saved.x === rest.x + 40 && saved.y === rest.y + 30;});
    await screenshot('07c-after-closing-pinned-window');
    assert.deepEqual(await evaluate('window.__shellErrors'), []);
  });

  await check('a window pinned to a tab closes with it and leaves the taskbar', async () => {
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(article)})`);
    await placement('Pin to this tab');
    const pinned = await until('pinned to article', async () => (await windows()).find(row => row.pinnedTabId === article));
    // A minimized pinned window appears in the taskbar only while its tab is open.
    await click('.floating-window [aria-label="Minimize"]');
    await until('two minimized', () => evaluate(`${root}.querySelector('.floating-taskbar-count')?.textContent === '2'`));
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(other)})`);
    await until('pinned leaves taskbar elsewhere', () => evaluate(`${root}.querySelector('.floating-taskbar-count')?.textContent === '1'`));
    await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(article)})`);
    await until('pinned window closed', async () => !(await windows()).some(row => row.id === pinned.id));
    await until('embedded page closed', async () => !(await cdp.send('Target.getTargets')).targetInfos.some(item => item.type === 'page' && item.url === origin + '/float'));
  });
  console.log('Floating window checks passed:', artifacts);
} finally {
  try {await stop();}
  finally {browserLog.end(); events.end(); server.close();}
}
