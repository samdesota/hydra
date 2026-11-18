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
const artifacts = await mkdtemp(path.join(logRoot, 'tab-folders-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
let child, exited, cdp, shell;
let launches = 0;
const results = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--restore-last-session',
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1200,850', ...(launches++ === 0 ? ['about:blank'] : [])], {stdio: ['ignore', 'pipe', 'pipe']});
  let launchError;
  child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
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
  catch (error) {await screenshot('failure').catch(() => {}); results.push({name, passed: false, error: String(error.stack)}); throw error;}
  finally {await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));}
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);
}
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
async function point(selector) {
  await until('control settles', () => cdp.evaluate(shell, `!!${element(selector)} && !${element(selector)}.closest('.tab-row')?.getAnimations().length`));
  return cdp.evaluate(shell, `(() => {const node = ${element(selector)}; if (!node) throw new Error('Missing control'); const r = node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
}
async function click(selector) {
  const p = await point(selector);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...p}, shell);
}
const row = id => `.tab-list > [data-tab-id="${id}"]`;
const domOrder = () => cdp.evaluate(shell, `Array.from(${root}.querySelectorAll('.tab-list > .tab-row'), node => node.dataset.tabId)`);
async function move(p) {
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, ...p}, shell);
}
async function release(p) {
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...p}, shell);
  await until('drag settled', () => cdp.evaluate(shell, `!${element('.item-drag-layer')}`));
}
async function modifiedClick(selector, modifiers = 0, button = 'left') {
  const p = await point(selector);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, shell);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button, clickCount: 1, modifiers, ...p}, shell);
}
async function key(key, code, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code, modifiers, windowsVirtualKeyCode: {Escape: 27, Enter: 13, F2: 113, g: 71}[key]}, shell);
}
const folderRow = id => `[data-folder-id="${id}"]`;
const snapshot = () => cdp.evaluate(shell, 'hydra.database.snapshot()');
// Dropping inside a folder needs a rightward drag (`shift` px); straight drags reorder.
const NEST = 40;
async function dragTo(source, destination, shift = 0) {
  const p = await point(source);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...p}, shell);
  const end = await point(destination);
  end.x += shift;
  await move(end); await release(end);
}
try {
  await start();
  let home, ids, folder, empty;
  await check('Shift and Command selection groups tabs without activating them', async () => {
    home = await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId');
    ids = await cdp.evaluate(shell, `(async () => {
      const rows = ['Overview', 'Design notes', 'API reference', 'Release checklist', 'Later'].map((title, i) => ({id: crypto.randomUUID(), workspaceId: hydra.workspaces.state().workspaceId, url: 'hydra-agent://' + crypto.randomUUID(), title, position: String((i + 1) * 1024).padStart(16, '0')}));
      for (const tab of hydra.database.snapshot().tabs) await hydra.workspaces.closeTab(tab.id);
      await hydra.database.client.dispatch('putTabs', rows); return rows.map(row => row.id);
    })()`);
    await until('five rows', async () => (await domOrder()).length === 5);
    await click(row(ids[0]) + ' .tab-select');
    await until('single tab active', () => cdp.evaluate(shell, `hydra.workspaces.state().selectedId === ${JSON.stringify(ids[0])}`));
    await screenshot('single-selected-tab');
    await key('Escape', 'Escape');
    const activeBefore = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
    await modifiedClick(row(ids[0]) + ' .tab-select', 4);
    await modifiedClick(row(ids[2]) + ' .tab-select', 8);
    await modifiedClick(row(ids[4]) + ' .tab-select', 4);
    assert.deepEqual(await cdp.evaluate(shell, `Array.from(${root}.querySelectorAll('.multi-selected'), row => row.dataset.tabId)`), [ids[0], ids[1], ids[2], ids[4]]);
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId'), activeBefore);
    await screenshot('selected-tabs');
    await key('g', 'KeyG', 4);
    await until('group created', async () => (await snapshot()).folders.length === 1);
    folder = (await snapshot()).folders[0].id;
    await until('name editor', () => cdp.evaluate(shell, `${root}.activeElement?.classList.contains('folder-name-input')`));
    await cdp.send('Input.insertText', {text: 'Research'}, shell); await key('Enter', 'Enter');
    await until('name saved', async () => (await snapshot()).folders[0].name === 'Research');
    assert.equal((await snapshot()).folderTabs.length, 4);
    await screenshot('grouped-tabs');
  });
  await check('label clicks toggle folders and double-click renames without changing expansion', async () => {
    const selector = folderRow(folder) + ' .folder-name';
    await modifiedClick(selector);
    await until('label collapses', async () => (await snapshot()).folders[0].collapsed === 1);
    assert.equal(await cdp.evaluate(shell, `!!${element('.folder-name-input')}`), false);
    await modifiedClick(selector);
    await until('label expands', async () => (await snapshot()).folders[0].collapsed === 0);
    const p = await point(selector);
    for (const clickCount of [1, 2]) {
      if (clickCount === 2) await new Promise(resolve => setTimeout(resolve, 350));
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount, ...p}, shell);
      }
    }
    await until('slower repeated clicks expand again', async () => (await snapshot()).folders[0].collapsed === 0);
    assert.equal(await cdp.evaluate(shell, `!!${element('.folder-name-input')}`), false);
    for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount, ...p}, shell);
    }
    await until('double-click rename focused', () => cdp.evaluate(shell, `${root}.activeElement?.classList.contains('folder-name-input')`));
    await until('expansion preserved', async () => (await snapshot()).folders[0].collapsed === 0);
    await cdp.send('Input.insertText', {text: 'Cancelled'}, shell); await key('Escape', 'Escape');
    assert.equal((await snapshot()).folders[0].name, 'Research');
    await key('F2', 'F2');
    await until('keyboard rename', () => cdp.evaluate(shell, `${root}.activeElement?.classList.contains('folder-name-input')`));
    await cdp.send('Input.insertText', {text: 'Project research'}, shell);
    await screenshot('inline-rename');
    await key('Enter', 'Enter');
    await until('renamed', async () => (await snapshot()).folders[0].name === 'Project research');
  });
  await check('renaming survives metadata refresh, saves on blur, and rejects empty names', async () => {
    await key('F2', 'F2');
    await until('rename focused', () => cdp.evaluate(shell, `${root}.activeElement?.classList.contains('folder-name-input')`));
    await cdp.send('Input.insertText', {text: 'Reading list'}, shell);
    await cdp.evaluate(shell, `(async () => {const tab = hydra.database.snapshot().tabs[0]; await hydra.database.client.dispatch('putTabs', [{...tab, title: tab.title + ' updated'}]);})()`);
    assert.equal(await cdp.evaluate(shell, `${element('.folder-name-input')}.value`), 'Reading list');
    await click('.new-tab');
    await until('blur saved', async () => (await snapshot()).folders[0].name === 'Reading list');
    await key('Escape', 'Escape');
    await cdp.evaluate(shell, `${element(folderRow(folder) + ' .folder-name')}.focus()`); await key('F2', 'F2');
    await until('empty name editor focused', () => cdp.evaluate(shell, `${root}.activeElement?.classList.contains('folder-name-input')`));
    await cdp.send('Input.insertText', {text: '   '}, shell); await key('Enter', 'Enter');
    assert.equal((await snapshot()).folders[0].name, 'Reading list');
  });
  await check('sidebar background context menu creates an empty folder', async () => {
    const p = await cdp.evaluate(shell, `(() => {const r = ${element('.tab-list')}.getBoundingClientRect(); return {x:r.left+80,y:r.bottom-15};})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'right', clickCount: 1, ...p}, shell);
    await until('context menu', () => cdp.evaluate(shell, `${element('.sidebar-menu')}.matches(':popover-open')`));
    await screenshot('sidebar-menu');
    await click('.sidebar-menu button');
    await until('empty folder', async () => (await snapshot()).folders.length === 2);
    empty = (await snapshot()).folders.find(row => row.id !== folder).id;
    await until('empty folder editor focused', () => cdp.evaluate(shell, `${root}.activeElement?.classList.contains('folder-name-input')`));
    await cdp.send('Input.insertText', {text: 'Inbox'}, shell); await key('Enter', 'Enter');
  });
  await check('dragging selected tabs into collapsed folders and back out preserves identity', async () => {
    await click(folderRow(empty) + ' .folder-toggle');
    await until('folder collapsed', async () => (await snapshot()).folders.find(row => row.id === empty)?.collapsed === 1);
    await screenshot('open-and-closed-folders');
    await modifiedClick(row(ids[0]) + ' .tab-select', 4);
    await modifiedClick(row(ids[1]) + ' .tab-select', 4);
    // A straight drag onto the folder does not offer to drop inside it.
    const straight = await point(row(ids[0]) + ' .tab-select');
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...straight}, shell);
    await move({x: straight.x, y: straight.y + 9});
    await move({x: straight.x, y: (await point(folderRow(empty))).y});
    assert.equal(await cdp.evaluate(shell, `!!${element('[data-item-drop]')}`), false, 'straight drag does not target the folder');
    await screenshot('folder-straight-drag');
    await key('Escape', 'Escape'); await release(straight);
    await dragTo(row(ids[0]) + ' .tab-select', folderRow(empty), NEST);
    await until('batch moved', async () => (await snapshot()).folderTabs.filter(row => row.folderId === empty).length === 2);
    await click(folderRow(empty) + ' .folder-toggle');
    await key('Escape', 'Escape');
    const p = await point(row(ids[0]) + ' .tab-select');
    const end = await cdp.evaluate(shell, `(() => {const r = ${element('.tab-list')}.getBoundingClientRect(); return {x:r.left+80,y:r.bottom-15};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...p}, shell);
    await move(end); await release(end);
    await until('tab moved out', async () => !(await snapshot()).folderTabs.some(row => row.id === ids[0]));
    // The folder's last child: straight down stays inside, dragging left drops after the folder.
    async function dragLastChild(dx, name) {
      const from = await point(row(ids[1]) + ' .tab-select');
      const box = await cdp.evaluate(shell, `(() => {const r = ${element(row(ids[1]))}.getBoundingClientRect(); return {bottom:r.bottom,height:r.height};})()`);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...from}, shell);
      const end = {x: from.x + dx, y: box.bottom - box.height / 4};
      await move({x: from.x, y: from.y + 9}); await move(end);
      await screenshot(name); await release(end);
    }
    await dragLastChild(0, 'folder-last-child-straight');
    assert.equal((await snapshot()).folderTabs.find(row => row.id === ids[1])?.folderId, empty, 'straight drag keeps the last child inside');
    await dragLastChild(-12, 'folder-last-child-outdent');
    await until('last child outdented', async () => !(await snapshot()).folderTabs.some(row => row.id === ids[1]));
    {
      const state = await snapshot();
      const roots = [...state.folders.filter(f => !state.folderTabs.some(t => t.id === f.id)), ...state.tabs.filter(t => !t.parentTabId && !state.folderTabs.some(r => r.id === t.id))].sort((a, b) => a.position - b.position);
      const at = roots.findIndex(r => r.id === empty);
      assert.equal(roots[at + 1]?.id, ids[1], 'outdented tab lands right after its folder');
    }
    await cdp.evaluate(shell, `hydra.workspaces.moveSidebarItems({ids:[${JSON.stringify(ids[1])}], workspaceId:${JSON.stringify(home)}, folderId:${JSON.stringify(empty)}, beforeId:null})`);
    await until('last child restored', async () => (await snapshot()).folderTabs.some(row => row.id === ids[1] && row.folderId === empty));
    assert.equal((await snapshot()).tabs.length, 5);
    await screenshot('folders-after-moves');
  });
  await check('whole folders reorder and transfer between workspaces with their contents', async () => {
    const start = await point(folderRow(empty) + ' .folder-name');
    const end = await cdp.evaluate(shell, `(() => {const r = ${element(folderRow(folder))}.getBoundingClientRect(); return {x:r.left+80,y:r.top+2};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...start}, shell);
    await move(end); await release(end);
    await until('folder reordered', async () => (await snapshot()).folders[0].id === empty);
    const other = await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Archive")');
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(home)})`);
    await dragTo(folderRow(empty) + ' .folder-name', `[data-workspace-id="${other.id}"]`);
    await until('folder transferred', async () => (await snapshot()).folders.find(row => row.id === empty)?.workspaceId === other.id);
    assert.equal((await snapshot()).tabs.find(row => row.id === ids[1]).workspaceId, other.id);
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(other.id)})`);
    await dragTo(folderRow(empty) + ' .folder-name', `[data-workspace-id="${home}"]`);
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(home)})`);
    await until('folder returned', async () => (await snapshot()).folders.find(row => row.id === empty)?.workspaceId === home);
  });
  await check('folder order and contents survive restart', async () => {
    const expected = await snapshot();
    await stop(); await start();
    assert.deepEqual((await snapshot()).folders, expected.folders);
    assert.deepEqual((await snapshot()).folderTabs, expected.folderTabs);
    await screenshot('folders-restored');
  });
  await check('context menus rename and remove folders and close the right-clicked tab', async () => {
    await modifiedClick(folderRow(folder) + ' .folder-name', 0, 'right');
    await screenshot('folder-context-menu');
    assert.equal(await cdp.evaluate(shell, `!!${element('.sidebar-close-tab')}`), false);
    await click('.sidebar-rename-folder');
    await until('context rename focused', () => cdp.evaluate(shell, `${root}.activeElement?.classList.contains('folder-name-input')`));
    await cdp.send('Input.insertText', {text: 'Renamed from menu'}, shell); await key('Enter', 'Enter');
    await until('context rename saved', async () => (await snapshot()).folders.find(row => row.id === folder)?.name === 'Renamed from menu');
    await modifiedClick(folderRow(folder) + ' .folder-name', 0, 'right');
    await click('.sidebar-remove-folder');
    await until('context removal dialog', () => cdp.evaluate(shell, `${element('#hydra-remove-folder')}.open`));
    await key('Escape', 'Escape');
    await until('context removal canceled', () => cdp.evaluate(shell, `!${element('#hydra-remove-folder')}.open`));
    const tab = await cdp.evaluate(shell, `hydra.workspaces.createTab('data:text/html,<title>Close from menu</title>')`);
    await until('context tab visible', () => cdp.evaluate(shell, `!!${element(`[data-tab-id="${tab.id}"]`)}`));
    await modifiedClick(`[data-tab-id="${tab.id}"] .tab-select`, 0, 'right');
    await screenshot('tab-context-menu');
    assert.equal(await cdp.evaluate(shell, `!!${element('.sidebar-rename-folder')}`), false);
    await click('.sidebar-close-tab');
    await until('context tab closed', async () => !(await snapshot()).tabs.some(row => row.id === tab.id));
  });
  await check('folder X confirms removal, can cancel, and keeps tabs when requested', async () => {
    const before = await snapshot();
    await click(folderRow(folder) + ' .folder-close');
    await until('removal dialog', () => cdp.evaluate(shell, `${element('#hydra-remove-folder')}.open`));
    await screenshot('remove-folder-dialog');
    await key('Escape', 'Escape');
    await until('dialog dismissed and focus restored', () => cdp.evaluate(shell, `!${element('#hydra-remove-folder')}.open && ${root}.activeElement === ${element(folderRow(folder) + ' .folder-close')}`));
    assert.deepEqual((await snapshot()).folders, before.folders);
    await click(folderRow(folder) + ' .folder-close');
    await until('removal dialog reopened', () => cdp.evaluate(shell, `${element('#hydra-remove-folder')}.open`));
    await click('.folder-remove-keep');
    await until('folder removed', async () => !(await snapshot()).folders.some(row => row.id === folder));
    assert.equal((await snapshot()).tabs.length, before.tabs.length);
    assert.ok(!(await snapshot()).folderTabs.some(row => row.folderId === folder));
    await screenshot('folder-removed-tabs-kept');
  });
  await check('remove folder and close tabs closes both native pages and internal tabs', async () => {
    const web = await cdp.evaluate(shell, `hydra.workspaces.createTab('data:text/html,<title>Close with folder</title><h1>Close with folder</h1>')`);
    await cdp.evaluate(shell, `hydra.workspaces.moveSidebarItems({ids:[${JSON.stringify(web.id)}], workspaceId:${JSON.stringify(home)}, folderId:${JSON.stringify(empty)}, beforeId:null})`);
    const memberIds = (await snapshot()).folderTabs.filter(row => row.folderId === empty).map(row => row.id);
    const before = (await snapshot()).tabs.length;
    await click(folderRow(empty) + ' .folder-close');
    await until('close tabs dialog', () => cdp.evaluate(shell, `${element('#hydra-remove-folder')}.open`));
    await click('.folder-remove-all');
    await until('folder and tabs removed', async () => {
      const state = await snapshot(); return !state.folders.some(row => row.id === empty) && !state.tabs.some(row => memberIds.includes(row.id));
    });
    assert.equal((await snapshot()).tabs.length, before - memberIds.length);
    assert.equal(await cdp.evaluate(shell, `hydra.workspaces.state().native.some(tab => tab.id === ${JSON.stringify(web.id)})`), false);
    await screenshot('folder-and-tabs-removed');
  });
  let outer, inner, deep, nestedTabs;
  await check('Command-G creates a folder inside the selected tabs parent', async () => {
    nestedTabs = (await snapshot()).tabs.map(row => row.id);
    outer = await cdp.evaluate(shell, `hydra.workspaces.createFolder(${JSON.stringify(nestedTabs.slice(0, 3))})`);
    await cdp.evaluate(shell, `hydra.workspaces.updateFolder(${JSON.stringify(outer)}, {name:'Project'})`);
    await key('Escape', 'Escape');
    await modifiedClick(row(nestedTabs[0]) + ' .tab-select', 4);
    await modifiedClick(row(nestedTabs[1]) + ' .tab-select', 4);
    await key('g', 'KeyG', 4);
    await until('nested folder created', async () => (await snapshot()).folders.length === 2);
    inner = (await snapshot()).folders.find(row => row.id !== outer).id;
    assert.equal((await snapshot()).folderTabs.find(row => row.id === inner)?.folderId, outer);
    await until('nested name focused', () => cdp.evaluate(shell, `${root}.activeElement?.classList.contains('folder-name-input')`));
    await cdp.send('Input.insertText', {text: 'Research'}, shell); await key('Enter', 'Enter');
    await screenshot('nested-grouping');
  });
  await check('navigation expands every collapsed ancestor and reveals the selected tab', async () => {
    for (const id of [inner, outer]) await cdp.evaluate(shell, `hydra.workspaces.updateFolder(${JSON.stringify(id)}, {collapsed:1})`);
    await until('nested tab hidden', () => cdp.evaluate(shell, `!${element(row(nestedTabs[0]))}`));
    await screenshot('navigation-folders-collapsed');
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(nestedTabs[0])})`);
    await until('selected nested tab visible', () => cdp.evaluate(shell, `!!${element(row(nestedTabs[0]) + '.selected')}`));
    for (const id of [outer, inner]) assert.equal((await snapshot()).folders.find(folder => folder.id === id).collapsed, 0);
    await screenshot('navigation-folders-expanded');
  });
  await check('folders drag into other folders, reject cycles, and move back to root', async () => {
    deep = await cdp.evaluate(shell, 'hydra.workspaces.createFolder([])');
    await cdp.evaluate(shell, `hydra.workspaces.updateFolder(${JSON.stringify(deep)}, {name:'Sources'})`);
    await dragTo(folderRow(deep) + ' .folder-toggle', folderRow(inner) + ' .folder-name', NEST);
    await until('folder nested', async () => (await snapshot()).folderTabs.find(row => row.id === deep)?.folderId === inner);
    await screenshot('three-folder-levels');
    const before = (await snapshot()).folderTabs;
    await dragTo(folderRow(outer) + ' .folder-name', folderRow(deep) + ' .folder-name', NEST);
    assert.deepEqual((await snapshot()).folderTabs, before, 'ancestor cannot enter descendant');
    const p = await point(folderRow(deep) + ' .folder-name');
    const end = await cdp.evaluate(shell, `(() => {const r = ${element('.tab-list')}.getBoundingClientRect(); return {x:r.left+80,y:r.bottom-15};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...p}, shell);
    await move(end); await release(end);
    await until('folder unnested', async () => !(await snapshot()).folderTabs.some(row => row.id === deep));
    await dragTo(folderRow(deep) + ' .folder-name', folderRow(inner) + ' .folder-name', NEST);
    await click(folderRow(outer) + ' .folder-toggle');
    await until('descendants hidden', () => cdp.evaluate(shell, `!${element(folderRow(inner))} && !${element(folderRow(deep))}`));
    await click(folderRow(outer) + ' .folder-toggle');
    await until('descendants shown', () => cdp.evaluate(shell, `!!${element(folderRow(deep))}`));
  });
  await check('nested insertion uses the ghost preview and preserves sibling order', async () => {
    const p = await point(row(nestedTabs[3]) + ' .tab-select');
    const end = await cdp.evaluate(shell, `(() => {const r = ${element(folderRow(deep))}.getBoundingClientRect(); return {x:r.left+80,y:r.top-1};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...p}, shell);
    await move(end);
    assert.equal(await cdp.evaluate(shell, `!!${element('.item-drag-ghost')}`), true);
    assert.equal(await cdp.evaluate(shell, `!!${element('.item-drag-line')}`), false);
    await screenshot('nested-insertion-preview');
    await release(end);
    await until('nested tab inserted', async () => (await snapshot()).folderTabs.find(row => row.id === nestedTabs[3])?.folderId === inner);
    const state = await snapshot();
    assert.ok(state.tabs.find(row => row.id === nestedTabs[3]).position < state.folders.find(row => row.id === deep).position);
  });
  await check('nested folder trees move between workspaces and survive restart', async () => {
    const destination = await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Nested archive")');
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(home)})`);
    await dragTo(folderRow(outer) + ' .folder-name', `[data-workspace-id="${destination.id}"]`);
    await until('tree moved', async () => (await snapshot()).folders.every(row => row.workspaceId === destination.id));
    assert.ok((await snapshot()).tabs.every(row => row.workspaceId === destination.id));
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(destination.id)})`);
    const expected = await snapshot(); await stop(); await start();
    assert.deepEqual((await snapshot()).folderTabs, expected.folderTabs);
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(destination.id)})`);
    await until('nested rows restored', () => cdp.evaluate(shell, `!!${element(folderRow(deep))}`));
    await screenshot('nested-folders-restored');
  });
  await check('Move to transfers the selection and only the context tab when it is unselected', async () => {
    const destination = await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Multi move destination")');
    const source = await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Multi move source")');
    const tabs = [];
    for (const title of ['First selected', 'Second selected', 'Unselected']) {
      tabs.push(await cdp.evaluate(shell, `hydra.workspaces.createTab('hydra-agent://' + crypto.randomUUID(), ${JSON.stringify(title)})`));
    }
    async function chooseDestination(id) {
      await modifiedClick(row(id) + ' .tab-select', 0, 'right');
      await click('.sidebar-move-trigger');
      await until('multi move submenu open', () => cdp.evaluate(shell, `${element('.sidebar-move-menu')}.matches(':popover-open')`));
    }
    await click(row(tabs[0].id) + ' .tab-select');
    await modifiedClick(row(tabs[1].id) + ' .tab-select', 4);
    await chooseDestination(tabs[0].id);
    await screenshot('multi-move-selection');
    await click(`[data-move-workspace-id="${destination.id}"]`);
    await until('selected tabs moved', async () => {
      const state = await snapshot();
      return tabs.slice(0, 2).every(tab => state.tabs.find(row => row.id === tab.id)?.workspaceId === destination.id);
    });
    assert.deepEqual(await domOrder(), tabs.slice(0, 2).map(tab => tab.id));
    assert.equal((await snapshot()).tabs.find(row => row.id === tabs[2].id).workspaceId, source.id);
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId'), tabs[0].id);
    await screenshot('multi-move-destination');
    await modifiedClick(row(tabs[1].id) + ' .tab-select', 4);
    // Keep a different tab selected while opening the unselected tab's menu.
    await chooseDestination(tabs[0].id);
    await click(`[data-move-workspace-id="${source.id}"]`);
    await until('unselected context tab moved alone', async () => (await snapshot()).tabs.find(row => row.id === tabs[0].id)?.workspaceId === source.id);
    assert.equal((await snapshot()).tabs.find(row => row.id === tabs[1].id).workspaceId, destination.id);
  });
  await check('Move to submenu transfers tabs and nested folders and follows the destination', async () => {
    const destination = await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Move destination")');
    const existing = await cdp.evaluate(shell, `hydra.workspaces.createTab('hydra-agent://' + crypto.randomUUID(), 'Existing destination tab')`);
    const source = await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Move source")');
    await click('.new-tab'); await key('Enter', 'Enter');
    await until('real whiteboard created', () => cdp.evaluate(shell, `!!${element('.wb')}`));
    const tab = await cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(tab => tab.id === hydra.workspaces.state().selectedId)`);
    const folder = await cdp.evaluate(shell, `hydra.workspaces.createFolder([${JSON.stringify(tab.id)}])`);
    await modifiedClick(row(tab.id) + ' .tab-select', 0, 'right');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...await point('.sidebar-move-trigger')}, shell);
    await until('move submenu opens on hover', () => cdp.evaluate(shell, `${element('.sidebar-move-menu')}.matches(':popover-open')`));
    assert.equal(await cdp.evaluate(shell, `${element(`[data-move-workspace-id="${source.id}"]`)}.disabled`), true);
    await screenshot('move-tab-submenu');
    await click(`[data-move-workspace-id="${destination.id}"]`);
    await until('moved tab selected', () => cdp.evaluate(shell, `hydra.workspaces.state().workspaceId === ${JSON.stringify(destination.id)} && hydra.workspaces.state().selectedId === ${JSON.stringify(tab.id)}`));
    // The tab left a folder, so it stays permanent above the temporary existing tab.
    assert.deepEqual(await domOrder(), [tab.id, existing.id]);
    assert.ok(!(await snapshot()).folderTabs.some(row => row.id === tab.id));
    await screenshot('moved-tab-destination');
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(source.id)})`);
    const child = await cdp.evaluate(shell, `hydra.workspaces.createTab('data:text/html,<title>Project notes</title><h1>Project notes</h1>', 'Project notes')`);
    await cdp.evaluate(shell, `hydra.workspaces.moveSidebarItems({ids:[${JSON.stringify(child.id)}], workspaceId:${JSON.stringify(source.id)}, folderId:${JSON.stringify(folder)}, beforeId:null})`);
    const nested = await cdp.evaluate(shell, `hydra.workspaces.createFolder([${JSON.stringify(child.id)}], ${JSON.stringify(folder)})`);
    await cdp.evaluate(shell, `hydra.workspaces.updateFolder(${JSON.stringify(folder)}, {name:'Project folder'});`);
    await cdp.evaluate(shell, `hydra.workspaces.updateFolder(${JSON.stringify(nested)}, {name:'Nested folder', collapsed:1});`);
    await modifiedClick(folderRow(folder) + ' .folder-name', 0, 'right');
    await cdp.evaluate(shell, `${element('.sidebar-move-trigger')}.focus()`);
    await key('ArrowRight', 'ArrowRight');
    await until('keyboard submenu focus', () => cdp.evaluate(shell, `${element('.sidebar-move-menu')}.contains(${root}.activeElement)`));
    await key('ArrowLeft', 'ArrowLeft');
    assert.equal(await cdp.evaluate(shell, `${root}.activeElement === ${element('.sidebar-move-trigger')}`), true);
    await key('ArrowRight', 'ArrowRight');
    await screenshot('move-folder-submenu');
    await click(`[data-move-workspace-id="${destination.id}"]`);
    await until('moved folder destination', () => cdp.evaluate(shell, `hydra.workspaces.state().workspaceId === ${JSON.stringify(destination.id)} && hydra.workspaces.state().selectedId === ${JSON.stringify(child.id)}`));
    assert.equal((await snapshot()).folders.find(row => row.id === nested).collapsed, 0);
    assert.equal((await snapshot()).folderTabs.find(row => row.id === nested).folderId, folder);
    assert.equal((await snapshot()).tabs.find(row => row.id === child.id).workspaceId, destination.id);
    await screenshot('moved-folder-destination');
    const expected = await snapshot(); await stop(); await start();
    assert.deepEqual((await snapshot()).folders, expected.folders);
    assert.deepEqual((await snapshot()).folderTabs, expected.folderTabs);
  });

} finally {
  await stop(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);
}
