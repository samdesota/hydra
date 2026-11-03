import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';
import {viewerFixture} from './whiteboard-viewer-fixture.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
let child, exited, cdp, shell;
let launches = 0;
const viewer = await viewerFixture();
const results = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--restore-last-session',
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,950', ...(launches++ === 0 ? ['about:blank'] : [])], {stdio: ['ignore', 'pipe', 'pipe']});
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
  await cdp.evaluate(shell, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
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

try {
  await start();
  await click('.new-tab');
  await until('popup', () => cdp.evaluate(shell, `${element('.new-tab-popup')}?.open`));
  await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}, shell);
  await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb')}`));
  const boardTab = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
  const origin = await point('.wb-viewport');
  for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount,...origin},shell);
  await until('card', async () => (await board()).cards.length === 1);
  const card = (await board()).cards[0];
  const selector = `[data-card-id="${card.id}"]`;
  const source = '# Clothes you like but don’t reach for\n\nPieces worth wearing more often.\n\n| Item | What works | What stops you |\n| :--- | :---: | ---: |\n| White corduroy trousers | Like the item itself | Unsure what goes with them |\n| Patterned short-sleeve button-down | **Love the pattern** | Try a graphic tee |\n| Striped shirt | Love it | Two sizes too big |\n\n## Emerging questions\n\n- How to combine individual pieces into outfits.\n- Which pieces need tailoring?';
  await check('pasted Markdown renders table and surrounding blocks', async () => {
    await cdp.evaluate(shell, `(() => {const data=new DataTransfer();data.setData('text/plain',${JSON.stringify(source)});${element(selector + ' [contenteditable]')}.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));})()`);
    await until('table', () => cdp.evaluate(shell, `${element(selector)}.querySelectorAll('tbody tr').length === 3`));
    assert.equal(await cdp.evaluate(shell, `${element(selector)}.querySelectorAll('th').length`), 3);
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' h1')}.textContent`), 'Clothes you like but don’t reach for');
    assert.equal(await cdp.evaluate(shell, `${element(selector)}.querySelectorAll('li').length`), 2);
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' strong')}.textContent`), 'Love the pattern');
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    await drag(selector + ' .wb-card-top', -360, -280); await saved();
    await drag(selector + ' .wb-resize', 420, 410); await saved();
    await screenshot('tables-editable');
  });
  await check('editing surrounding text preserves tables after restart', async () => {
    await click(selector + ' .wb-rich-editor p');
    await cdp.send('Input.insertText', {text:'Updated '}, shell);
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    assert.ok((await board()).cards[0].content.includes('|'));
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
    await until('restored table', () => cdp.evaluate(shell, `${element(selector)}?.querySelectorAll('tbody tr').length === 3`));
    assert.ok(await cdp.evaluate(shell, `${element(selector + ' p')}.textContent.includes('Updated')`));
    await screenshot('tables-restored');
  });
  await check('read-only tables retain headers, alignment and surrounding formatting', async () => {
    viewer.setBoard(await board());
    await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(viewer.url)})`);
    const target = await until('viewer', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type === 'page' && target.url === viewer.url));
    const page = await cdp.attach(target.targetId);
    await until('read-only table', () => cdp.evaluate(page, "document.querySelectorAll('tbody tr').length === 3"));
    assert.equal(await cdp.evaluate(page, "document.querySelectorAll('th').length"), 3);
    assert.equal(await cdp.evaluate(page, "document.querySelectorAll('li').length"), 2);
    assert.equal(await cdp.evaluate(page, "document.querySelectorAll('[role=heading]').length"), 2);
    assert.equal(await cdp.evaluate(page, "getComputedStyle(document.querySelector('th:nth-child(2)')).textAlign"), 'center');
    const {data} = await cdp.send('Page.captureScreenshot', {format:'png'}, page);
    await writeFile(path.join(artifacts, 'tables-readonly.png'), Buffer.from(data, 'base64'));
  });

  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
  async function context(target = selector + ' .wb-rich-editor p') {
    const p = await point(target);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'right',clickCount:1,...p},shell);
    await until('card menu', () => cdp.evaluate(shell, `!!${element('[aria-label="Card options"]')}`));
  }
  await check('Markdown context menu and table grid cancel without changes', async () => {
    const before = (await board()).cards[0].content;
    await context();
    assert.equal(await cdp.evaluate(shell, `${element('.wb-menu-label')}.textContent`), 'Insert Markdown');
    await screenshot('markdown-insert-menu');
    await click('[aria-label="Card options"] [aria-haspopup="dialog"]');
    await until('table grid', () => cdp.evaluate(shell, `!!${element('[aria-label="Table size"]')}`));
    const p = await point('[data-columns="4"][data-rows="3"]');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...p},shell);
    assert.equal(await cdp.evaluate(shell, `${element('.wb-table-grid')}.querySelectorAll('[aria-selected="true"]').length`), 12);
    await screenshot('markdown-table-picker');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},shell);
    await until('picker closed', () => cdp.evaluate(shell, `!${element('.wb-table-picker')}`));
    assert.equal((await board()).cards[0].content, before);
  });
  await check('keyboard table insertion, undo, redo and save', async () => {
    await context(); await click('[aria-label="Card options"] [aria-haspopup="dialog"]');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39},shell);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13},shell);
    await until('inserted table', () => cdp.evaluate(shell, `${element(selector)}.querySelectorAll('table').length === 2`));
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' table')}.querySelectorAll('th').length`), 4);
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' table')}.querySelectorAll('tbody tr').length`), 2);
    assert.equal(await cdp.evaluate(shell, `${root}.activeElement === ${element(selector + ' [contenteditable]')}`), true);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:4},shell);
    await until('undo table', () => cdp.evaluate(shell, `${element(selector)}.querySelectorAll('table').length === 1`));
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:12},shell);
    await until('redo table', () => cdp.evaluate(shell, `${element(selector)}.querySelectorAll('table').length === 2`));
    await cdp.send('Input.insertText', {text:'New header'},shell);
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' th')}.textContent`), 'New header');
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    await screenshot('markdown-inserted-table');
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
    await until('inserted table restored', () => cdp.evaluate(shell, `${element(selector)}?.querySelectorAll('table').length === 2`));
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' th')}.textContent`), 'New header');
  });
  await check('heading option inserts an editable heading', async () => {
    await context();
    await cdp.evaluate(shell, `${element('[aria-label="Card options"]')}.querySelectorAll('button')[1].click()`);
    await until('inserted heading', () => cdp.evaluate(shell, `${element(selector)}.querySelectorAll('h1').length === 2`));
    await cdp.send('Input.insertText', {text:'Outfit ideas'},shell);
    assert.equal(await cdp.evaluate(shell, `${element(selector)}.querySelectorAll('h1')[1].textContent`), 'Outfit ideas');
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
  });

  const originalTable = selector + ' table:nth-of-type(2)';
  async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key,code,windowsVirtualKeyCode,modifiers},shell);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyUp',key,code,windowsVirtualKeyCode,modifiers},shell);
    if (modifiers & 4) await cdp.send('Input.dispatchKeyEvent', {type:'keyUp',key:'Meta',code:'MetaLeft',windowsVirtualKeyCode:91,modifiers:0},shell);
  }
  async function columnAction(target, label) {
    await context(target);
    await cdp.evaluate(shell, `[...${element('[aria-label="Card options"]')}.querySelectorAll('button')].find(button => button.textContent === ${JSON.stringify(label)}).click()`);
  }
  await check('right-click column actions preserve every other column', async () => {
    const contents = () => cdp.evaluate(shell, `[...${element(originalTable)}.rows].map(row=>[...row.cells].map(cell=>cell.textContent))`);
    const before = await contents();
    await context(originalTable + ' tbody tr:first-child td:nth-child(2)');
    assert.equal(await cdp.evaluate(shell, `${element('.wb-menu-label')}.textContent`), 'Column 2');
    await screenshot('table-column-menu');
    await cdp.evaluate(shell, `[...${element('[aria-label="Card options"]')}.querySelectorAll('button')].find(button=>button.textContent === 'Add column before').click()`);
    assert.deepEqual(await contents(), before.map(row => [row[0], '', ...row.slice(1)]));
    await columnAction(originalTable + ' tbody tr:first-child td:nth-child(2)', 'Remove column');
    assert.deepEqual(await contents(), before);
    await columnAction(originalTable + ' th:nth-child(2)', 'Add column after');
    assert.deepEqual(await contents(), before.map(row => [...row.slice(0, 2), '', row[2]]));
    await columnAction(originalTable + ' th:nth-child(3)', 'Remove column');
    assert.deepEqual(await contents(), before);
    await key('z', 'KeyZ', 90, 4);
    assert.equal((await contents())[0].length, 4);
    await key('z', 'KeyZ', 90, 12);
    assert.deepEqual(await contents(), before);
  });
  await check('header hover plus inserts a column between existing columns', async () => {
    const header = originalTable + ' th:first-child';
    const button = selector + ' [aria-label="Add column after column 1"]';
    const rect = await cdp.evaluate(shell, `${element(header)}.getBoundingClientRect().toJSON()`);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:rect.left + rect.width / 4,y:rect.top + rect.height / 2},shell);
    await until('left hover control', () => cdp.evaluate(shell, `!!${element(selector + ' [aria-label="Add column before column 1"]')}`));
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' .wb-column-controls')}.querySelectorAll('button').length`), 1);
    await screenshot('table-single-plus-left');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:rect.left + rect.width * .75,y:rect.top + rect.height / 2},shell);
    await until('header hover controls', () => cdp.evaluate(shell, `!!${element(button)} && !${element(button)}.closest('.wb-column-controls').hidden`));
    await screenshot('table-header-plus');
    await click(button);
    assert.equal(await cdp.evaluate(shell, `${element(originalTable)}.querySelectorAll('th').length`), 4);
    await cdp.send('Input.insertText', {text:'Outfit'},shell);
    assert.equal(await cdp.evaluate(shell, `${element(originalTable + ' th:nth-child(2)')}.textContent`), 'Outfit');
    assert.equal(await cdp.evaluate(shell, `${element(originalTable + ' th:nth-child(3)')}.textContent`), 'What works');
    assert.equal(await cdp.evaluate(shell, `${element(originalTable + ' tbody tr:nth-child(2) td:nth-child(3) strong')}.textContent`), 'Love the pattern');
  });
  await check('Enter creates a row below body and header cells and edits survive restart', async () => {
    await click(originalTable + ' tbody tr:first-child td:nth-child(3)');
    await key('Enter', 'Enter', 13);
    assert.equal(await cdp.evaluate(shell, `${element(originalTable)}.querySelectorAll('tbody tr').length`), 4);
    await cdp.send('Input.insertText', {text:'New outfit'},shell);
    assert.equal(await cdp.evaluate(shell, `${element(originalTable + ' tbody tr:nth-child(2) td:nth-child(3)')}.textContent`), 'New outfit');
    assert.equal(await cdp.evaluate(shell, `${element(originalTable + ' tbody tr:first-child td:nth-child(3)')}.textContent`), 'Like the item itself');
    await click(originalTable + ' th:nth-child(2)');
    await key('Enter', 'Enter', 13);
    assert.equal(await cdp.evaluate(shell, `${element(originalTable)}.querySelectorAll('tbody tr').length`), 5);
    await cdp.send('Input.insertText', {text:'First outfit'},shell);
    assert.equal(await cdp.evaluate(shell, `${element(originalTable + ' tbody tr:first-child td:nth-child(2)')}.textContent`), 'First outfit');
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    const content = (await board()).cards[0].content;
    assert.ok(!content.includes('Add column'));
    await screenshot('table-columns-and-rows');
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
    await until('edited table restored', () => cdp.evaluate(shell, `${element(originalTable)}?.querySelectorAll('tbody tr').length === 5`));
    assert.equal((await board()).cards[0].content, content);
    assert.equal(await cdp.evaluate(shell, `${element(originalTable + ' th:nth-child(2)')}.textContent`), 'Outfit');
    await screenshot('table-edits-restored');
  });

  await check('row context actions and empty-first-cell Backspace preserve remaining rows', async () => {
    const contents = () => cdp.evaluate(shell, `[...${element(originalTable)}.rows].map(row=>[...row.cells].map(cell=>cell.textContent))`);
    const before = await contents();
    await context(originalTable + ' tbody tr:first-child td:nth-child(2)');
    await screenshot('table-row-menu');
    await cdp.evaluate(shell, `[...${element('[aria-label="Card options"]')}.querySelectorAll('button')].find(button => button.textContent === 'Add row below').click()`);
    assert.equal((await contents()).length, before.length + 1);
    await cdp.send('Input.insertText', {text:'Menu row'},shell);
    assert.equal(await cdp.evaluate(shell, `${element(originalTable + ' tbody tr:nth-child(2) td:nth-child(2)')}.textContent`), 'Menu row');
    await columnAction(originalTable + ' tbody tr:nth-child(2) td:nth-child(4)', 'Remove row');
    assert.deepEqual(await contents(), before);
    await click(originalTable + ' tbody tr:first-child td:first-child');
    await key('Backspace', 'Backspace', 8);
    assert.deepEqual(await contents(), [before[0], ...before.slice(2)]);
    await key('z', 'KeyZ', 90, 4);
    assert.deepEqual(await contents(), before);
    await key('z', 'KeyZ', 90, 12);
    assert.deepEqual(await contents(), [before[0], ...before.slice(2)]);
    await context(originalTable + ' th:first-child');
    assert.equal(await cdp.evaluate(shell, `[...${element('[aria-label="Card options"]')}.querySelectorAll('button')].find(button => button.textContent === 'Remove row').disabled`), true);
    await key('Escape', 'Escape', 27);
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    const content = (await board()).cards[0].content;
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
    await until('removed rows restored', () => cdp.evaluate(shell, `${element(originalTable)}?.querySelectorAll('tbody tr').length === 4`));
    assert.equal((await board()).cards[0].content, content);
    await screenshot('table-row-edits-restored');
  });

  await check('clicking below a final table starts normal text in idle and active cards', async () => {
    const tableOnly = '# Outfit notes\n\n| Item | Notes |\n| --- | --- |\n| Shirt | Blue |';
    for (const active of [false, true]) {
      await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
      await cdp.evaluate(shell, `hydra.whiteboards.client.dispatch('change',${JSON.stringify({type:'patchCard',id:(await board()).id,cardId:card.id,patch:{content:tableOnly}})})`);
      await until('paragraph below final table', () => cdp.evaluate(shell, `${element(selector + ' .wb-rich-editor')}.lastElementChild?.tagName === 'P' && ${element(selector + ' .wb-rich-editor')}.lastElementChild.textContent === ''`));
      if (active) await click(selector + ' td');
      const p = await cdp.evaluate(shell, `(() => {const rect=${element(selector + ' table')}.getBoundingClientRect();return {x:rect.left + 35,y:rect.bottom + 45};})()`);
      for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount:1,...p},shell);
      await cdp.send('Input.insertText', {text:'Notes below the table'},shell);
      assert.equal(await cdp.evaluate(shell, `${element(selector + ' .wb-rich-editor')}.lastElementChild.textContent`), 'Notes below the table');
      assert.equal(await cdp.evaluate(shell, `${element(selector + ' tbody tr')}.textContent`), 'ShirtBlue');
      await key('Enter', 'Enter', 13);
      await cdp.send('Input.insertText', {text:'Another paragraph'},shell);
      assert.equal(await cdp.evaluate(shell, `${element(selector)}.querySelectorAll('tbody tr').length`), 1);
      assert.equal(await cdp.evaluate(shell, `${element(selector + ' .wb-rich-editor')}.lastElementChild.textContent`), 'Another paragraph');
    }
    await screenshot('text-below-table');
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    const content = (await board()).cards[0].content;
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
    await until('text below table restored', () => cdp.evaluate(shell, `${element(selector + ' .wb-rich-editor')}?.lastElementChild.textContent === 'Another paragraph'`));
    assert.equal((await board()).cards[0].content, content);
    await screenshot('text-below-table-restored');
  });
} catch (error) {
  await screenshot('failure').catch(() => {}); throw error;
} finally {
  await stop(); await viewer.close(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);
}
