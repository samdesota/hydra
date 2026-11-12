import assert from 'node:assert/strict';
import {layoutMindmap} from '../../whiteboard/src/mindmap.ts';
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
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-mindmap-'));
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
async function saved() {await until('saved', () => cdp.evaluate(shell, `${element('.wb')}?.dataset.saveState === 'Saved locally'`));}
let fixtureBoardId;
async function board() {
  // Repository row order can change when the viewport test creates a second board.
  const value = await cdp.evaluate(shell, fixtureBoardId
    ? `hydra.whiteboards.snapshot().find(board => board.id === ${JSON.stringify(fixtureBoardId)})` : 'hydra.whiteboards.snapshot()[0]');
  fixtureBoardId ||= value?.id;
  return value;
}
async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode, modifiers}, shell);
}

let viewer;
try {
  await start();
  await cdp.evaluate(shell, `${element('.new-tab')}.click()`);
  await until('whiteboard launcher option', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.launcher-result')].some(row => row.querySelector('strong')?.textContent === 'New whiteboard')`));
  await cdp.evaluate(shell, `[...${root}.querySelectorAll('.launcher-result')].find(row => row.querySelector('strong')?.textContent === 'New whiteboard').click()`);
  await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb')}`));
  const boardTab = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
  await fill('[aria-label="Whiteboard title"]', 'Launch plan');
  await key('Enter', 'Enter', 13);
  const p = await point('.wb-viewport');
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'right', clickCount: 1, x: p.x - 200, y: p.y - 150}, shell);
  await cdp.evaluate(shell, `[...${root}.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent==='New mindmap').click()`);
  await until('mindmap root', () => cdp.evaluate(shell, `!!${element('[aria-label="Central idea"]')}`));
  await fill('[aria-label="Central idea"]', 'iiiiiiiiiiiiiiiiiiiiiiiiiiiiii');
  await until('narrow root saved', async () => JSON.parse((await board()).cards[0].content).nodes[0].label === 'iiiiiiiiiiiiiiiiiiiiiiiiiiiiii');
  const shortHeight = await cdp.evaluate(shell, `${element('.wb-mindmap-root')}.getBoundingClientRect().height`);
  assert.equal(shortHeight, 36, 'a single visual line stays single-height even with many narrow characters');
  await screenshot('central-node-single-line');
  await fill('[aria-label="Central idea"]', 'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWW');
  await until('wide root saved', async () => JSON.parse((await board()).cards[0].content).nodes[0].label.startsWith('WWW'));
  const wrapping = await cdp.evaluate(shell, `(() => {const node=${element('.wb-mindmap-root')}, text=node.querySelector('textarea');return {height:node.getBoundingClientRect().height,textHeight:text.scrollHeight};})()`);
  assert.ok(wrapping.height > shortHeight, 'wide text grows only when it wraps');
  assert.equal(wrapping.height, wrapping.textHeight + 16, 'root height follows actual text height plus padding');
  await screenshot('central-node-wrapped');
  await fill('[aria-label="Central idea"]', 'Launch plan');
  const centralPoint = await point('[aria-label="Central idea"]');
  await key('Tab', 'Tab', 9);
  await until('child', async () => JSON.parse((await board()).cards[0].content).nodes.length === 2);
  await until('child focused', () => cdp.evaluate(shell, `${root}.activeElement?.getAttribute('aria-label') === 'Branch label'`));
  await cdp.send('Input.insertText', {text: 'Research'}, shell);
  await until('saved Research label', async () => JSON.parse((await board()).cards[0].content).nodes.some(node => node.label === 'Research'));
  await key('Enter', 'Enter', 13);
  await until('sibling', async () => JSON.parse((await board()).cards[0].content).nodes.length === 3);
  await until('sibling focused', () => cdp.evaluate(shell, `${root}.activeElement?.value === 'New idea'`));
  await cdp.send('Input.insertText', {text: 'Design'}, shell);
  await until('saved Design label', async () => JSON.parse((await board()).cards[0].content).nodes.some(node => node.label === 'Design'));
  const inputBounds = await cdp.evaluate(shell, `(() => {
    const input=${root}.activeElement, style=getComputedStyle(input), rect=input.getBoundingClientRect();
    const node=input.closest('.wb-mindmap-node').getBoundingClientRect();
    return {padding:style.padding,outline:style.outlineStyle,width:rect.width,nodeWidth:node.width};
  })()`);
  assert.equal(inputBounds.padding, '0px');
  assert.equal(inputBounds.outline, 'none');
  assert.ok(inputBounds.width < inputBounds.nodeWidth - 30, 'short labels leave surrounding space for node selection');
  await key('Tab', 'Tab', 9);
  await until('grandchild', async () => JSON.parse((await board()).cards[0].content).nodes.length === 4);
  await until('grandchild focused', () => cdp.evaluate(shell, `${root}.activeElement?.value === 'New idea'`));
  await cdp.send('Input.insertText', {text: 'Prototype'}, shell);
  await until('saved Prototype label', async () => JSON.parse((await board()).cards[0].content).nodes.some(node => node.label === 'Prototype'));
  await saved();
  const current = await board();
  assert.deepEqual(JSON.parse(current.cards[0].content).nodes.map(n=>n.label), ['Launch plan', 'Research', 'Design', 'Prototype']);
  const afterPoint = await point('[aria-label="Central idea"]');
  assert.ok(Math.abs(centralPoint.x - afterPoint.x) < 1 && Math.abs(centralPoint.y - afterPoint.y) < 1, 'root remains anchored');
  for (let i = 0; i < 3; i++) await click('[aria-label="Zoom out"]');
  await screenshot('editing-radial-mindmap');
  // Backspace first clears a label, then removes the empty node.
  const leafId = JSON.parse(current.cards[0].content).nodes.at(-1).id;
  await click(`textarea[data-node-id="${leafId}"]`);
  await key('Tab', 'Tab', 9);
  await until('temporary child', async () => JSON.parse((await board()).cards[0].content).nodes.length === 5);
  await until('temporary child focused', () => cdp.evaluate(shell, `${root}.activeElement?.value === 'New idea'`));
  await key('Backspace', 'Backspace', 8);
  await until('empty label', async () => JSON.parse((await board()).cards[0].content).nodes.some(node => node.label === ''));
  assert.equal(JSON.parse((await board()).cards[0].content).nodes.length, 5, 'editing text does not delete its node');
  await key('Backspace', 'Backspace', 8);
  await until('empty node removed', async () => JSON.parse((await board()).cards[0].content).nodes.length === 4);
  const leafSelector = `.wb-mindmap-node[data-node-id="${leafId}"]`;
  const margin = await cdp.evaluate(shell, `(() => {const r=${element(leafSelector)}.getBoundingClientRect(); return {x:r.x+3,y:r.y+r.height/2};})()`);
  for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...margin},shell);
  assert.equal(await cdp.evaluate(shell, `${root}.activeElement?.classList.contains('wb-mindmap-node')`), true, 'padding selects the node rather than its text');
  await key('Delete', 'Delete', 46); await saved();
  await until('deleted branch', async () => JSON.parse((await board()).cards[0].content).nodes.length === 3);
  const card = (await board()).cards[0];
  const tree = JSON.parse(card.content), rootId = tree.nodes[0].id;
  tree.nodes.push({id:'build',label:'Build',parent:rootId},{id:'test',label:'Test',parent:rootId},{id:'share',label:'Share',parent:rootId},{id:'learn',label:'Learn',parent:rootId},{id:'interviews',label:'Interviews',parent:tree.nodes[1].id},{id:'insights',label:'Customer insights',parent:tree.nodes[1].id},{id:'competitors',label:'Competitor landscape',parent:tree.nodes[1].id},{id:'prototype',label:'Prototype',parent:tree.nodes[2].id},{id:'visual',label:'Visual direction',parent:tree.nodes[2].id});
  await cdp.evaluate(shell, `hydra.whiteboards.client.dispatch('change', ${JSON.stringify({type:'patchCard',id:current.id,cardId:card.id,patch:{content:JSON.stringify(tree),x:600-layoutMindmap(tree).width/2,y:400-layoutMindmap(tree).height/2}})})`);
  await saved();
  // Center the automatic bounds using the existing card-header double-click.
  const header = await point('.wb-card-top');
  for (const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount:2,...header},shell);
  await click('.wb-card-top');
  const beforeMove = (await board()).cards[0];
  await key('ArrowRight', 'ArrowRight', 39); await saved();
  assert.equal((await board()).cards[0].x, beforeMove.x + 10);
  // Dragging the central node moves the whole map; branches keep their offsets.
  async function drag(from, dx, dy) {
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...from}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...from}, shell);
    for (const step of [0.1, 0.5, 1]) await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', button: 'left', buttons: 1, x: from.x + dx * step, y: from.y + dy * step}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: from.x + dx, y: from.y + dy}, shell);
  }
  const offsets = () => cdp.evaluate(shell, `(() => {const c=${element('.wb-mindmap')}.getBoundingClientRect();return [...${root}.querySelectorAll('.wb-mindmap-node')].map(n=>{const r=n.getBoundingClientRect();return [Math.round(r.x-c.x),Math.round(r.y-c.y)];});})()`);
  const beforeRootDrag = {card: (await board()).cards[0], root: await point('[aria-label="Central idea"]'), offsets: await offsets()};
  await screenshot('root-drag-before');
  await drag(beforeRootDrag.root, 120, 60);
  await until('root drag saved', async () => (await board()).cards[0].x !== beforeRootDrag.card.x); await saved();
  const afterRootDrag = {card: (await board()).cards[0], root: await point('[aria-label="Central idea"]'), offsets: await offsets()};
  assert.ok(Math.abs(afterRootDrag.root.x - beforeRootDrag.root.x - 120) < 2 && Math.abs(afterRootDrag.root.y - beforeRootDrag.root.y - 60) < 2, 'central node follows the pointer');
  assert.ok(afterRootDrag.card.x > beforeRootDrag.card.x && afterRootDrag.card.y > beforeRootDrag.card.y, 'dragging the central node moves the card');
  assert.equal(afterRootDrag.card.content, beforeRootDrag.card.content, 'dragging the central node does not edit the map');
  assert.deepEqual(afterRootDrag.offsets, beforeRootDrag.offsets, 'branches move together with the central node');
  assert.notEqual(await cdp.evaluate(shell, `${root}.activeElement?.getAttribute('aria-label')`), 'Central idea', 'dragging does not start label editing');
  await screenshot('root-drag-after');
  // Empty card space around the nodes still moves the map.
  const empty = await cdp.evaluate(shell, `(() => {const r=${element('.wb-mindmap')}.getBoundingClientRect();for (let y=r.y+4;y<r.bottom;y+=6) for (let x=r.x+4;x<r.right;x+=6) {const hit=${root}.elementFromPoint(x,y);if (hit?.classList.contains('wb-mindmap')) return {x,y};}})()`);
  assert.ok(empty, 'map has empty space between nodes');
  await drag(empty, -120, -60);
  await until('empty drag saved', async () => (await board()).cards[0].x !== afterRootDrag.card.x); await saved();
  const afterEmptyDrag = (await board()).cards[0];
  assert.ok(Math.abs(afterEmptyDrag.x - beforeRootDrag.card.x) < 1 && Math.abs(afterEmptyDrag.y - beforeRootDrag.card.y) < 1, 'empty space drag still moves the map');
  // A stationary click on the central node still edits its label.
  await click('[aria-label="Central idea"]');
  assert.equal(await cdp.evaluate(shell, `${root}.activeElement?.getAttribute('aria-label')`), 'Central idea', 'clicking the central node edits its label');
  assert.equal((await board()).cards[0].x, afterEmptyDrag.x, 'clicking does not move the map');
  const designId = tree.nodes[2].id;
  const designSelector = `.wb-mindmap-node[data-node-id="${designId}"]`;
  const designMargin = await cdp.evaluate(shell, `(() => {const r=${element(designSelector)}.getBoundingClientRect(); return {x:r.x+3,y:r.y+r.height/2};})()`);
  for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...designMargin},shell);
  await key('Delete', 'Delete', 46);
  await until('selected subtree deleted', async () => !JSON.parse((await board()).cards[0].content).nodes.some(node => [designId,'prototype','visual'].includes(node.id)));
  assert.equal((await board()).cards.length, 1, 'node deletion preserves the map');
  await cdp.evaluate(shell, `hydra.whiteboards.client.dispatch('change', ${JSON.stringify({type:'patchCard',id:current.id,cardId:card.id,patch:{content:JSON.stringify(tree)}})})`);
  await saved();
  await click('[aria-label="Zoom out"]');
  assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element(designSelector)}.querySelector('.wb-mindmap-actions')).opacity`), '0', 'controls hidden away from node');
  const hover = await point(designSelector);
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...hover},shell);
  assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element(designSelector)}.querySelector('.wb-mindmap-actions')).opacity`), '1', 'controls appear on hover');
  assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element(designSelector)}.querySelector('textarea')).fontSize`), '13px');
  await screenshot('radial-mindmap');
  const controls = await cdp.evaluate(shell, `(() => {
    const bar = ${element(designSelector)}.querySelector('.wb-mindmap-actions');
    const centered = [...bar.querySelectorAll('button')].every(button => {
      const box = button.getBoundingClientRect(), icon = button.querySelector('svg').getBoundingClientRect();
      return Math.abs(box.x + box.width / 2 - icon.x - icon.width / 2) < 1 && Math.abs(box.y + box.height / 2 - icon.y - icon.height / 2) < 1;
    });
    const r = bar.getBoundingClientRect();
    return {centered, clip: {x:r.x-20,y:r.y-45,width:r.width+40,height:r.height+65,scale:2}};
  })()`);
  assert.equal(controls.centered, true, 'all node icons are centered inside their buttons');
  const controlImage = await cdp.send('Page.captureScreenshot', {format:'png',clip:controls.clip}, shell);
  await writeFile(path.join(artifacts,'node-controls.png'),Buffer.from(controlImage.data,'base64'));
  const portable = await board();
  await stop(); await start();
  await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
  await until('restored board', () => cdp.evaluate(shell, `!!${element('.wb-mindmap')}`));
  assert.deepEqual(JSON.parse((await board()).cards[0].content),tree);
  viewer = await viewerFixture(); viewer.setBoard(portable);
  await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(viewer.url)})`);
  const target = await until('viewer', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t=>t.type==='page' && t.url===viewer.url));
  const page = await cdp.attach(target.targetId);
  await until('readonly mindmap',()=>cdp.evaluate(page,"!!document.querySelector('.wb-mindmap-node span')"));
  assert.equal(await cdp.evaluate(page,"document.querySelectorAll('.wb-mindmap textarea,.wb-mindmap button').length"),0);
  await cdp.evaluate(page, `document.querySelector('[aria-label="Zoom out"]').click(); document.querySelector('[aria-label="Zoom out"]').click()`);
  const {data} = await cdp.send('Page.captureScreenshot',{format:'png'},page);
  await writeFile(path.join(artifacts,'readonly-mindmap.png'),Buffer.from(data,'base64'));
  console.log('PASS compact typography, hover controls, empty Backspace, padding selection, subtree Delete, editing, restart and readonly rendering');
} catch (error) {
  await screenshot('failure').catch(() => {}); throw error;
} finally {
  await stop(); await viewer?.close(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);
}
