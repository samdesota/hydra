// Headless check for the sidebar layout: header search and menu, styled tooltips,
// filtering, favorites (tabs and extensions), the divider/New tab row, and
// workspace pills. Runs the real Hydra shell with the test extension loaded.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {root as packageRoot, repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = process.env.HYDRA_ARTIFACTS || await mkdtemp(path.join(logRoot, 'sidebar-layout-'));
await mkdir(artifacts, {recursive: true});
const profile = await mkdtemp(path.join(logRoot, 'sidebar-layout-profile-'));
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const extension = path.join(packageRoot, 'tests/extension');
const root = "document.querySelector('webui-browser-app').shadowRoot";
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
const results = [];
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`,
  `--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--hydra-debug-drag-regions', '--window-size=1200,850', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
let launchError; child.on('error', error => {launchError = error;});
const exited = new Promise(resolve => child.once('close', resolve));
child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
let cdp, shell;
async function check(name, action) {
  try {await action(); results.push({name, passed: true}); console.log('PASS', name);}
  catch (error) {await screenshot('failure').catch(() => {}); results.push({name, passed: false, error: String(error.stack)}); throw error;}
  finally {await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));}
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
}
const evaluate = expression => cdp.evaluate(shell, expression);
// Whether the window can be dragged at a point, from the latest region list the
// browser received (--hydra-debug-drag-regions); later rectangles win.
async function windowDraggableAt(x, y) {
  const lines = (await readFile(path.join(artifacts, 'browser.log'), 'utf8')).split('\n').filter(line => line.includes('HYDRA_DRAG_REGIONS'));
  assert.ok(lines.length, 'the browser logs its window-drag regions');
  let draggable = false;
  for (const [, mode, left, top, width, height] of lines.at(-1).matchAll(/(drag|no-drag):(-?\d+),(-?\d+) (\d+)x(\d+)/g)) {
    if (x >= +left && x < +left + +width && y >= +top && y < +top + +height) draggable = mode === 'drag';
  }
  return draggable;
}
async function point(selector) {
  await until(`${selector} settles`, () => evaluate(`!!${element(selector)} && !${element(selector)}.getAnimations().length`));
  return evaluate(`(() => {const r = ${element(selector)}.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};})()`);
}
const mouse = (type, p, extra = {}) => cdp.send('Input.dispatchMouseEvent', {type, ...p, ...extra}, shell);
async function click(selector) {
  const p = await point(selector);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await mouse(type, p, {button: 'left', clickCount: 1});
}
async function hover(selector) {await mouse('mouseMoved', await point(selector));}
// The navigation bar belongs to the shell, so moving there produces pointer events.
const away = () => mouse('mouseMoved', {x: 700, y: 20});
// Drags with the shared pointer drag; `target` is a selector resolved after lift,
// since drop zones (like the empty favorites target) appear only while dragging.
async function drag(source, target, {release = true} = {}) {
  const start = await point(source);
  await mouse('mouseMoved', start);
  await mouse('mousePressed', start, {button: 'left', clickCount: 1});
  await mouse('mouseMoved', {x: start.x + 8, y: start.y + 8}, {button: 'left', buttons: 1});
  await until('drag lifts', () => evaluate(`!!${element('.item-drag-layer')}`));
  // The empty favorites target appears once the drag heads above the tab list.
  if (target === '.favorites-drop') {
    await mouse('mouseMoved', {x: start.x, y: 20}, {button: 'left', buttons: 1});
    await until('favorites target revealed', () => evaluate(`!!${element('.favorites-drop')}`));
  }
  const end = await evaluate(`(() => {const r = ${element(target)}.getBoundingClientRect(); return {x: r.x + Math.min(24, r.width / 2), y: r.y + r.height / 2};})()`);
  for (const step of [.3, .6, .9, 1]) await mouse('mouseMoved', {x: start.x + (end.x - start.x) * step, y: start.y + (end.y - start.y) * step}, {button: 'left', buttons: 1});
  if (release) {
    await mouse('mouseReleased', end, {button: 'left', clickCount: 1});
    await until('drag settled', () => evaluate(`!${element('.item-drag-layer')}`));
  }
  return end;
}
const listIds = () => evaluate(`Array.from(${root}.querySelectorAll('.tab-list .tab-row')).map(row => row.dataset.tabId)`);
const favorites = () => evaluate('hydra.database.snapshot().favorites.map(row => row.id)');
const tooltip = () => evaluate(`(() => {const tip = ${element('.hydra-tooltip')}; return tip?.matches(':popover-open') ? tip.textContent : '';})()`);
try {
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type !== 'tab' && target.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
  let home, reading, docs, news, archive;
  await check('header holds the toggle, search and menu; workspaces are pills along the bottom', async () => {
    await until('startup tab saved', () => evaluate('hydra.database.snapshot().tabs.length === 1'));
    home = await evaluate('hydra.workspaces.state().workspaceId');
    const layout = await evaluate(`(() => {
      const header = ${element('.sidebar-header')}.getBoundingClientRect(), sidebar = ${element('.sidebar')}.getBoundingClientRect();
      const buttons = Array.from(${root}.querySelectorAll('.sidebar-header button')).filter(button => button.getBoundingClientRect().width);
      const bar = ${element('.workspace-bar')}.getBoundingClientRect();
      return {buttons: buttons.map(button => button.getAttribute('aria-label')), headerTop: header.top, headerRight: header.right, sidebarRight: sidebar.right,
        barBottom: bar.bottom, sidebarBottom: sidebar.bottom, selector: !!${element('.workspace-selector-trigger')}, tools: !!${element('.sidebar-tools')},
        add: getComputedStyle(${element('.workspace-add')}).opacity, current: ${element('.workspace-pill[aria-current="true"] .workspace-pill-name')}.getBoundingClientRect().width};
    })()`);
    assert.deepEqual(layout.buttons, ['Hide sidebar', 'Filter tabs', 'Extensions & More'], 'the title bar row holds the sidebar toggle, search and the menu');
    assert.equal(layout.headerTop, 0); assert.ok(Math.abs(layout.headerRight - layout.sidebarRight) < 2, 'header spans the sidebar column');
    assert.equal(layout.selector, false); assert.equal(layout.tools, false, 'no dropdown or bottom tools row');
    assert.ok(layout.sidebarBottom - layout.barBottom < 16, 'workspace pills sit at the bottom');
    assert.equal(layout.add, '1', 'New workspace is always visible');
    assert.ok(layout.current > 20, 'the current pill shows its name');
  });
  await check('an empty workspace shows only the New tab row', async () => {
    reading = (await evaluate('hydra.workspaces.createWorkspace("Reading")')).id;
    await until('reading selected', () => evaluate(`hydra.workspaces.state().workspaceId === ${JSON.stringify(reading)}`));
    await until('pill current', () => evaluate(`${element(`[data-workspace-id="${reading}"]`)}.getAttribute('aria-current') === 'true'`));
    assert.equal(await evaluate(`!!${element('.tab-section-divider')}`), false, 'no divider without tabs');
    assert.equal(await evaluate(`${root}.querySelectorAll('.tab-list > :is(.tab-row, .folder-row, .new-tab)').length`), 1);
    await away(); await screenshot('empty-workspace');
    archive = (await evaluate(`hydra.workspaces.createTab('data:text/html,<title>Docs archive</title><h1>Archive</h1>')`)).id;
    await evaluate(`hydra.workspaces.selectWorkspace(${JSON.stringify(home)})`);
    await until('home selected', () => evaluate(`hydra.workspaces.state().workspaceId === ${JSON.stringify(home)}`));
  });
  await check('the divider appears with tabs and New tab sits under it', async () => {
    const blank = await evaluate(`hydra.database.snapshot().tabs.find(tab => tab.workspaceId === ${JSON.stringify(home)}).id`);
    docs = (await evaluate(`hydra.workspaces.createTab('data:text/html,<title>Project docs</title><h1>Docs</h1>')`)).id;
    news = (await evaluate(`hydra.workspaces.createTab('data:text/html,<title>Morning news</title><h1>News</h1>')`)).id;
    await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(blank)})`);
    await until('rows', async () => JSON.stringify(await listIds()) === JSON.stringify([docs, news]));
    const order = await evaluate(`Array.from(${root}.querySelectorAll('.tab-list > *')).map(node => node.matches('.tab-section-divider') ? 'divider' : node.matches('.new-tab') ? 'new' : node.dataset.tabId)`);
    assert.deepEqual(order.filter(Boolean), ['divider', 'new', docs, news]);
    // The rule sits midway between the row above it and New tab below it.
    await evaluate(`hydra.workspaces.moveItems({kind: 'move', ids: [${JSON.stringify(docs)}], workspaceId: ${JSON.stringify(home)}, containerId: null, beforeId: null, temporary: false})`);
    await until('docs kept', () => evaluate(`${element(`.tab-list > [data-tab-id="${docs}"]`)}?.dataset.section === 'permanent'`));
    const gaps = await evaluate(`(() => {const rule = ${element('.tab-section-rule')}.getBoundingClientRect(), above = ${element(`.tab-list > [data-tab-id="${docs}"]`)}.getBoundingClientRect(), below = ${element('.tab-list .new-tab')}.getBoundingClientRect();
      return {above: rule.top - above.bottom, below: below.top - rule.bottom};})()`);
    assert.ok(Math.abs(gaps.above - gaps.below) < 1, JSON.stringify(gaps));
    await evaluate(`hydra.workspaces.moveItems({kind: 'move', ids: [${JSON.stringify(docs)}], workspaceId: ${JSON.stringify(home)}, containerId: null, beforeId: ${JSON.stringify(news)}, temporary: true})`);
    await until('docs back', async () => JSON.stringify(await listIds()) === JSON.stringify([docs, news]));
    await away(); await screenshot('sidebar');
  });
  await check('sidebar controls show styled tooltips', async () => {
    await hover('.sidebar-search-trigger');
    await until('search tooltip', async () => (await tooltip()) === 'Filter tabs');
    assert.equal(await evaluate(`${element('.sidebar-search-trigger')}.hasAttribute('title')`), false, 'native titles are replaced');
    await screenshot('tooltip');
    await hover(`[data-workspace-id="${reading}"]`);
    await until('pill tooltip', async () => (await tooltip()) === 'Reading');
    await hover('.workspace-add');
    await until('new workspace tooltip', async () => (await tooltip()) === 'New workspace');
    await away(); await until('tooltip hides', async () => (await tooltip()) === '');
    // Over an embedded page the shell sees no pointer events; the tooltip times out.
    await hover('.sidebar-menu-trigger');
    await until('menu tooltip', async () => (await tooltip()) === 'Extensions & More');
    // Tab rows don't show their addresses as tooltips.
    assert.equal(await evaluate(`${root}.querySelector('.tab-list .tab-select[data-tooltip], .tab-list .tab-select[title]')`), null);
    // Over the embedded page CDP can wait indefinitely for the page's input acknowledgement;
    // the check here is the shell's idle timeout, so don't block on that reply.
    mouse('mouseMoved', {x: 700, y: 500}).catch(() => {});
    await until('tooltip times out over page content', async () => (await tooltip()) === '', 6000);
  });
  await check('search filters the sidebar and points to other workspaces', async () => {
    await click('.sidebar-search-trigger');
    await until('search focused', () => evaluate(`${root}.activeElement?.matches('.sidebar-search input')`));
    await cdp.send('Input.insertText', {text: 'docs'}, shell);
    await until('filtered', async () => JSON.stringify(await listIds()) === JSON.stringify([docs]));
    assert.equal(await evaluate(`!!${element('.tab-section-divider')} || !!${element('.tab-list .new-tab')}`), false, 'filtering hides the divider and New tab');
    assert.match(await evaluate(`${element('.sidebar-search-elsewhere')}.textContent`), /1 match in Reading/);
    await away(); await screenshot('filtered');
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
    await until('filter cleared', async () => (await listIds()).length === 2 && !(await evaluate(`!!${element('.sidebar-search')}`)));
    // Focus returns to the search button; ⌘F reopens the filter while the sidebar has focus.
    await until('focus restored', () => evaluate(`${root}.activeElement?.matches('.sidebar-search-trigger')`));
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'f', code: 'KeyF', modifiers: 4, windowsVirtualKeyCode: 70}, shell);
    await until('⌘F opens the filter', () => evaluate(`${root}.activeElement?.matches('.sidebar-search input')`));
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
    await until('filter closed', () => evaluate(`!${element('.sidebar-search')}`));
  });
  await check('dragging a tab into Favorites keeps it with this workspace', async () => {
    const end = await drag(`.tab-list [data-tab-id="${docs}"] .tab-select`, '.favorites-drop', {release: false});
    await until('favorite preview', () => evaluate(`!!${element(`.favorite-tile[data-drag-id="${docs}"]`)}`));
    await screenshot('dragging-to-favorites');
    await mouse('mouseReleased', end, {button: 'left', clickCount: 1});
    await until('drag settled', () => evaluate(`!${element('.item-drag-layer')}`));
    await until('favorite saved', async () => JSON.stringify(await favorites()) === JSON.stringify([docs]));
    assert.deepEqual(await listIds(), [news], 'favorites leave the list');
    await hover(`.favorite-tile[data-drag-id="${docs}"] .favorite-select`);
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(await tooltip(), '', 'favorite tooltips wait longer than other controls');
    await until('favorite tooltip', async () => (await tooltip()) === 'Project docs');
    await away();
    assert.equal(await evaluate(`hydra.database.snapshot().favorites[0].workspaceId`), home);
    // Each workspace has its own favorites.
    await evaluate(`hydra.workspaces.selectWorkspace(${JSON.stringify(reading)})`);
    await until('reading selected', () => evaluate(`hydra.workspaces.state().workspaceId === ${JSON.stringify(reading)}`));
    await until('no favorites here', () => evaluate(`!${element('.favorite-tile')}`));
    await away(); await screenshot('favorites-other-workspace');
    await evaluate(`hydra.workspaces.selectWorkspace(${JSON.stringify(home)})`);
    await until('home selected', () => evaluate(`hydra.workspaces.state().workspaceId === ${JSON.stringify(home)}`));
    await click(`.favorite-tile[data-drag-id="${docs}"] .favorite-select`);
    await until('favorite selected', () => evaluate(`hydra.workspaces.state().selectedId === ${JSON.stringify(docs)}`));
  });
  let extensionId;
  await check('the menu hosts extensions, which drag into Favorites and back out', async () => {
    await click('.sidebar-menu-trigger');
    await until('menu open', () => evaluate(`${element('#hydra-sidebar-menu')}.matches(':popover-open')`));
    await until('extension listed', () => evaluate(`!!${element('.sidebar-menu-extension webui-browser-extension')}`));
    extensionId = await evaluate(`${element('.sidebar-menu-extension')}.dataset.dragId`);
    assert.match(await evaluate(`${element('.sidebar-menu-extension-name')}.textContent`), /Hydra compatibility probe/);
    const items = await evaluate(`Array.from(${root}.querySelectorAll('#hydra-sidebar-menu > button')).map(button => button.textContent.trim())`);
    assert.deepEqual(items, ['Manage extensions', 'History', 'Downloads', 'Settings']);
    await screenshot('menu');
    // Patch 0030: extension context menus are drawn by the shell, with Hydra's items first.
    if (await evaluate(`typeof ${element('#extensionsBar')}.handler?.getContextMenu === 'function'`)) {
      const p = await point('.sidebar-menu-extension');
      for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, p, {button: 'right', clickCount: 1});
      await until('shell extension menu', () => evaluate(`${element('.extension-menu')}.matches(':popover-open')`));
      const labels = await evaluate(`Array.from(${root}.querySelectorAll('.extension-menu button')).map(button => button.textContent.trim())`);
      assert.equal(labels[0], 'Add to favorites');
      assert.ok(labels.some(label => /Manage extension/i.test(label)), labels.join(', '));
      assert.ok(!labels.some(label => /toolbar/i.test(label)), 'Pin to toolbar is replaced by favorites');
      await screenshot('extension-context-menu');
      // Submenus open as flyouts beside the menu, styled like its other rows.
      await until('submenu row', () => evaluate(`!!${element('.extension-menu-sub > button')}`));
      await hover('.extension-menu-sub > button');
      await until('submenu flyout', () => evaluate(`!!${element('.extension-menu-panel')}`));
      const flyout = await evaluate(`(() => {const menu = ${element('.extension-menu')}.getBoundingClientRect(), panel = ${element('.extension-menu-panel')}.getBoundingClientRect(), row = ${element('.extension-menu-panel button')};
        return {beside: panel.left >= menu.right - 1 || panel.right <= menu.left + 1, labels: Array.from(${root}.querySelectorAll('.extension-menu-panel button')).map(b => b.textContent.trim()), padding: getComputedStyle(row).paddingTop};})()`);
      assert.ok(flyout.beside, 'the submenu opens beside the menu'); assert.deepEqual(flyout.labels, ['Probe docs', 'Probe feedback']);
      assert.equal(flyout.padding, '8px', 'submenu rows use the menu row style');
      await screenshot('extension-submenu');
      await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
      await click('.sidebar-menu-trigger');
      await until('menu open', () => evaluate(`${element('#hydra-sidebar-menu')}.matches(':popover-open')`));
    } else {results.push({name: 'shell extension context menu', skipped: true, reason: 'binary predates patch 0030'}); console.log('SKIP shell extension context menu: binary predates patch 0030');}
    await drag('.sidebar-menu-extension', `.favorite-tile[data-drag-id="${docs}"]`);
    const favoriteId = `${home}/${extensionId}`;
    await until('extension favorite', async () => JSON.stringify(await favorites()) === JSON.stringify([favoriteId, docs]));
    await until('tile hosts the extension button', () => evaluate(`!!${element(`.favorite-tile[data-drag-id="${favoriteId}"] webui-browser-extension`)}`));
    assert.equal(await evaluate(`${element('#hydra-sidebar-menu')}.matches(':popover-open')`), false, 'the menu steps aside for the drag');
    await away(); await screenshot('extension-favorite');
    // Patch 0034: until the browser has sent every extension, a favorite extension keeps
    // its tile and the menu says it is loading. Reload the shell with the bar's updates
    // held back so that state is observable, then release them.
    if (await evaluate(`'initialized' in ${element('#extensionsBar')}`)) {
      await check('extensions still loading keep their favorites and say so in the menu', async () => {
        assert.equal(await evaluate(`${element('#extensionsBar')}.hasAttribute('initialized')`), true, 'the bar reports the full list');
        await cdp.send('Page.enable', {}, shell);
        const {identifier} = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {source: `(() => {
          const held = []; let release; window.__releaseExtensions = () => {release = true; held.splice(0).forEach(run => run());};
          const define = customElements.define.bind(customElements);
          customElements.define = (name, type, options) => {
            if (name === 'webui-browser-extensions-bar') {
              // Hold back new buttons and the reflected 'initialized' attribute the shell reads.
              const added = type.prototype.actionsAddedOrUpdated, set = Element.prototype.setAttribute;
              type.prototype.actionsAddedOrUpdated = function (...args) {release ? added.apply(this, args) : held.push(() => added.apply(this, args));};
              type.prototype.setAttribute = function (name, value) {release || name !== 'initialized' ? set.call(this, name, value) : held.push(() => set.call(this, name, value));};
            }
            return define(name, type, options);
          };
        })()`}, shell);
        await cdp.send('Page.reload', {}, shell);
        await until('reloaded shell', () => evaluate("document.documentElement.dataset.hydraReady === 'true' && !!window.hydra && !!window.__releaseExtensions"));
        await cdp.send('Page.removeScriptToEvaluateOnNewDocument', {identifier}, shell);
        await until('placeholder tile', () => evaluate(`!!${element(`.favorite-tile[data-drag-id="${favoriteId}"] .extension-loading`)}`));
        assert.equal(await evaluate(`!!${element('webui-browser-extension')}`), false, 'no extension has arrived yet');
        await away(); await screenshot('extension-favorite-loading');
        await click('.sidebar-menu-trigger');
        await until('menu open', () => evaluate(`${element('#hydra-sidebar-menu')}.matches(':popover-open')`));
        assert.equal(await evaluate(`${element('#hydra-sidebar-menu .sidebar-menu-note')}.textContent`), 'Loading extensions…');
        await screenshot('menu-loading');
        await evaluate(`${element('#hydra-sidebar-menu')}.hidePopover()`);
        await evaluate('window.__releaseExtensions()');
        await until('tile hosts the extension again', () => evaluate(`!!${element(`.favorite-tile[data-drag-id="${favoriteId}"] webui-browser-extension`)} && !${element('.extension-loading')}`));
        await click('.sidebar-menu-trigger');
        await until('menu loaded', () => evaluate(`${element('#hydra-sidebar-menu .sidebar-menu-note')}?.textContent === 'All extensions are in Favorites.'`));
        await evaluate(`${element('#hydra-sidebar-menu')}.hidePopover()`);
        await away(); await screenshot('extension-favorite-loaded');
      });
    } else {results.push({name: 'extensions loading state', skipped: true, reason: 'binary predates patch 0034'}); console.log('SKIP extensions loading state: binary predates patch 0034');}
    const tile =`.favorite-tile[data-drag-id="${favoriteId}"]`;
    const popupTargets = async () => (await cdp.send('Target.getTargets')).targetInfos.filter(info =>
      info.type !== 'tab' && info.url === `chrome-extension://${extensionId}/popup.html`);
    await evaluate(`(() => {
      window.extensionClickCount = 0;
      ${element(tile + ' webui-browser-extension')}.shadowRoot.querySelector('cr-button')
        .addEventListener('click', () => window.extensionClickCount++);
    })()`);
    for (const [name, x, y] of [['left', 2, null], ['right', -2, null], ['top', null, 2], ['bottom', null, -2], ['icon', null, null]]) {
      await check(`pinned extension opens once from ${name}`, async () => {
        const p = await evaluate(`(() => {const r = ${element(tile)}.getBoundingClientRect();
          return {x: r.x + (${x} === null ? r.width / 2 : ${x} < 0 ? r.width + ${x} : ${x}),
            y: r.y + (${y} === null ? r.height / 2 : ${y} < 0 ? r.height + ${y} : ${y})};})()`);
        const before = await evaluate('window.extensionClickCount');
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await mouse(type, p, {button: 'left', clickCount: 1});
        const targets = await until('extension popup', async () => {const rows = await popupTargets(); return rows.length ? rows : null;});
        assert.equal(targets.length, 1);
        const popup = await cdp.attach(targets[0].targetId);
        await until('popup content', () => cdp.evaluate(popup, "document.querySelector('h1')?.textContent === 'Extension popup works'"));
        assert.equal(await evaluate('window.extensionClickCount'), before + 1, 'one native activation per click');
        if (name === 'left') {
          await screenshot('extension-padding-click');
          const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, popup);
          const file = path.join(artifacts, 'extension-popup.png');
          await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
        }
        await cdp.send('Target.closeTarget', {targetId: targets[0].targetId});
        await until('popup closed', async () => (await popupTargets()).length === 0);
      });
    }
    const clicksBeforeDrag = await evaluate('window.extensionClickCount');
    await drag(`.favorite-tile[data-drag-id="${favoriteId}"]`, `.tab-list [data-tab-id="${news}"]`);
    await until('extension unpinned', async () => JSON.stringify(await favorites()) === JSON.stringify([docs]));
    await until('extension back in the menu', () => evaluate(`!!${element(`.sidebar-menu-extension[data-drag-id="${extensionId}"] webui-browser-extension`)}`));
    assert.equal(await evaluate('window.extensionClickCount'), clicksBeforeDrag, 'dragging does not activate the extension');
    assert.equal((await popupTargets()).length, 0, 'dragging does not open a popup');
  });
  await check('dragging a favorite back into the list removes it from Favorites', async () => {
    // Dropping on the divider keeps the tab above it (dropping on a tab's middle would nest it).
    await drag(`.favorite-tile[data-drag-id="${docs}"]`, '.tab-section-divider');
    await until('favorite removed', async () => (await favorites()).length === 0);
    await until('tab back in the list, kept', async () => JSON.stringify(await listIds()) === JSON.stringify([docs, news]));
    assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(tab => tab.id === ${JSON.stringify(docs)}).temporary`), 0);
  });
  await check('pills switch workspaces and open workspace actions', async () => {
    await click(`[data-workspace-id="${reading}"]`);
    await until('reading selected', () => evaluate(`hydra.workspaces.state().workspaceId === ${JSON.stringify(reading)}`));
    await until('reading list', async () => JSON.stringify(await listIds()) === JSON.stringify([archive]));
    const p = await point(`[data-workspace-id="${home}"]`);
    for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, p, {button: 'right', clickCount: 1});
    await until('pill menu', () => evaluate(`${element('.workspace-pill-menu')}.matches(':popover-open')`));
    assert.match(await evaluate(`${element('.workspace-pill-menu')}.textContent`), /Edit workspace…Remove workspace…/);
    await screenshot('workspace-menu');
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
    await click(`[data-workspace-id="${home}"]`);
    await until('home selected', () => evaluate(`hydra.workspaces.state().workspaceId === ${JSON.stringify(home)}`));
    await away(); await screenshot('final');
  });
  await check('the favorites grid uses 3 to 6 columns that fill the sidebar', async () => {
    const columns = () => evaluate(`(() => {const grid = ${element('.favorites-grid')}; return {count: getComputedStyle(grid).gridTemplateColumns.split(' ').length, tiles: grid.children.length, width: grid.getBoundingClientRect().width, tile: grid.firstElementChild.getBoundingClientRect().width};})()`);
    const add = async n => {for (let i = 0; i < n; i++) {
      const tab = await evaluate(`hydra.workspaces.createTab('data:text/html,<title>Fav ${Math.random()}</title>')`);
      await evaluate(`hydra.workspaces.moveItems({kind: 'favorite', id: ${JSON.stringify(tab.id)}, workspaceId: ${JSON.stringify(home)}, beforeId: null})`);
    }};
    const expect = async (tiles, count) => until(`${tiles} favorites in ${count} columns`, async () => {const c = await columns(); return c.tiles === tiles && c.count === count;});
    await add(1); await expect(1, 3);
    await add(4); await expect(5, 5);
    const five = await columns();
    assert.ok(Math.abs(five.tile * 5 + 6 * 4 - five.width) < 2, 'five tiles fill the row');
    await away(); await screenshot('favorites-five');
    // Seven favorites wrap: six columns at most on a wide sidebar, five at the default width.
    await add(2);
    await evaluate(`document.querySelector('webui-browser-app').style.setProperty('--hydra-sidebar-width', '300px')`);
    await expect(7, 6);
    await screenshot('favorites-wide');
    await evaluate(`document.querySelector('webui-browser-app').style.removeProperty('--hydra-sidebar-width')`);
    await expect(7, 5);
    // A thin sidebar drops columns, never below three, and tiles keep a minimum size.
    await evaluate(`document.querySelector('webui-browser-app').style.setProperty('--hydra-sidebar-width', '200px')`);
    await until('narrow columns', async () => {const c = await columns(); return c.count < 6 && c.count >= 3 && c.tile >= 32;});
    await screenshot('favorites-narrow');
    await evaluate(`document.querySelector('webui-browser-app').style.removeProperty('--hydra-sidebar-width')`);
  });
  await check('shortcuts registered at runtime run from native events and shell keys', async () => {
    // Headless DevTools key injection does not reliably pass through Chromium's
    // keyboard pre-handler, so the native table is covered by the headed
    // capture-shortcut check (workspace-smoke --headed); here, its event.
    await evaluate(`window.__probe = [];
      hydra.shortcuts.register({id: 'smoke-probe', keys: 'Meta+Shift+KeyJ', label: 'Probe', run: () => __probe.push('run')})`);
    await evaluate(`window.dispatchEvent(new CustomEvent('hydra-shortcut', {detail: 'smoke-probe'}))`);
    assert.deepEqual(await evaluate('__probe'), ['run']);
    // Keys typed in the shell itself run it once, and a held key doesn't repeat it or type.
    await click('.sidebar-search-trigger');
    await until('search focused', () => evaluate(`${root}.activeElement?.matches('.sidebar-search input')`));
    const key = {type: 'rawKeyDown', key: 'J', code: 'KeyJ', windowsVirtualKeyCode: 74, modifiers: 12};
    await cdp.send('Input.dispatchKeyEvent', key, shell);
    await cdp.send('Input.dispatchKeyEvent', {...key, autoRepeat: true}, shell);
    await cdp.send('Input.dispatchKeyEvent', {...key, type: 'keyUp'}, shell);
    await until('probe ran from the key', () => evaluate('__probe.length === 2'));
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(await evaluate('__probe.length'), 2);
    assert.equal(await evaluate(`${element('.sidebar-search input')}.value`), '', 'the field did not receive the key');
    assert.equal(await evaluate("hydra.shortcuts.display('toggle-sidebar')"), '⌘B');
    await click('.sidebar-search-clear');
    await until('filter closed', () => evaluate(`!${element('.sidebar-search')}`));
  });
  await check('the sidebar collapses, peeks from the left edge, and slides away', async () => {
    const state = () => evaluate(`(() => {
      const host = document.querySelector('webui-browser-app'), panel = ${element('.sidebar-panel')}, nav = ${element('.pane-bars .navigation-bar')}.getBoundingClientRect();
      const box = panel.getBoundingClientRect(), style = getComputedStyle(panel);
      return {collapsed: host.hasAttribute('hydra-sidebar-collapsed'), offset: getComputedStyle(host).getPropertyValue('--hydra-sidebar').trim(),
        main: ${element('#main')}.getBoundingClientRect().left, navLeft: Math.round(nav.left), backLeft: Math.round(${element('.pane-bars .navigation-bar button')}.getBoundingClientRect().left),
        peeking: panel.classList.contains('peeking'), visible: style.visibility === 'visible' && box.right > 0, panelRight: Math.round(box.right),
        sidebarRight: Math.round(${element('#hydra-sidebar')}.getBoundingClientRect().right),
        toggles: ${root}.querySelectorAll('.sidebar-toggle').length};
    })()`);
    const toggle = await evaluate(`${element('.sidebar-header .sidebar-toggle')}.getBoundingClientRect().left`);
    assert.ok(toggle >= 76 && toggle < 90, `the toggle sits right of the traffic lights (${toggle})`);
    const expanded = await state();
    assert.equal(expanded.backLeft - expanded.navLeft, 8, 'the address bar is inset like its right side');
    assert.equal(expanded.collapsed, false); assert.ok(expanded.main > 200, JSON.stringify(expanded));
    // Record the native traffic-light requests (headless windows have none to look at).
    await evaluate(`window.__controls = []; const send = chrome.send.bind(chrome);
      chrome.send = (name, args) => {if (name === 'hydraSetWindowControls') __controls.push(args[1]); return send(name, args);}`);
    await click('.sidebar-header .sidebar-toggle');
    await until('collapsed', async () => (await state()).collapsed);
    await until('traffic lights hidden', () => evaluate('JSON.stringify(__controls) === "[false]"'));
    let collapsed = await state();
    assert.equal(collapsed.offset, '0px'); assert.equal(collapsed.main, 0, 'content takes the full width');
    assert.equal(collapsed.navLeft, 0); assert.equal(collapsed.backLeft, 8, 'the address bar starts at the window edge, still inset');
    assert.equal(collapsed.visible, false); assert.equal(collapsed.toggles, 1, 'only the sidebar header has a toggle');
    const edge = await evaluate(`(() => {const r = ${element('.sidebar-edge')}.getBoundingClientRect(); return [r.left, r.top, r.width];})()`);
    assert.deepEqual(edge, [0, 40, 12], 'a 12px hover strip runs down the left edge below the title bar');
    await away(); await screenshot('sidebar-collapsed');
    // Crossing the edge quickly (as when leaving the window) does not reveal it.
    // (Both moves go out back to back; tests/sidebar-collapse.test.ts covers the exact timing.)
    await Promise.all([mouse('mouseMoved', {x: 2, y: 300}), mouse('mouseMoved', {x: 700, y: 20})]);
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal((await state()).peeking, false, 'a quick crossing does not peek');
    // Resting at the edge slides it in over the content.
    await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'no-preference'}]}, shell);
    await mouse('mouseMoved', {x: 2, y: 300});
    await until('peeking', async () => (await state()).peeking, 2000);
    assert.ok(await evaluate(`${element('.sidebar-panel')}.getAnimations().length > 0`), 'the sidebar slides in');
    await screenshot('sidebar-peeking-mid-slide');
    await until('slid in', () => evaluate(`!${element('.sidebar-panel')}.getAnimations().length`));
    const peeking = await state();
    assert.equal(peeking.visible, true); assert.ok(Math.abs(peeking.panelRight - expanded.sidebarRight) < 3 && peeking.sidebarRight === expanded.sidebarRight, JSON.stringify(peeking));
    assert.equal(peeking.main, 0, 'peeking overlays the content without resizing it');
    // The window drags from the peeking header between its buttons and beside the traffic lights.
    await until('peeking header drags the window', async () => await windowDraggableAt(130, 20) && await windowDraggableAt(40, 20) && !await windowDraggableAt(168, 20));
    await mouse('mouseMoved', {x: 120, y: 300});
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal((await state()).peeking, true, 'it stays while the pointer is over it');
    await screenshot('sidebar-peeking');
    // macOS takes the pointer over the header's window-drag area, which the shell
    // sees as leaving; that keeps the sidebar until the pointer shows up elsewhere.
    await evaluate(`${element('.sidebar-panel')}.dispatchEvent(new PointerEvent('pointerleave', {clientX: 130, clientY: 20}))`);
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal((await state()).peeking, true, 'it stays while the pointer is over its drag area');
    // Leaving hides it after a short delay.
    await mouse('mouseMoved', {x: 700, y: 20});
    assert.equal((await state()).peeking, true, 'not hidden immediately');
    await until('slid away', async () => !(await state()).peeking, 2000);
    assert.deepEqual(await evaluate('__controls'), [false, true, false], 'the traffic lights return while it peeks');
    await until('hidden', async () => !(await state()).visible, 2000);
    await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
    // The toggle in the peeking sidebar pins it open.
    await mouse('mouseMoved', {x: 2, y: 300});
    await until('peeking again', async () => (await state()).peeking, 2000);
    await click('.sidebar-header .sidebar-toggle');
    await until('pinned', async () => !(await state()).collapsed);
    assert.equal((await state()).main, expanded.main);
    // ⌘B expands it again.
    await click('.sidebar-header .sidebar-toggle');
    await until('collapsed again', async () => (await state()).collapsed && !(await state()).peeking);
    await cdp.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66, modifiers: 4}, shell);
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66, modifiers: 4}, shell);
    await until('expanded by shortcut', async () => !(await state()).collapsed);
    await until('traffic lights shown', () => evaluate('__controls.at(-1) === true'));
    const restored = await state();
    assert.equal(restored.offset, expanded.offset); assert.equal(restored.main, expanded.main); assert.equal(restored.visible, true);
    // Pages reach the shortcut as a hydra-shortcut event from the native table.
    await evaluate(`window.dispatchEvent(new CustomEvent('hydra-shortcut', {detail: 'toggle-sidebar'}))`);
    await until('collapsed by native event', async () => (await state()).collapsed);
    await evaluate(`window.dispatchEvent(new CustomEvent('hydra-shortcut', {detail: 'toggle-sidebar'}))`);
    await until('expanded again', async () => !(await state()).collapsed);
    await away(); await screenshot('sidebar-expanded');
  });
  await check('two-finger swipes crossfade between workspaces with the fingers', async () => {
    await evaluate(`hydra.workspaces.updateWorkspace(${JSON.stringify(reading)}, {name: 'Reading', emoji: '', hue: 30})`);
    await evaluate(`hydra.workspaces.selectWorkspace(${JSON.stringify(home)})`);
    await until('home selected', () => evaluate(`hydra.workspaces.state().workspaceId === ${JSON.stringify(home)}`));
    const at = await point('.tab-list');
    const wheel = async deltaX => cdp.send('Input.dispatchMouseEvent', {type: 'mouseWheel', ...at, deltaX, deltaY: 0}, shell);
    const sample = () => evaluate(`(() => {const r = ${root}, preview = r.querySelector('.sidebar-swipe-preview');
      const pill = id => r.querySelector('[data-workspace-id="' + id + '"] .workspace-pill-name').getBoundingClientRect().width;
      return {preview: preview ? Number(getComputedStyle(preview).opacity) : null, current: Number(getComputedStyle(r.querySelector('#hydra-sidebar .tab-list')).opacity),
        hue: Number(document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue')), home: pill(${JSON.stringify(home)}), reading: pill(${JSON.stringify(reading)})};})()`);
    for (let i = 0; i < 4; i++) await wheel(25);
    const halfway = await sample();
    assert.ok(halfway.preview > .3 && halfway.preview < .6, JSON.stringify(halfway));
    assert.ok(Math.abs(halfway.preview + halfway.current - 1) < .02, 'the two sidebars crossfade');
    // 250 → 30 goes the short way around, through 360.
    assert.ok(halfway.hue > 250 || halfway.hue < 30, `the hue blends the short way: ${halfway.hue}`);
    assert.ok(halfway.home > 0 && halfway.reading > 0, 'both pills are partly open');
    // Going back follows the fingers back. A headless screenshot can outlast the
    // gesture's 140 ms settle delay, so it waits until this part is checked.
    for (let i = 0; i < 3; i++) await wheel(-20);
    const back = await sample();
    assert.ok(back.preview < halfway.preview && back.home > halfway.home && back.reading < halfway.reading, JSON.stringify(back));
    await screenshot('swipe-partway');
    // Releasing short of the threshold springs back to the current workspace.
    await until('cancelled', async () => (await sample()).preview === null);
    assert.equal(await evaluate('hydra.workspaces.state().workspaceId'), home);
    // A longer swipe commits once released, and the target pill opens once, never twice.
    await evaluate(`(() => {const name = ${root}.querySelector('[data-workspace-id="${reading}"] .workspace-pill-name'); window.__pill = [];
      const t0 = performance.now(); const tick = () => {window.__pill.push(name.getBoundingClientRect().width); if (performance.now() - t0 < 1500) requestAnimationFrame(tick);}; requestAnimationFrame(tick);})()`);
    for (let i = 0; i < 8; i++) await wheel(25);
    await until('switched by swipe', () => evaluate(`hydra.workspaces.state().workspaceId === ${JSON.stringify(reading)}`));
    await until('swipe settled', async () => (await sample()).preview === null);
    await new Promise(resolve => setTimeout(resolve, 1600));
    const widths = await evaluate('window.__pill');
    const dips = widths.filter((width, i) => i && width < widths[i - 1] - .5);
    assert.deepEqual(dips, [], `the target pill only grows: ${widths.map(Math.round).join(',')}`);
    const done = await sample();
    assert.equal(done.hue, 30); assert.equal(done.current, 1); assert.equal(done.home, 0);
    await until('reading list shown', async () => JSON.stringify(await listIds()) === JSON.stringify([archive]));
    // Lifting the fingers (patch 0024's trackpad events) ends the swipe at once, while
    // momentum wheel events keep arriving; they must neither delay it nor start a new swipe.
    const lift = () => evaluate(`window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail: {touches: []}}))`);
    const touch = () => evaluate(`window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail: {touches: [{id: '1'}, {id: '2'}]}}))`);
    await touch();
    for (let i = 0; i < 8; i++) await wheel(-25);
    const lifted = Date.now(); await lift();
    const momentum = (async () => {for (let i = 0; i < 20; i++) {await wheel(-6); await new Promise(resolve => setTimeout(resolve, 40));}})();
    await until('switched on lift', () => evaluate(`hydra.workspaces.state().workspaceId === ${JSON.stringify(home)}`));
    const elapsed = Date.now() - lifted;
    assert.ok(elapsed < 700, `the switch starts when the fingers lift, not after momentum (${elapsed} ms)`);
    await momentum;
    await until('settled after momentum', async () => (await sample()).preview === null);
    assert.equal(await evaluate('hydra.workspaces.state().workspaceId'), home, 'momentum does not start another swipe');
  });
  console.log(artifacts);
} finally {
  const kill = setTimeout(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');}, 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); browserLog.end(); events.end();}
}
