// Headless check for permanent and temporary sidebar sections: creation defaults,
// dragging across the divider, and clearing temporary tabs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = process.env.HYDRA_ARTIFACTS || await mkdtemp(path.join(logRoot, 'tab-sections-'));
await mkdir(artifacts, {recursive: true});
const profile = await mkdtemp(path.join(logRoot, 'tab-sections-profile-'));
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
const element = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
const results = [];
const child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`,
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1200,850', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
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
async function point(selector, edge = 'center') {
  await until('control settles', () => cdp.evaluate(shell, `!!${element(selector)} && !${element(selector)}.getAnimations().length`));
  return cdp.evaluate(shell, `(() => {const r = ${element(selector)}.getBoundingClientRect(); return {x: r.x + r.width / 2, y: ${edge === 'top' ? 'r.top + 3' : 'r.y + r.height / 2'}};})()`);
}
async function click(selector) {
  const p = await point(selector);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...p}, shell);
}
// Chromium acknowledges closeNodes before renderer beforeunload work finishes.
// Slow handlers without preventDefault exercise that gap without a prompt.
async function slowClose(id) {
  const url = await cdp.evaluate(shell, `hydra.database.snapshot().tabs.find(tab => tab.id === ${JSON.stringify(id)}).url`);
  const target = await until('page ready for delayed close', async () => (await cdp.send('Target.getTargets')).targetInfos.find(tab => tab.type === 'page' && tab.url === url));
  const page = await cdp.attach(target.targetId);
  await until('page loaded before installing unload handler', () => cdp.evaluate(page, "document.readyState === 'complete'"));
  await cdp.evaluate(page, `window.onbeforeunload = () => {const end = performance.now() + 300; while (performance.now() < end) {}}`, true);
}
const sections = () => cdp.evaluate(shell, `(() => {
  const nodes = Array.from(${root}.querySelectorAll('.tab-list > .tab-row, .tab-list > .tab-section-divider'));
  const split = nodes.findIndex(node => node.matches('.tab-section-divider'));
  const ids = list => list.map(node => node.dataset.tabId);
  return {permanent: ids(nodes.slice(0, split)), temporary: ids(nodes.slice(split + 1))};
})()`);
const saved = () => cdp.evaluate(shell, `Object.fromEntries(hydra.database.snapshot().tabs.map(tab => [tab.id, tab.temporary === 1]))`);
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
try {
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type !== 'tab' && target.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
  let docs, news, board;
  await check('new tabs open temporary; new whiteboards open permanent', async () => {
    // Drop the startup blank tab so the sidebar only shows fixture tabs.
    await until('startup tab saved', () => cdp.evaluate(shell, 'hydra.database.snapshot().tabs.length === 1'));
    const blank = await cdp.evaluate(shell, 'hydra.database.snapshot().tabs[0].id');
    docs = (await cdp.evaluate(shell, `hydra.workspaces.createTab('data:text/html,<title>Project docs</title><h1>Docs</h1>')`)).id;
    news = (await cdp.evaluate(shell, `hydra.workspaces.createTab('data:text/html,<title>Morning news</title><h1>News</h1>')`)).id;
    await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(blank)})`);
    await click('.new-tab');
    await click('#launcher-results [role="option"]');
    await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb')}`));
    board = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
    await until('sections render', async () => {const s = await sections(); return same(s.permanent, [board]) && same(s.temporary, [docs, news]);});
    const flags = await saved();
    assert.equal(flags[board], false); assert.equal(flags[docs], true); assert.equal(flags[news], true);
    assert.equal(await cdp.evaluate(shell, `!!${element('.tab-section-clear')}`), true, 'Clear shows when temporary tabs exist');
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 600, y: 400}, shell);
    await screenshot('sections');
  });
  await check('dropping just above or below the divider picks a section, without outlining it', async () => {
    // News moves to just below the line: the top of the temporary section.
    const drag = async (id, edge) => {
      const start = await point(`.tab-list > [data-tab-id="${id}"] .tab-select`);
      const end = await cdp.evaluate(shell, `(() => {const r = ${element('.tab-section-divider')}.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.top + r.height * ${edge}};})()`);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...start}, shell);
      await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...start}, shell);
      for (const step of [0.3, 0.7, 1]) await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: end.x, y: start.y + (end.y - start.y) * step}, shell);
      return end;
    };
    const below = await drag(news, .8);
    await until('below-line preview', async () => JSON.stringify((await sections()).temporary) === JSON.stringify([news, docs]));
    assert.equal(await cdp.evaluate(shell, `!!${root}.querySelector('[data-item-drop]')`), false, 'the divider is never outlined');
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...below}, shell);
    await until('drag settled', () => cdp.evaluate(shell, `!${element('.item-drag-layer')}`));
    await until('news first among temporary tabs', async () => JSON.stringify((await sections()).temporary) === JSON.stringify([news, docs]));
    assert.equal((await saved())[news], true);
    // Docs moves to just above the line: the end of the kept section.
    const end = await drag(docs, .2);
    await until('above-line preview', async () => (await sections()).permanent.includes(docs));
    assert.equal(await cdp.evaluate(shell, `!!${root}.querySelector('[data-item-drop]')`), false, 'the divider is never outlined');
    assert.equal((await saved())[docs], true, 'previews do not write');
    await screenshot('dragging-to-permanent');
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...end}, shell);
    await until('drag settled', () => cdp.evaluate(shell, `!${element('.item-drag-layer')}`));
    await until('saved section', async () => (await saved())[docs] === false);
    const s = await sections();
    assert.deepEqual(s.permanent, [board, docs], 'divider drops append to the permanent section');
    assert.deepEqual(s.temporary, [news]);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 600, y: 400}, shell);
    await screenshot('kept');
  });
  await check('Clear closes temporary tabs only', async () => {
    const extra = await cdp.evaluate(shell, `(async () => {
      const other = await hydra.workspaces.createTab('data:text/html,<title>Another temporary tab</title>');
      const child = await hydra.workspaces.createTab('data:text/html,<title>News child</title>', 'News child', ${JSON.stringify(news)});
      return [other.id, child.id];
    })()`);
    for (const id of [news, ...extra]) await slowClose(id);
    // Clear is revealed on hover; the rule spans the divider otherwise.
    const ruleWidth = () => cdp.evaluate(shell, `${element('.tab-section-rule')}.getBoundingClientRect().width / ${element('.tab-section-divider')}.getBoundingClientRect().width`);
    const clearOpacity = () => cdp.evaluate(shell, `getComputedStyle(${element('.tab-section-clear')}).opacity`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 600, y: 400}, shell);
    await until('Clear hidden', async () => await clearOpacity() === '0');
    assert.ok(await ruleWidth() > 0.85, 'rule stretches across the divider when not hovered');
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...await point('.tab-section-divider')}, shell);
    await until('Clear revealed on hover', async () => await clearOpacity() === '1');
    await screenshot('divider-hover');
    await click('.tab-section-clear');
    await until('temporary cleared', async () => (await sections()).temporary.length === 0);
    const s = await sections();
    assert.deepEqual(s.permanent, [board, docs]); assert.deepEqual(s.temporary, []);
    assert.equal(await cdp.evaluate(shell, `!!${element('[role="alert"]')}`), false);
    assert.equal(await cdp.evaluate(shell, `!!${element('.tab-section-clear')}`), false, 'Clear hides with no temporary tabs');
    assert.equal(await cdp.evaluate(shell, `!!${element('.tab-section-divider')}`), true, 'divider stays as a drop target');
    await screenshot('cleared');
  });
  await check('closing a parent closes all native subtabs without errors', async () => {
    for (let round = 0; round < 3; round++) {
      const ids = await cdp.evaluate(shell, `(async () => {
        const parent = await hydra.workspaces.createTab('data:text/html,<title>Parent ${round}</title>');
        const ids = [parent.id];
        for (let i = 0; i < 3; i++) ids.push((await hydra.workspaces.createTab('data:text/html,<title>Child ${round}-' + i + '</title>', 'Child', parent.id)).id);
        return ids;
      })()`);
      for (const id of ids) await slowClose(id);
      await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(ids[0])})`);
      await until('all delayed group tabs closed', () => cdp.evaluate(shell, `!hydra.database.snapshot().tabs.some(tab => ${JSON.stringify(ids)}.includes(tab.id))`));
    }
    assert.equal(await cdp.evaluate(shell, `!!${element('[role="alert"]')}`), false);
  });
  await check('Clear closes the final native tabs and keeps the shell usable', async () => {
    await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(docs)})`);
    await cdp.evaluate(shell, `(async () => {
      for (let i = 0; i < 4; i++) await hydra.workspaces.createTab('data:text/html,<title>Temporary</title>');
    })()`);
    await click('.tab-section-clear');
    await until('all native tabs closed', async () => (await sections()).temporary.length === 0);
    assert.equal(await cdp.evaluate(shell, `!!${element('[role="alert"]')}`), false);
    assert.deepEqual((await sections()).permanent, [board]);
    const opened = await cdp.evaluate(shell, `hydra.workspaces.createTab('about:blank')`);
    await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(opened.id)})`);
  });
  console.log(artifacts);
} finally {
  const kill = setTimeout(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');}, 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); browserLog.end(); events.end();}
}
