import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'tab-reorder-'));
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
  child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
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
  const filter = process.env.HYDRA_TAB_REORDER_FILTER;
  if (filter && !name.includes('mixed native') && !name.includes(filter)) {
    results.push({name, skipped: true}); console.log('SKIP', name);
    await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2)); return;
  }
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
const savedOrder = workspace => cdp.evaluate(shell, `hydra.database.snapshot().tabs.filter(tab => tab.workspaceId === ${JSON.stringify(workspace)}).map(tab => tab.id)`);
async function press(id) {
  const p = await point(row(id) + ' .tab-select');
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...p}, shell);
  return p;
}
async function move(p) {
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, ...p}, shell);
}
async function release(p) {
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...p}, shell);
  await until('drag settled', () => cdp.evaluate(shell, `!${element('.item-drag-layer')}`));
}
async function expectOrder(expected, workspace) {
  await until('saved and rendered order', async () => JSON.stringify(await domOrder()) === JSON.stringify(expected)
    && JSON.stringify(await savedOrder(workspace)) === JSON.stringify(expected));
}
async function reorder(id, target) {
  const order=await domOrder(),before=order.indexOf(id)>order.indexOf(target);
  const p = await point(row(target));
  p.y=await cdp.evaluate(shell,`(() => {const r=${element(row(target))}.getBoundingClientRect();return ${before?'r.top+2':'r.bottom-2'};})()`);
  await press(id); await move(p); await release(p);
}
try {
  await start();
  let home, board, agent, web, original;
  await check('mixed native, agent and whiteboard tabs are ready', async () => {
    home = await cdp.evaluate(shell, 'hydra.workspaces.state().workspaceId');
    web = await cdp.evaluate(shell, `hydra.workspaces.createTab('data:text/html,<title>Voicenotes</title><h1>Voicenotes</h1>')`);
    await until('native title', () => cdp.evaluate(shell, `hydra.workspaces.state().native.some(tab => tab.id === ${JSON.stringify(web.id)} && tab.title === 'Voicenotes')`));
    agent = await cdp.evaluate(shell, `(async () => {
      const id = crypto.randomUUID();
      const tab = {id, workspaceId: hydra.workspaces.state().workspaceId, url: 'hydra-agent://' + crypto.randomUUID(), title: 'Trip Integration', position: '0000000000008192'};
      await hydra.database.client.dispatch('putTabs', [tab]); return tab;
    })()`);
    await click('.new-tab');
    await click('#launcher-results [role="option"]');
    await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb')}`));
    board = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
    // Remove the startup blank tab to match a compact, mixed sidebar.
    await cdp.evaluate(shell, `(async () => {
      for (const tab of hydra.database.snapshot().tabs) {
        if (![${JSON.stringify(web.id)}, ${JSON.stringify(agent.id)}, ${JSON.stringify(board)}].includes(tab.id)) await hydra.workspaces.closeTab(tab.id);
      }
      // Keep every fixture tab in the permanent section so ordering is one list.
      const web = hydra.database.snapshot().tabs.find(tab => tab.id === ${JSON.stringify(web.id)});
      await hydra.database.client.dispatch('putTabs', [{...web, temporary: 0}]);
      await hydra.workspaces.reorderTab(${JSON.stringify(agent.id)}, ${JSON.stringify(web.id)});
    })()`);
    original = [agent.id, web.id, board];
    await expectOrder(original, home);
    await screenshot('before-drag');
  });
  await check('pointer drag animates neighbors live without writing or selecting', async () => {
    const end = await point(row(board));
    end.y=await cdp.evaluate(shell,`${element(row(board))}.getBoundingClientRect().bottom-2`);
    await press(agent.id); await move(end);
    assert.deepEqual(await domOrder(), [web.id, board, agent.id]);
    assert.deepEqual(await savedOrder(home), original);
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId'), board);
    assert.ok(await cdp.evaluate(shell, `${root}.querySelectorAll('.tab-row').length > 0 && Array.from(${root}.querySelectorAll('.tab-list > .tab-row')).some(row => row.getAnimations().length > 0)`), 'neighbors have live transform animations');
    assert.equal(await cdp.evaluate(shell, `!!${element('.item-drag-layer')}`), true);
    await screenshot('dragging-to-last');
    await release(end);
    await expectOrder([web.id, board, agent.id], home);
    assert.equal(await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId'), board, 'dropping does not activate the dragged tab');
    await screenshot('dropped-last');
  });
  await check('whiteboard and native tabs reorder to first and middle positions', async () => {
    await reorder(board, web.id);
    await expectOrder([board, web.id, agent.id], home);
    await reorder(web.id, agent.id);
    await expectOrder([board, agent.id, web.id], home);
    await reorder(board, agent.id);
    await expectOrder([agent.id, board, web.id], home);
  });
  await check('dropping in empty sidebar space places the tab last', async () => {
    const end = await point('.tab-list');
    await press(agent.id); await move(end); await release(end);
    await expectOrder([board, web.id, agent.id], home);
    await reorder(agent.id, board);
    await expectOrder([agent.id, board, web.id], home);
  });
  await check('Escape, outside drops and pointer cancellation restore saved order', async () => {
    const before = await savedOrder(home);
    const end = await point(row(web.id));
    await press(agent.id); await move(end);
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
    await release(end); await expectOrder(before, home);
    await press(agent.id); await move(end); await move({x: 700, y: end.y});
    await release({x: 700, y: end.y}); await expectOrder(before, home);
    await press(agent.id); await move(end);
    await cdp.evaluate(shell, "window.dispatchEvent(new PointerEvent('pointercancel'))");
    await release(end); await expectOrder(before, home);
  });
  await check('clicks below the drag threshold and close buttons retain their behavior', async () => {
    const p = await press(web.id);
    // Query refresh between press and release must retain the actual button node.
    await cdp.evaluate(shell, `(async () => {
      const tab = hydra.database.snapshot().tabs.find(tab => tab.id === ${JSON.stringify(web.id)});
      await hydra.database.client.dispatch('putTabs', [{...tab, title: 'Voicenotes updated'}]);
    })()`);
    await move({x: p.x + 2, y: p.y + 1}); await release({x: p.x + 2, y: p.y + 1});
    await until('native tab selected', () => cdp.evaluate(shell, `hydra.workspaces.state().selectedId === ${JSON.stringify(web.id)}`));
    await click(row(board) + ' .tab-select');
    await until('board selected', () => cdp.evaluate(shell, `hydra.workspaces.state().selectedId === ${JSON.stringify(board)}`));
    const extra = await cdp.evaluate(shell, 'hydra.workspaces.createTab("about:blank")');
    await click(row(extra.id) + ' .tab-close');
    await until('tab closed', () => cdp.evaluate(shell, `!hydra.database.snapshot().tabs.some(tab => tab.id === ${JSON.stringify(extra.id)})`));
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(board)})`);
  });
  await check('dragging onto another workspace preserves tab identity', async () => {
    await cdp.evaluate(shell, `hydra.workspaces.reorderTab(${JSON.stringify(board)}, ${JSON.stringify(web.id)})`);
    const other = await cdp.evaluate(shell, 'hydra.workspaces.createWorkspace("Reading")');
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(home)})`);
    // Workspace pills are always visible drop targets.
    await press(agent.id);
    const end = await point(`[data-workspace-id="${other.id}"]`);
    await move(end);
    assert.equal(await cdp.evaluate(shell, `${element(`[data-workspace-id="${other.id}"]`)}.hasAttribute('data-item-drop')`), true);
    await screenshot('workspace-drop-target');
    await release(end);
    await until('tab transferred', () => cdp.evaluate(shell, `hydra.database.snapshot().tabs.some(tab => tab.id === ${JSON.stringify(agent.id)} && tab.workspaceId === ${JSON.stringify(other.id)})`));
    await cdp.evaluate(shell, `hydra.workspaces.moveTab(${JSON.stringify(agent.id)}, ${JSON.stringify(home)})`);
    await expectOrder([board, web.id, agent.id], home);
    await press(agent.id); await move(await point(row(board)));
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(other.id)})`);
    await until('workspace switch cancels drag', () => cdp.evaluate(shell, `!${element('.item-drag-layer')}`));
    await release(end);
    await cdp.evaluate(shell, `hydra.workspaces.selectWorkspace(${JSON.stringify(home)})`);
    await expectOrder([board, web.id, agent.id], home);
  });
  await check('long lists scroll during drag and reduced motion skips animations', async () => {
    await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
    const extras = await cdp.evaluate(shell, `(async () => {
      const tabs = Array.from({length: 24}, (_, i) => ({id: crypto.randomUUID(), workspaceId: ${JSON.stringify(home)}, url: 'hydra-agent://' + crypto.randomUUID(), title: 'Project ' + (i + 1), position: String((i + 20) * 1024).padStart(16, '0')}));
      await hydra.database.client.dispatch('putTabs', tabs); return tabs.map(tab => tab.id);
    })()`);
    await until('long list', async () => (await domOrder()).length === 27);
    const end = await cdp.evaluate(shell, `(() => { const r = ${element('.tab-list')}.getBoundingClientRect(); return {x:r.left+80,y:r.bottom-4}; })()`);
    await press(board); await move(end);
    await until('list autoscrolls', () => cdp.evaluate(shell, `${element('.tab-list')}.scrollTop > 150`));
    assert.equal(await cdp.evaluate(shell, `Array.from(${root}.querySelectorAll('.tab-list > .tab-row')).some(row => row.getAnimations().length)`), false);
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, shell);
    await release(end);
    await cdp.evaluate(shell, `hydra.database.client.dispatch('removeTabs', ${JSON.stringify(extras)})`);
    await expectOrder([board, web.id, agent.id], home);
    await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'no-preference'}]}, shell);
  });
  await check('drop order survives a full browser restart', async () => {
    await reorder(agent.id, board);
    const expected = [agent.id, board, web.id];
    await expectOrder(expected, home);
    await stop(); await start();
    await expectOrder(expected, home);
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(board)})`);
    await screenshot('restored-order');
  });
} finally {
  await stop(); browserLog.end(); events.end();
  console.log('Artifacts:', artifacts);
}
