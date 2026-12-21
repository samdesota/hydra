import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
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
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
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
  if (process.argv.includes('--trackpad-only') && !/^(new-tab popup|Markdown edits|raw trackpad|background gesture)/.test(name)) {
    console.log('SKIP', name); return;
  }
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
  let boardTab, markdownId, codeId, beforeRestart, viewportBeforeRestart;
  await check('new-tab popup creates a persistent whiteboard without a native tab', async () => {
    const nativeCount = await cdp.evaluate(shell, 'hydra.tabs.list().length');
    await click('.new-tab');
    await until('new-tab popup ready', () => cdp.evaluate(shell, `${element('.new-tab-popup')}?.open`));
    await screenshot('new-tab-popup');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}, shell);
    await until('whiteboard', () => cdp.evaluate(shell, `!!${element('.wb')}`));
    assert.equal(await cdp.evaluate(shell, 'hydra.tabs.list().length'), nativeCount);
    boardTab = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
    await screenshot('empty-whiteboard');
    await fill('[aria-label="Whiteboard title"]', 'Launch ideas'); await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    assert.equal((await board()).title, 'Launch ideas');
  });
  await check('Markdown edits, safe rendering, dragging and resizing persist', async () => {
    const origin = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect();return {x:r.x+r.width/2-170,y:r.y+r.height/2-140};})()`);
    for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount,...origin},shell);
    await until('card', async () => (await board()).cards.length === 1);
    markdownId = (await board()).cards[0].id;
    const selector = `[data-card-id="${markdownId}"]`;
    await until('inline editor focused', () => cdp.evaluate(shell, `${element(selector + ' [contenteditable]')} === ${root}.activeElement`));
    // New notes start one line tall and grow with their content.
    const cardHeight = () => cdp.evaluate(shell, `${element(selector)}.offsetHeight`);
    const cardWidth = () => cdp.evaluate(shell, `${element(selector)}.offsetWidth`);
    const empty = await cardHeight(), emptyWidth = await cardWidth();
    assert.equal((await board()).cards[0].autoSize, true);
    assert.ok(empty <= 46, `new note is one line tall (${empty}px)`);
    assert.ok(emptyWidth >= 100 && emptyWidth <= 160, `new note fits its placeholder (${emptyWidth}px)`);
    await screenshot('new-note');
    for (const text of ['#', ' ', 'Launch ideas']) await cdp.send('Input.insertText', {text}, shell);
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' h1')}.textContent`), 'Launch ideas');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13},shell);
    for (const text of ['A calm place to ', '**think together*', '*', '.']) await cdp.send('Input.insertText', {text}, shell);
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' strong')}.textContent`), 'think together');
    assert.ok(await cardHeight() > empty + 30, 'note grows with its content');
    const grownWidth = await cardWidth();
    assert.ok(grownWidth > emptyWidth && grownWidth < 340, `single lines widen the note (${grownWidth}px)`);
    await saved();
    await until('grown height saved', async () => Math.abs((await board()).cards[0].height - await cardHeight()) < 1);
    await screenshot('grown-note');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...await point(selector)},shell);
    await screenshot('grown-note-hover');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13},shell);
    await cdp.send('Input.insertText', {text:'<script>window.whiteboardXss = true</script>'},shell);
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    assert.equal(await cdp.evaluate(shell, `${element('[aria-label="Edit markdown card"]')} === null`), true);
    assert.equal(await cdp.evaluate(shell, `${element('.wb-footer,.wb-add')} === null`), true);
    assert.equal(await cdp.evaluate(shell, `${element('.wb-toolbar')}.getBoundingClientRect().top`), 12);
    assert.equal(await cdp.evaluate(shell, 'window.whiteboardXss'), undefined);
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' .wb-markdown script')} === null`), true);
    await click(selector + ' [contenteditable]');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'End',code:'End',windowsVirtualKeyCode:35,modifiers:4},shell);
    await cdp.evaluate(shell, `(() => {const data=new DataTransfer();data.setData('text/plain','\\n\\n- Pasted Markdown');${element(selector + ' [contenteditable]')}.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));})()`);
    await until('Markdown paste', () => cdp.evaluate(shell, `${element(selector + ' [contenteditable]')}.textContent.includes('Pasted Markdown')`));
    await saved();
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:4},shell);
    await until('undo pasted content', () => cdp.evaluate(shell, `!${element(selector + ' [contenteditable]')}.textContent.includes('Pasted Markdown')`));
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    const before = (await board()).cards[0];
    await drag(selector + ' .wb-card-top', -290, -140); await saved();
    await until('drag persisted', async () => (await board()).cards[0].x !== before.x);
    assert.equal(Math.round((await board()).cards[0].x - before.x), -290);
    await drag(selector + ' .wb-resize', 30, 80); await saved();
    await until('resize persisted', async () => (await board()).cards[0].height > before.height);
    assert.equal((await board()).cards[0].autoSize, false, 'manual resize fixes the note size');
    await screenshot('markdown-card');
    // A manually resized note keeps its size: more content scrolls instead of growing it.
    const spot = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect();return {x:r.x+60,y:r.y+r.height-300};})()`);
    for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount,...spot},shell);
    await until('second note', async () => (await board()).cards.length === 2);
    const noteId = (await board()).cards[1].id, note = `[data-card-id="${noteId}"]`;
    const noteHeight = () => cdp.evaluate(shell, `${element(note)}.offsetHeight`);
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`);
    await drag(note + ' .wb-resize', 160, 40); await saved();
    const fixed = (await board()).cards[1];
    assert.equal(fixed.autoSize, false);
    await click(note + ' [contenteditable]');
    for (let line = 0; line < 8; line++) {
      if (line) await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13},shell);
      await cdp.send('Input.insertText', {text:`Line ${line + 1}`},shell);
    }
    assert.equal(await noteHeight(), fixed.height);
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    assert.equal((await board()).cards[1].height, fixed.height);
    await screenshot('resized-note-fixed');
    // Auto size from the card menu fits the text again, capped at the current width.
    const notePoint = await point(note);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'right', clickCount: 1, ...notePoint}, shell);
    await until('card menu', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.wb-context-menu button')].some(button => button.textContent === 'Auto size')`));
    await screenshot('auto-size-menu');
    await cdp.evaluate(shell, `[...${root}.querySelectorAll('.wb-context-menu button')].find(button => button.textContent === 'Auto size').click()`);
    await until('auto size saved', async () => (await board()).cards[1].autoSize === true);
    await until('note fits its lines', async () => await noteHeight() > fixed.height + 60);
    assert.ok(await cdp.evaluate(shell, `${element(note)}.offsetWidth`) < fixed.width, 'short lines narrow the note');
    await click(note + ' [contenteditable]');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'End',code:'End',windowsVirtualKeyCode:35,modifiers:4},shell);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13},shell);
    const beforeLong = await noteHeight();
    await cdp.send('Input.insertText', {text:'A much longer line that wraps once it reaches the width the note had when it was auto sized.'},shell);
    assert.equal(await cdp.evaluate(shell, `${element(note)}.offsetWidth`), fixed.width, 'width is capped at the auto-sized width');
    assert.ok(await noteHeight() > beforeLong + 30, 'long lines wrap and grow the note');
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    await screenshot('auto-sized-note');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...await point(note + ' .wb-card-top')},shell);
    await click(note + ' [aria-label="Delete card"]');
    await until('second note removed', async () => (await board()).cards.length === 1); await saved();
  });
  await check('image upload stores original bytes outside board JSON', async () => {
    // Feed a real raster fixture through the upload input, including FileReader.
    await cdp.evaluate(shell, `(() => {const canvas=document.createElement('canvas');canvas.width=480;canvas.height=280;const context=canvas.getContext('2d');context.fillStyle='#e4dcff';context.fillRect(0,0,480,280);context.fillStyle='#7759cd';context.beginPath();context.arc(240,140,85,0,Math.PI*2);context.fill();context.fillStyle='white';context.font='24px sans-serif';context.fillText('A bright idea',171,148);return new Promise(resolve=>canvas.toBlob(blob=>{const input=${element('.wb-file')};const transfer=new DataTransfer();transfer.items.add(new File([blob],'idea.png',{type:'image/png'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));resolve();}));})()`);
    await until('image saved', async () => (await board()).cards.some(card => card.kind === 'image'));
    const image = (await board()).cards.find(card => card.kind === 'image');
    await drag(`[data-card-id="${image.id}"] .wb-card-top`, 130, -140); await saved();
    assert.equal((await board()).assets[0].data, undefined);
    assert.ok((await cdp.evaluate(shell, `hydra.whiteboards.readFile('${(await board()).id}', '${(await board()).assets[0].id}')`)).startsWith('data:image/png;base64,'));
  });
  await check('frameless images expand into a board-sized viewer with independent zoom and pan', async () => {
    const image = (await board()).cards.find(card => card.kind === 'image');
    const selector = `[data-card-id="${image.id}"]`;
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element(selector)}).borderWidth`), '0px');
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element(selector)}).backgroundColor`), 'rgba(0, 0, 0, 0)');
    assert.equal(await cdp.evaluate(shell, `${element(selector + ' figcaption')} === null`), true);
    const snapshot = await board();
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...await point(selector + ' img')},shell);
    await screenshot('frameless-image-hover');
    await click(selector + ' [aria-label="Expand image"]');
    await until('image viewer ready', () => cdp.evaluate(shell, `!!${element('.wb-image-viewer')}`));
    await until('image overlay', () => cdp.evaluate(shell, `!!${element('.wb-image-viewer')}`));
    assert.equal(await cdp.evaluate(shell, `(() => {const a=${element('.wb-image-viewer')}.getBoundingClientRect(),b=${element('.wb')}.getBoundingClientRect();return a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;})()`), true);
    assert.equal(await cdp.evaluate(shell, `${element('.wb-viewport')}.inert`), true);
    await screenshot('expanded-image-fit');
    await click('[aria-label="Zoom image in"]');
    assert.equal(await cdp.evaluate(shell, `${element('[aria-label="Fit image"]')}.textContent`), 'Fit · 125%');
    const original = await cdp.evaluate(shell, `${element('.wb-image-viewer img')}.style.transform`);
    await drag('.wb-image-viewer-canvas', 70, 35);
    assert.notEqual(await cdp.evaluate(shell, `${element('.wb-image-viewer img')}.style.transform`), original);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',deltaX:20,deltaY:30,...await point('.wb-image-viewer-canvas')},shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',deltaX:0,deltaY:-30,modifiers:2,...await point('.wb-image-viewer-canvas')},shell);
    await until('pinch zoom image', () => cdp.evaluate(shell, `${element('[aria-label="Fit image"]')}.textContent !== 'Fit · 125%'`));
    await screenshot('expanded-image-zoom-pan');
    assert.deepEqual(await board(), snapshot, 'viewing never mutates card geometry or contents');
    await click('[aria-label="Fit image"]');
    assert.equal(await cdp.evaluate(shell, `${element('.wb-image-viewer img')}.style.transform`), 'translate(0px, 0px) scale(1)');
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},shell);
    await until('image overlay closed', () => cdp.evaluate(shell, `!${element('.wb-image-viewer')}`));
    assert.equal(await cdp.evaluate(shell, `${root}.activeElement === ${element(selector + ' [aria-label="Expand image"]')}`), true);
    await click(selector + ' [aria-label="Expand image"]');
    await until('image viewer ready', () => cdp.evaluate(shell, `!!${element('.wb-image-viewer')}`));
    await drag('.wb-image-viewer-canvas', 25, 20);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},shell);
    await until('Escape after image pan', () => cdp.evaluate(shell, `!${element('.wb-image-viewer')}`));
    await click(selector + ' [aria-label="Expand image"]');
    await until('image viewer ready', () => cdp.evaluate(shell, `!!${element('.wb-image-viewer')}`)); await click('[aria-label="Close expanded image"]');
  });
  await check('code card runs interactively inside an isolated preview', async () => {
    const menuPoint = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect();return {x:r.x+r.width/2-170,y:r.y+r.height/2+180};})()`);
    for (const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'right',clickCount:1,...menuPoint},shell);
    await until('card menu', () => cdp.evaluate(shell, `${element('.wb-context-menu')}.matches(':popover-open')`));
    await screenshot('card-context-menu');
    await click('.wb-context-menu button:nth-child(4)');
    await until('code saved', async () => (await board()).cards.some(card => card.kind === 'code'));
    codeId = (await board()).cards.find(card => card.kind === 'code').id;
    const selector = `[data-card-id="${codeId}"]`;
    const previous = (await board()).cards.find(card => card.id === codeId);
    await drag(selector + ' .wb-card-top', 130, -115);
    await until('code card drag crosses iframe and persists', async () => (await board()).cards.find(card => card.id === codeId).y === previous.y - 115);
    await saved();
    const target = await until('untrusted code preview target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.url.startsWith('chrome-untrusted://hydra-whiteboard-preview/')));
    const frame = await cdp.attach(target.targetId);
    await until('code executed', () => cdp.evaluate(frame, "!!document.querySelector('#count')?.onclick"));
    const p = await cdp.evaluate(frame, "(() => {const r=document.querySelector('#count').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
    const offset = await cdp.evaluate(shell, `(() => {const r=${element(selector + ' iframe')}.getBoundingClientRect();return {x:r.x,y:r.y};})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, x: offset.x + p.x, y: offset.y + p.y}, shell);
    await until('widget click', () => cdp.evaluate(frame, "document.querySelector('#count').textContent === 'Clicked 1 times'"));
    assert.equal(await cdp.evaluate(frame, "(() => {try {return !!parent.document;} catch {return false;}})()"), false);
    assert.equal(await cdp.evaluate(frame, "(() => {try {localStorage.setItem('escape','1');return true;} catch {return false;}})()"), false);
    assert.equal(await cdp.evaluate(frame, "typeof chrome?.send"), 'undefined');
    assert.equal(await cdp.evaluate(frame, "fetch('https://example.com').then(()=>true,()=>false)"), false);
    const beforeGesture = await viewportState();
    const shellScale = await cdp.evaluate(shell, 'visualViewport.scale');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',modifiers:2,deltaX:0,deltaY:-20,x:offset.x+p.x,y:offset.y+p.y},shell);
    await cdp.evaluate(shell, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.deepEqual(await viewportState(), beforeGesture, 'preview pinch cannot change the board');
    assert.equal(await cdp.evaluate(shell, 'visualViewport.scale'), shellScale, 'preview pinch cannot zoom the shell');
    const nextFrame = () => cdp.evaluate(shell, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const widgetPoint = {x: offset.x + p.x, y: offset.y + p.y};
    // Holding Command alone leaves embedded content clickable.
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Meta',code:'MetaLeft',windowsVirtualKeyCode:91,modifiers:4}, shell);
    await nextFrame();
    assert.equal(await cdp.evaluate(shell, `!!${element('.wb-command-shield')}`), false, 'Command alone does not shield iframes');
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, modifiers: 4, ...widgetPoint}, shell);
    await until('Command-click reaches iframe', () => cdp.evaluate(frame, "document.querySelector('#count').textContent === 'Clicked 2 times'"));
    // A Command trackpad gesture shields the iframe; its raw touches arrive
    // before AppKit's wheel events, which must not scroll the content.
    const touch = (touches, anchor = widgetPoint) => cdp.evaluate(shell,
      `window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail:${JSON.stringify({command:true,cancelled:false,anchor,touches})}})); new Promise(requestAnimationFrame)`);
    await touch([{id:'a',x:0,y:0},{id:'b',x:100,y:0}]);
    assert.equal(await cdp.evaluate(shell, `!!${element('.wb-command-shield')}`), true, 'Command gesture shields the iframe');
    await nextFrame();
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',modifiers:4,deltaX:15,deltaY:20,...widgetPoint},shell);
    await touch([{id:'a',x:5,y:5},{id:'b',x:105,y:5}]);
    await until('Command scroll over iframe pans board', async () => (await viewportState()).transform !== beforeGesture.transform);
    await touch([]);
    assert.equal(await cdp.evaluate(shell, `!!${element('.wb-command-shield')}`), false, 'lifting fingers releases the shield');
    await click('[aria-label="Reset view"]');
    const zoomPoint = await point(selector + ' iframe');
    await touch([{id:'a',x:0,y:0},{id:'b',x:100,y:0}], zoomPoint);
    await nextFrame();
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',modifiers:6,deltaX:0,deltaY:-20,...zoomPoint},shell);
    await touch([{id:'a',x:-30,y:0},{id:'b',x:130,y:0}], zoomPoint);
    await until('Command pinch over iframe zooms board', async () => (await viewportState()).zoom !== beforeGesture.zoom);
    await touch([], zoomPoint);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyUp',key:'Meta',code:'MetaLeft',windowsVirtualKeyCode:91,modifiers:0}, shell);
    assert.equal(await cdp.evaluate(shell, `!!${element('.wb-command-shield')}`), false);
    await click('[aria-label="Reset view"]');
    await screenshot('all-card-types');
  });
  await check('only a real Command key changes shell state while a card frame has focus', async () => {
    const selector = `[data-card-id="${codeId}"]`;
    const target = (await cdp.send('Target.getTargets')).targetInfos.find(target => target.url.startsWith('chrome-untrusted://hydra-whiteboard-preview/'));
    const frame = await cdp.attach(target.targetId);
    const p = await cdp.evaluate(frame, "(() => {const r=document.querySelector('#count').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
    const offset = await cdp.evaluate(shell, `(() => {const r=${element(selector + ' iframe')}.getBoundingClientRect();return {x:r.x,y:r.y};})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, x: offset.x + p.x, y: offset.y + p.y}, shell);
    await until('card frame focused', () => cdp.evaluate(frame, 'document.hasFocus()'));
    await cdp.evaluate(shell, `window.commandProbe = {states: [], frameMessages: 0, controller: new AbortController()};
      window.addEventListener('hydra-command-state', event => commandProbe.states.push(event.detail), {signal: commandProbe.controller.signal});
      window.addEventListener('message', event => {if (event.data?.type === 'hydra-whiteboard-command' && event.data.forged) commandProbe.frameMessages++;}, {signal: commandProbe.controller.signal});`);
    // A native keycode makes CDP exercise the browser keyboard handler (patch 0023).
    const command = held => cdp.send('Input.dispatchKeyEvent', {type:held?'rawKeyDown':'keyUp',key:'Meta',code:'MetaLeft',windowsVirtualKeyCode:91,nativeVirtualKeyCode:55,modifiers:held?4:0}, shell);
    const states = () => cdp.evaluate(shell, 'commandProbe.states');
    // An unmodified wheel over a card pans the board only while the shell believes Command is held.
    const wheelPans = async () => {
      const before = (await viewportState()).transform, card = await point(`[data-card-id="${markdownId}"]`);
      await cdp.evaluate(shell, `${element(`[data-card-id="${markdownId}"]`)}.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,composed:true,clientX:${card.x},clientY:${card.y},deltaY:10})); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
      return (await viewportState()).transform !== before;
    };
    const forge = async held => {
      const count = await cdp.evaluate(shell, 'commandProbe.frameMessages');
      await cdp.evaluate(frame, `parent.postMessage({type:'hydra-whiteboard-command',held:${held},forged:true}, '*')`);
      await until('forged message delivered', () => cdp.evaluate(shell, `commandProbe.frameMessages > ${count}`));
    };
    try {
      await command(true);
      await until('native Command down', async () => (await states()).includes(true));
      await until('held Command pans over a card', wheelPans);
      await forge(false);
      assert.equal(await wheelPans(), true, 'a card cannot release a held Command');
      await command(false);
      await until('native Command up', async () => (await states()).at(-1) === false);
      assert.equal(await wheelPans(), false, 'releasing Command returns scrolling to the card');
      assert.deepEqual(await states(), [true, false], 'one native event per key change and none from the frame');
      await forge(true);
      assert.deepEqual(await states(), [true, false], 'a forged message never changes Command state');
      assert.equal(await wheelPans(), false, 'a forged hold never pans the board');
    } finally {
      await cdp.evaluate(shell, 'commandProbe.controller.abort(); delete window.commandProbe');
      await command(false);
    }
    await click('[aria-label="Reset view"]');
  });
  await check('raw trackpad geometry pans and zooms together without duplicate wheel motion', async () => {
    await click('[aria-label="Reset view"]');
    const anchor = await point('.wb-card');
    const emit = async (touches, command = true, cancelled = false) => cdp.evaluate(shell,
      `window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail:${JSON.stringify({anchor, touches, command, cancelled})}})); new Promise(requestAnimationFrame)`);
    const before = await viewportState();
    await emit([{x: 0, y: 0}, {x: 100, y: 0}], false);
    await emit([{x: 0, y: 0}, {x: 150, y: 30}], false);
    assert.deepEqual(await viewportState(), before, 'unmodified touches belong to page content');
    await emit([{x:0,y:0},{x:100,y:0}]);
    await emit([{x:20,y:20},{x:120,y:20}]);
    const panned = await viewportState();
    assert.equal(panned.zoom, before.zoom, 'equal finger movement never zooms');
    assert.notEqual(panned.transform, before.transform, 'raw pan starts immediately');
    await screenshot('trackpad-pan-only');
    for (const ctrlKey of [false, true]) await cdp.evaluate(shell,
      `${element('.wb-viewport')}.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,metaKey:true,ctrlKey:${ctrlKey},deltaX:-80,deltaY:-80}))`);
    assert.deepEqual(await viewportState(), panned, 'native events never duplicate raw movement');
    await emit([{x:19,y:20},{x:121,y:20}]);
    assert.equal((await viewportState()).zoom, '100%', 'small separation changes stay inside the zoom dead zone');
    await emit([{x:0,y:0},{x:100,y:0}]);
    assert.deepEqual(await viewportState(), before, 'returning fingers restores the original view');
    await emit([]);
    await click('[aria-label="Reset view"]');
    await emit([{x: 0, y: 0}, {x: 100, y: 0}]);
    await emit([{x: 5, y: 20}, {x: 155, y: 20}]);
    const combined = await viewportState();
    assert.equal(combined.zoom, '130%');
    const geometry = await cdp.evaluate(shell, `(() => {
      const r=${element('.wb-viewport')}.getBoundingClientRect();
      const m=new DOMMatrix(${element('.wb-world')}.style.transform);
      return {x:m.e,y:m.f,ax:${anchor.x}-r.left,ay:${anchor.y}-r.top};
    })()`);
    assert.ok(Math.abs(geometry.x - (195 - geometry.ax * (1.5 / 1.15 - 1))) < .01);
    assert.ok(Math.abs(geometry.y - (130 - geometry.ay * (1.5 / 1.15 - 1))) < .01);
    for (const ctrlKey of [false, true]) await cdp.evaluate(shell,
      `${element('.wb-viewport')}.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,metaKey:true,ctrlKey:${ctrlKey},deltaX:20,deltaY:30}))`);
    assert.deepEqual(await viewportState(), combined, 'recognized gestures must not duplicate raw motion');
    await screenshot('combined-trackpad-pan-zoom');
    await emit([], true, true);
    await emit([{x: 300, y: 100}, {x: 400, y: 100}]);
    assert.deepEqual(await viewportState(), combined, 'new contact rebases without jumping');
    await cdp.evaluate(shell, "window.dispatchEvent(new Event('blur'))");
    await click('[aria-label="Reset view"]');
    assert.equal((await viewportState()).zoom, '100%');
  });
  await check('raw trackpad bursts coalesce and interruptions discard pending movement', async () => {
    await click('[aria-label="Reset view"]');
    const result = await cdp.evaluate(shell, `(() => {
      const world = ${element('.wb-world')}, viewport = ${element('.wb-viewport')};
      const rect = ${element('.wb-card')}.getBoundingClientRect(), anchor = {x:rect.left+20,y:rect.top+20};
      const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
      const callbacks = new Map(); let id = 0;
      window.requestAnimationFrame = callback => {callbacks.set(++id, callback); return id;};
      window.cancelAnimationFrame = key => callbacks.delete(key);
      const emit = (x, extra = {}, second = 'b') => window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail:{
        anchor, timestamp:0, command:true, cancelled:false, touches:[{id:'a',x,y:0},{id:second,x:x+100,y:0}], ...extra}}));
      const paint = () => {const batch=[...callbacks.values()]; callbacks.clear(); batch.forEach(callback=>callback(performance.now()));};
      const pan = () => new DOMMatrix(world.style.transform).e;
      try {
        window.dispatchEvent(new Event('blur'));
        emit(0); emit(10); emit(20);
        const before = pan(), scheduled = callbacks.size;
        paint(); const latest = pan();
        emit(30); emit(200, {}, 'c'); emit(210, {}, 'c');
        paint(); const replacement = pan();
        emit(220, {}, 'c'); emit(0, {touches:[]});
        const lifted = pan(), afterLift = callbacks.size;
        emit(0); emit(50); emit(0, {cancelled:true,touches:[]});
        paint(); const cancelled = pan();
        emit(0); emit(50); window.dispatchEvent(new Event('blur'));
        paint(); const blurred = pan();
        emit(0); emit(50); window.dispatchEvent(new CustomEvent('hydra-command-state', {detail:false}));
        paint(); const released = pan();
        return {before,scheduled,latest,replacement,lifted,afterLift,cancelled,blurred,released};
      } finally {
        emit(0, {touches:[]});
        window.dispatchEvent(new Event('blur'));
        window.requestAnimationFrame = request; window.cancelAnimationFrame = cancel;
      }
    })()`);
    assert.deepEqual(result, {before:0,scheduled:1,latest:130,replacement:260,lifted:325,afterLift:0,cancelled:325,blurred:325,released:325});
    await click('[aria-label="Reset view"]');
  });
  await check('background gesture owns navigation until release', async () => {
    await click('[aria-label="Reset view"]');
    const anchor = await cdp.evaluate(shell, `(() => {const r = ${element('.wb-viewport')}.getBoundingClientRect(); return {x:r.right-30,y:r.bottom-30};})()`);
    const pair = [{id:'a',x:0,y:0},{id:'b',x:100,y:0}];
    const emit = (timestamp, touches, extra = {}) => cdp.evaluate(shell,
      `window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail:${JSON.stringify({anchor,touches,timestamp,command:false,cancelled:false,...extra})}})); new Promise(requestAnimationFrame)`);
    const before = await viewportState();
    await emit(0, pair);
    assert.equal(await cdp.evaluate(shell, `!!${element('.wb-command-shield')}`), true);
    await emit(10, pair.map(t => ({...t,x:t.x+4})));
    assert.deepEqual(await viewportState(), before, 'unconfirmed contact drift never moves the board');
    // AppKit's recognized scroll confirms intent.
    await cdp.evaluate(shell, `${element('.wb-viewport')}.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,deltaY:5}))`);
    assert.deepEqual(await viewportState(), before);
    await emit(20, pair.map(t => ({...t,x:t.x+24,y:15})), {anchor: await point('.wb-card')});
    const panned = await viewportState();
    assert.equal(panned.zoom, before.zoom);
    assert.notEqual(panned.transform, before.transform);
    await screenshot('background-pan');
    await cdp.evaluate(shell, `${element('.wb-viewport')}.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,deltaY:50}))`);
    assert.deepEqual(await viewportState(), panned, 'wheel must not duplicate touch motion');
    await emit(200, []);
    assert.equal(await cdp.evaluate(shell, `!!${element('.wb-command-shield')}`), false);
    const card = await point('.wb-card');
    await emit(300, pair, {anchor:card});
    await emit(320, pair.map(t => ({...t,x:t.x+50})));
    assert.deepEqual(await viewportState(), panned, 'card-start gesture cannot switch to background');
    await emit(350, []);
    await emit(400, pair);
    await cdp.evaluate(shell, "window.dispatchEvent(new Event('blur'))");
    assert.equal(await cdp.evaluate(shell, `!!${element('.wb-command-shield')}`), false);
    await emit(420, pair.map(t => ({...t,x:t.x+50})));
    assert.deepEqual(await viewportState(), panned, 'blur aborts navigation');
    await emit(450, []);
    await emit(500, pair);
    await emit(510, pair.map(t => ({...t,y:-10})));
    await emit(520, [{id:'a',x:0,y:10},{id:'b',x:150,y:10}]);
    assert.equal((await viewportState()).zoom, '130%', 'background gesture also zooms');
    await screenshot('background-pan-zoom');
    await emit(700, []);
    await cdp.evaluate(shell, "window.dispatchEvent(new Event('blur'))");
    await click('[aria-label="Reset view"]');
  });
  await check('three-finger mode ignores two-finger scrolling and moves with three fingers', async () => {
    await click('[aria-label="Reset view"]');
    const anchor = await cdp.evaluate(shell, `(() => {const r = ${element('.wb-viewport')}.getBoundingClientRect(); return {x:r.right-30,y:r.bottom-30};})()`);
    const mode = value => cdp.evaluate(shell, `localStorage.setItem('hydra.whiteboard.trackpadFingers', '${value}'); window.dispatchEvent(new StorageEvent('storage', {key:'hydra.whiteboard.trackpadFingers', storageArea: localStorage}))`);
    const emit = (timestamp, touches) => cdp.evaluate(shell,
      `window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail:${JSON.stringify({anchor,touches,timestamp,command:false,cancelled:false})}})); new Promise(requestAnimationFrame)`);
    const wheel = () => cdp.evaluate(shell, `${element('.wb-viewport')}.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,clientX:${anchor.x},clientY:${anchor.y},deltaY:40}))`);
    const shift = (touches, x, y = 0) => touches.map(t => ({...t,x:t.x+x,y:t.y+y}));
    await mode(3);
    try {
      const before = await viewportState();
      const pair = [{id:'a',x:0,y:0},{id:'b',x:100,y:0}];
      await emit(0, pair); await wheel(); await emit(20, shift(pair, 40)); await wheel();
      assert.deepEqual(await viewportState(), before, 'two fingers never move the board');
      assert.equal(await cdp.evaluate(shell, `!!${element('.wb-command-shield')}`), false);
      await emit(40, []);
      const trio = [{id:'a',x:0,y:0},{id:'b',x:100,y:0},{id:'c',x:50,y:60}];
      await emit(100, trio); await emit(110, shift(trio, 5)); await emit(120, shift(trio, 25, 10));
      const panned = await viewportState();
      assert.equal(panned.zoom, before.zoom);
      assert.notEqual(panned.transform, before.transform, 'three fingers pan');
      await emit(130, [{id:'a',x:-45,y:-20},{id:'b',x:195,y:-20},{id:'c',x:75,y:124}]);
      assert.notEqual((await viewportState()).zoom, before.zoom, 'three fingers zoom');
      await emit(300, []);
    } finally {
      await mode(2);
      await cdp.evaluate(shell, "window.dispatchEvent(new Event('blur'))");
      await click('[aria-label="Reset view"]');
    }
  });
  await check('background gesture wheel fallback keeps ownership across cards', async () => {
    await click('[aria-label="Reset view"]');
    const background = await cdp.evaluate(shell, `(() => {const r = ${element('.wb-viewport')}.getBoundingClientRect(); return {x:r.right-30,y:r.bottom-30};})()`);
    const wheel = (position, ctrlKey = false) => cdp.evaluate(shell, `${element('.wb-viewport')}.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,clientX:${position.x},clientY:${position.y},deltaY:20,ctrlKey:${ctrlKey}}))`);
    const before = await viewportState();
    await wheel(background);
    const first = await viewportState();
    assert.notEqual(first.transform, before.transform);
    await wheel(await point('.wb-card'));
    assert.notEqual((await viewportState()).transform, first.transform);
    await wheel(await point('.wb-card'), true);
    assert.notEqual((await viewportState()).zoom, first.zoom);
    await until('wheel sequence releases shield', () => cdp.evaluate(shell, `!${element('.wb-command-shield')}`));
    const finished = await viewportState();
    await wheel(await point('.wb-card'));
    await wheel(background);
    assert.deepEqual(await viewportState(), finished, 'card-start wheel stream stays with content');
    await cdp.evaluate(shell, "window.dispatchEvent(new Event('blur'))");
    await click('[aria-label="Reset view"]');
  });

  await check('zoomed dragging, cancellation and background selection preserve the viewport', async () => {
    const selector = `[data-card-id="${markdownId}"]`;
    const previous = (await board()).cards.find(card => card.id === markdownId);
    await drag(selector + ' .wb-card-top', 70, 20, true);
    assert.deepEqual((await board()).cards.find(card => card.id === markdownId), previous, 'Escape cancels without writing');
    assert.equal(await cdp.evaluate(shell, `${root}.querySelectorAll('[popover]:popover-open:not(.floating-layer,.floating-shield)').length`), 0);
    await click('[aria-label="Zoom in"]');
    assert.equal(await cdp.evaluate(shell, `${element('[aria-label="Reset view"]')}.textContent`), '120%');
    await drag(selector + ' .wb-card-top', 24, 12);
    await until('zoomed movement persisted', async () => Math.abs((await board()).cards.find(card => card.id === markdownId).x - previous.x - 20) < .1);
    assert.ok(Math.abs((await board()).cards.find(card => card.id === markdownId).y - previous.y - 10) < .1);
    await click('[aria-label="Reset view"]');
    // Select from an empty portion of the viewport, avoiding cards and frames.
    const origin = await cdp.evaluate(shell, `${element('.wb-world')}.style.transform`);
    const viewport = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect(); return {x:r.x+40,y:r.y+100};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...viewport}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:viewport.x+30,y:viewport.y+20}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,x:viewport.x+30,y:viewport.y+20}, shell);
    assert.equal(await cdp.evaluate(shell, `${element('.wb-world')}.style.transform`), origin);
    await click('[aria-label="Reset view"]');
  });
  await check('card body drags until Markdown is focused, top margin always drags, blur restores dragging', async () => {
    const selector = `[data-card-id="${markdownId}"]`;
    const card = async () => (await board()).cards.find(card => card.id === markdownId);
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`);
    const before = await card();
    await drag(selector + ' .wb-rich-host', 25, 15);
    await until('body drag persisted', async () => (await card()).x === before.x + 25); await saved();
    await click(selector + ' .wb-rich-editor p');
    assert.equal(await cdp.evaluate(shell, `${element(selector)}.classList.contains('wb-text-active')`), true);
    const focused = await card();
    // Drag across text that starts near the paragraph's left edge, not from its center.
    const textStart = await cdp.evaluate(shell, `(() => {const r=${element(selector + ' .wb-rich-editor p')}.getBoundingClientRect(); return {x:r.x+10,y:r.y+r.height/2};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...textStart},shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...textStart},shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:textStart.x+65,y:textStart.y},shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,x:textStart.x+65,y:textStart.y},shell);
    assert.equal((await card()).x, focused.x);
    assert.ok(await cdp.evaluate(shell, `(${root}.getSelection?.() || window.getSelection()).toString().length > 0`), 'drag selects text');
    await drag(selector + ' .wb-card-top', 15, 10);
    await until('top margin drag while editing', async () => (await card()).x === focused.x + 15);
    await click(selector + ' .wb-rich-editor p');
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`);
    assert.equal(await cdp.evaluate(shell, `${element(selector)}.classList.contains('wb-text-active')`), false);
    const blurred = await card();
    await drag(selector + ' .wb-rich-host', -40, -25);
    await until('blur restores body drag', async () => (await card()).x === blurred.x - 40);
    assert.equal(await cdp.evaluate(shell, `${element('.wb-drag')} === null`), true);
  });
  await check('minimal cards reveal controls on hover and wheel gestures cannot scroll the shell', async () => {
    const selector = `[data-card-id="${markdownId}"]`;
    const empty = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect();return {x:r.x+30,y:r.y+100};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...empty},shell);
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`);
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element(selector + ' .wb-card-controls')}).opacity`), '0');
    assert.equal(await cdp.evaluate(shell, `${element('.wb-card-header,.wb-logo,.wb-eyebrow')} === null`), true);
    assert.ok(await cdp.evaluate(shell, `${element('.wb-toolbar')}.getBoundingClientRect().height <= 48`));
    await screenshot('minimal-cards');
    const handle = await point(selector + ' .wb-card-top');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...handle},shell);
    assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element(selector + ' .wb-card-controls')}).opacity`), '1');
    await screenshot('hover-card-controls');
    const original = await cdp.evaluate(shell, `${element('.wb-world')}.style.transform`);
    const shellScale = await cdp.evaluate(shell, 'visualViewport.scale');
    for (const modifiers of [0, 2]) {
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',modifiers,deltaX:0,deltaY:-40,...empty},shell);
      await cdp.evaluate(shell, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      assert.equal(await cdp.evaluate(shell, `${element('.wb-world')}.style.transform`), original);
      assert.equal(await cdp.evaluate(shell, 'visualViewport.scale'), shellScale);
    }
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',modifiers:4,deltaX:120,deltaY:160,...empty},shell);
    await until('wheel pans canvas', () => cdp.evaluate(shell, `${element('.wb-world')}.style.transform !== ${JSON.stringify(original)}`));
    // Exercise blank canvas, card content and header, including large diagonal deltas.
    for (const location of [empty, await point(selector + ' .wb-card-content'), await point('.wb-toolbar')]) {
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',modifiers:4,deltaX:700,deltaY:900,...location},shell);
    }
    await cdp.evaluate(shell, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.equal(await cdp.evaluate(shell, `window.scrollX === 0 && window.scrollY === 0 && [document.documentElement,document.body,${root}.host,${element('#rootContainer')},${element('#hydra-shell')}].every(node => node.scrollTop === 0 && node.scrollLeft === 0)`), true);
    assert.equal(await cdp.evaluate(shell, `${element('.wb-toolbar')}.getBoundingClientRect().top`), 12);
    await click('[aria-label="Reset view"]');
  });
  await check('floating bars receive input and grid tracks pan and zoom', async () => {
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`);
    await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27}, shell);
    assert.equal(await cdp.evaluate(shell, `${element('.wb-status')} === null`), true);
    for (const selector of ['.whiteboard-host','.wb-identity','.wb-toolbar-end','[aria-label="Whiteboard title"]','[aria-label="Zoom in"]']) {
      assert.equal(await cdp.evaluate(shell, `getComputedStyle(${element(selector)}).getPropertyValue('-webkit-app-region')`), 'no-drag');
    }
    assert.notEqual(await cdp.evaluate(shell, `getComputedStyle(${element('.wb-identity')}).backdropFilter`), 'none');
    await fill('[aria-label="Whiteboard title"]', 'Floating ideas'); await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    assert.equal((await board()).title, 'Floating ideas');
    await click('[aria-label="Zoom in"]');
    assert.equal(await cdp.evaluate(shell, `${element('.wb-viewport')}.style.backgroundSize`), '26.4px 26.4px');
    const position = await cdp.evaluate(shell, `${element('.wb-viewport')}.style.backgroundPosition`);
    const p = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect();return {x:r.x+40,y:r.y+100};})()`);
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseWheel',modifiers:4,deltaX:43,deltaY:61,...p},shell);
    await until('grid pans', () => cdp.evaluate(shell, `${element('.wb-viewport')}.style.backgroundPosition !== ${JSON.stringify(position)}`));
    assert.equal(await cdp.evaluate(shell, `(() => {const viewport=${element('.wb-viewport')}; const matrix=new DOMMatrix(getComputedStyle(${element('.wb-world')}).transform); return parseFloat(viewport.style.backgroundPositionX) === matrix.e && parseFloat(viewport.style.backgroundPositionY) === matrix.f;})()`), true);
    await screenshot('floating-bars-panned-grid');
    await click('[aria-label="Reset view"]');
    assert.equal(await cdp.evaluate(shell, `${element('.wb-viewport')}.style.backgroundPosition`), '0px 0px');
  });
  await check('compact title bar sizes to live text and grid dot radius scales with zoom', async () => {
    const width = () => cdp.evaluate(shell, `${element('.wb-identity')}.getBoundingClientRect().width`);
    await fill('[aria-label="Whiteboard title"]', 'A');
    const short = await width();
    await fill('[aria-label="Whiteboard title"]', 'A much longer whiteboard title');
    assert.ok(await width() > short + 100, 'title grows while typing before saving');
    await fill('[aria-label="Whiteboard title"]', 'Ideas');
    assert.ok(await width() < short + 40, 'title shrinks while typing');
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`); await saved();
    assert.equal((await board()).title, 'Ideas');
    assert.ok(await cdp.evaluate(shell, `${element('.wb-identity')}.getBoundingClientRect().height <= 32`));
    await screenshot('compact-auto-sized-title');
    for (let step = 0; step < 4; step++) await click('[aria-label="Zoom out"]');
    const grid = await cdp.evaluate(shell, `(() => {const s=getComputedStyle(${element('.wb-viewport')});return {radius:parseFloat(s.getPropertyValue('--wb-dot-radius')),spacing:parseFloat(s.backgroundSize),image:s.backgroundImage};})()`);
    assert.ok(grid.radius < .5 && grid.radius > .45);
    assert.ok(Math.abs(grid.spacing / 22 - grid.radius) < .001, 'dot radius and spacing scale together');
    await screenshot('scaled-grid-dots');
    await click('[aria-label="Reset view"]');
  });
  await check('notes resize below former limits with pointer and keyboard', async () => {
    const selector = `[data-card-id="${markdownId}"]`;
    const current = (await board()).cards.find(card => card.id === markdownId);
    await drag(selector + ' .wb-resize', 140 - current.width, 70 - current.height);
    await saved();
    assert.equal((await board()).cards.find(card => card.id === markdownId).width, 140);
    assert.equal((await board()).cards.find(card => card.id === markdownId).height, 70);
    await cdp.evaluate(shell, `${element(selector + ' .wb-resize')}.focus()`);
    for (const [key, code] of [['ArrowLeft', 37], ['ArrowUp', 38]]) {
      await cdp.send('Input.dispatchKeyEvent', {type:'keyDown', key, windowsVirtualKeyCode:code}, shell);
      await saved();
    }
    const small = (await board()).cards.find(card => card.id === markdownId);
    assert.equal(small.width, 120); assert.equal(small.height, 50);
    await screenshot('small-note');
  });
  await check('each board restores its own viewport, including Reset view', async () => {
    const content = await board();
    const p = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect();return {x:r.x+40,y:r.bottom-80};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...p}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:p.x+60,y:p.y-30}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,x:p.x+60,y:p.y-30}, shell);
    await click('[aria-label="Zoom in"]');
    const first = await viewportState();
    assert.equal(first.zoom, '120%');
    await screenshot('viewport-before-leaving');
    await click('.new-tab'); await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}, shell);
    await until('second board selected', () => cdp.evaluate(shell, `hydra.workspaces.state().selectedId !== ${JSON.stringify(boardTab)}`));
    const secondTab = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
    assert.notEqual(secondTab, boardTab);
    await until('second board', () => cdp.evaluate(shell, `!!${element('.wb')} && !${element('.wb-card')}`));
    assert.equal((await viewportState()).transform, 'translate(0px, 0px) scale(1)');
    await click('[aria-label="Zoom out"]');
    const second = await viewportState();
    await click(`[data-tab-id="${boardTab}"] .tab-select`);
    assert.deepEqual(await viewportState(), first);
    await screenshot('viewport-after-returning');
    await click(`[data-tab-id="${secondTab}"] .tab-select`);
    assert.deepEqual(await viewportState(), second);
    await click('[aria-label="Reset view"]');
    await click(`[data-tab-id="${boardTab}"] .tab-select`);
    await click(`[data-tab-id="${secondTab}"] .tab-select`);
    assert.equal((await viewportState()).transform, 'translate(0px, 0px) scale(1)');
    assert.equal((await viewportState()).zoom, '100%');
    await click(`[data-tab-id="${boardTab}"] .tab-select`);
    await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(secondTab)})`);
    assert.deepEqual(await board(), content, 'viewport preferences do not modify board content');
  });
  await check('native tab switching restores wheel pan and pinch zoom', async () => {
    const p = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect();return {x:r.x+40,y:r.bottom-80};})()`);
    const previous = await viewportState();
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',modifiers:4,deltaX:45,deltaY:30,...p}, shell);
    await until('wheel pan', async () => (await viewportState()).transform !== previous.transform);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',modifiers:6,deltaX:0,deltaY:-12,...p}, shell);
    await until('pinch zoom', async () => (await viewportState()).zoom !== previous.zoom);
    viewportBeforeRestart = await viewportState();
    const normal = await cdp.evaluate(shell, "hydra.workspaces.createTab('about:blank')");
    assert.equal(await cdp.evaluate(shell, `!!${element('.wb')}`), false);
    await click(`[data-tab-id="${boardTab}"] .tab-select`);
    await until('board restored', () => cdp.evaluate(shell, `!!${element('.wb')}`));
    assert.deepEqual(await viewportState(), viewportBeforeRestart);
    assert.equal((await board()).cards.length, 3);
    await cdp.evaluate(shell, `hydra.workspaces.closeTab(${JSON.stringify(normal.id)})`);
    beforeRestart = await board();
  });
  await check('board content, images and viewport survive browser restart', async () => {
    await stop(); await start();
    // Await selection directly while the newly launched native surfaces settle.
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
    await until('restored board', () => cdp.evaluate(shell, `!!${element('.wb-card')}`));
    assert.deepEqual(await board(), beforeRestart);
    assert.deepEqual(await viewportState(), viewportBeforeRestart);
    await screenshot('restored-whiteboard');
  });
  await check('portable read-only viewer renders without editing or storage access', async () => {
    viewer.setBoard({...beforeRestart, assets: await Promise.all(beforeRestart.assets.map(async asset => ({...asset, data: asset.data || await cdp.evaluate(shell, `hydra.whiteboards.readFile('${beforeRestart.id}', '${asset.id}')`)})))});
    await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(viewer.url)})`);
    const target = await until('viewer page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type === 'page' && target.url === viewer.url));
    const page = await cdp.attach(target.targetId);
    await until('read-only cards', () => cdp.evaluate(page, "document.querySelectorAll('.wb-card').length === 3"));
    assert.equal(await cdp.evaluate(page, "document.querySelectorAll('.wb-add,.wb-resize,.wb-card-editor,[aria-label^=\"Edit \"],[aria-label=\"Delete card\"],[aria-label=\"Whiteboard title\"]').length"), 0);
    assert.equal(await cdp.evaluate(page, "[...document.querySelectorAll('.wb-drag')].every(button=>button.disabled)"), true);
    assert.equal(await cdp.evaluate(page, "document.querySelector('.wb-status').textContent"), 'Read only');
    assert.equal(await cdp.evaluate(page, "typeof window.hydra"), 'undefined');
    assert.equal(await cdp.evaluate(page, "document.querySelector('img').complete && document.querySelector('img').naturalWidth > 0"), true);
    assert.deepEqual(await board(), beforeRestart, 'viewing a snapshot cannot write to the board repository');
    const frameTarget = await until('read-only code frame', async () =>
      (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type === 'iframe' && (target.url === '' || target.url.startsWith('data:text/html'))));
    const frameSession = await cdp.attach(frameTarget.targetId);
    const inFrame = expression => cdp.evaluate(frameSession, expression);
    await until('read-only widget rendered', () => inFrame("!!document.querySelector('#count')"));
    // The native shell test above covers real pointer routing. Here verify that
    // the document-only renderer retains the widget's event handler.
    await inFrame("document.querySelector('#count').click()");
    await until('read-only widget remains interactive', () => inFrame("document.querySelector('#count').textContent === 'Clicked 1 times'"));
    await cdp.evaluate(page, 'Promise.all([...document.images].map(image=>image.decode()))');
    await cdp.evaluate(page, 'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    // Flush the embedded page compositor before capturing the encompassing shell.
    const pageImage = await cdp.send('Page.captureScreenshot', {format:'png'}, page);
    await writeFile(path.join(artifacts, 'readonly-page.png'), Buffer.from(pageImage.data, 'base64'));
    const pixels = await cdp.evaluate(page, `(() => {const image=document.querySelector('img');const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);return {center:[...ctx.getImageData(240,100,1,1).data],edge:[...ctx.getImageData(10,10,1,1).data],srcLength:image.src.length};})()`);
    assert.deepEqual(pixels.center, [119,89,205,255], 'exported image retains its foreground pixels');
    assert.deepEqual(pixels.edge, [228,220,255,255]);
    await screenshot('readonly-viewer');
  });

  await check('Backspace edits text and deletes selected cards of every kind', async () => {
    await click(`[data-tab-id="${boardTab}"] .tab-select`);
    await until('editable board', () => cdp.evaluate(shell, `!!${element('.wb-resize')}`));
    // Persistence deliberately restores a panned view; bring card handles into view for deletion.
    await click('[aria-label="Reset view"]');
    const key = async () => {
      for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key:'Backspace', code:'Backspace', windowsVirtualKeyCode:8}, shell);
    };
    const note = `[data-card-id="${markdownId}"]`;
    await cdp.evaluate(shell, `(() => {const editor=${element(note + ' [contenteditable]')};editor.focus();const selection=${root}.getSelection();selection.selectAllChildren(editor);selection.collapseToEnd();})()`);
    await cdp.send('Input.insertText', {text:'XYZ'}, shell); await saved();
    const before = (await board()).cards.find(card => card.id === markdownId).content;
    await key(); await saved();
    const after = (await board()).cards.find(card => card.id === markdownId).content;
    assert.notEqual(after, before); assert.ok(after.includes('XY')); assert.ok(!after.includes('XYZ'));
    assert.equal((await board()).cards.length, 3);
    const code = `[data-card-id="${codeId}"]`;
    await click(code + ' [aria-label="Edit code card"]');
    await fill(code + ' textarea', 'ABC'); await key();
    assert.equal(await cdp.evaluate(shell, `${element(code + ' textarea')}.value`), 'AB');
    assert.equal((await board()).cards.length, 3);
    await screenshot('backspace-text-editing');
    await click(code + ' button[type="button"]');
    for (const card of (await board()).cards) {
      const selector = `[data-card-id="${card.id}"]`;
      await click(selector + ' .wb-card-top');
      assert.equal(await cdp.evaluate(shell, `${root}.activeElement === ${element(selector)}`), true);
      await key(); await saved();
      assert.ok(!(await board()).cards.some(value => value.id === card.id));
    }
    await screenshot('backspace-deleted-cards');
  });

} catch (error) {
  await screenshot('failure').catch(() => {}); throw error;
} finally {
  await stop(); await viewer.close(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);
}
