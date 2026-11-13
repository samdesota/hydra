import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import {viewerFixture} from './whiteboard-viewer-fixture.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/whiteboard-markdown-images-'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot";
const child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
  '--enable-logging=stderr', '--window-size=1400,1000', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
let launchError; child.on('error', value => {launchError = value;});
const exited = new Promise(resolve => child.once('close', resolve));
child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
let cdp, shell;
const screenshots = [];
const viewer = await viewerFixture();
const evaluate = code => cdp.evaluate(shell, code);
async function shot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); screenshots.push(file);
}
const mouse = (type, point, extra = {}) => cdp.send('Input.dispatchMouseEvent', {type, ...point, ...extra}, shell);
const center = selector => evaluate(`(()=>{const r=${root}.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);

try {
  const active = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = active.trim().split('\n'); cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true' && !!hydra.whiteboards"));
  const fixture = await evaluate(`(async () => {
    const boardId = crypto.randomUUID(), cardId = crypto.randomUUID();
    await hydra.whiteboards.client.dispatch('change',{type:'create',id:boardId});
    await hydra.whiteboards.client.dispatch('change',{type:'rename',id:boardId,title:'Recipe images'});
    await hydra.whiteboards.client.dispatch('change',{type:'putCard',id:boardId,card:{id:cardId,kind:'markdown',content:'# Tomato soup\\n\\nRoast the tomatoes.\\n\\nBlend until smooth.',x:60,y:40,width:460,height:760}});
    await hydra.workspaces.createTab('hydra-whiteboard://'+boardId);
    globalThis.imageFile = async (name, color) => {
      const canvas=document.createElement('canvas'); canvas.width=800; canvas.height=400; const context=canvas.getContext('2d');
      context.fillStyle=color; context.fillRect(0,0,800,400); context.fillStyle='#fff'; context.font='bold 70px sans-serif'; context.fillText(name,50,220);
      return new File([await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))],name+'.png',{type:'image/png'});
    };
    return {boardId,cardId};
  })()`);
  const card = `${root}.querySelector('[data-card-id="${fixture.cardId}"]')`;
  const content = () => evaluate(`hydra.whiteboards.snapshot().find(board=>board.id==='${fixture.boardId}').cards.find(card=>card.id==='${fixture.cardId}').content`);
  const images = () => evaluate(`${card}.querySelectorAll('.wb-markdown-image img').length`);
  await until('card', () => evaluate(`!!${card}?.querySelector('.wb-rich-editor')`));

  // Drag preview and drop between the paragraphs. Chromium cannot synthesize OS
  // file drags headlessly, so these real DragEvents carry real File objects.
  const dropPoint = await evaluate(`(()=>{const r=${card}.querySelectorAll('.wb-rich-editor > p')[0].getBoundingClientRect();return {x:r.x+r.width/2,y:r.bottom-2}})()`);
  await evaluate(`(async()=>{
    const data=new DataTransfer(); data.items.add(await imageFile('Dropped one','#b5482f')); data.items.add(await imageFile('Dropped two','#2f6db5')); globalThis.dropData=data;
    ${card}.querySelector('.wb-rich-editor').dispatchEvent(new DragEvent('dragover',{bubbles:true,composed:true,cancelable:true,clientX:${dropPoint.x},clientY:${dropPoint.y},dataTransfer:data}));
  })()`);
  assert.equal(await evaluate(`${card}.querySelector('.wb-drop-line').hidden`), false);
  await shot('01-drop-indicator');
  await evaluate(`${card}.querySelector('.wb-rich-editor').dispatchEvent(new DragEvent('drop',{bubbles:true,composed:true,cancelable:true,clientX:${dropPoint.x},clientY:${dropPoint.y},dataTransfer:dropData}))`);
  await until('dropped images', async () => await images() === 2);
  assert.equal(await evaluate(`${card}.querySelector('.wb-drop-line').hidden`), true);
  assert.equal(await evaluate(`hydra.whiteboards.snapshot().find(board=>board.id==='${fixture.boardId}').cards.length`), 1, 'drop on a Markdown card must not create an image card');
  let text = await content();
  assert.ok(text.indexOf('Roast') < text.indexOf('Dropped one') && text.indexOf('Dropped one') < text.indexOf('Dropped two') && text.indexOf('Dropped two') < text.indexOf('Blend'), text);
  assert.ok(!text.includes('base64'));
  const widths = await evaluate(`(()=>{const image=${card}.querySelector('.wb-markdown-image').getBoundingClientRect(), row=${card}.querySelector('.wb-rich-editor > p').getBoundingClientRect();return [image.width,row.width]})()`);
  assert.ok(Math.abs(widths[0] - widths[1]) < 1, 'new images fill their row');

  // Existing image cards embed through pointer dragging, without another upload.
  const sourceId = await evaluate(`(async()=>{
    const board=hydra.whiteboards.snapshot().find(board=>board.id==='${fixture.boardId}'), id=crypto.randomUUID();
    await hydra.whiteboards.client.dispatch('change',{type:'putCard',id:board.id,card:{id,kind:'image',assetId:board.assets[0].id,content:'Existing image',x:650,y:80,width:300,height:180}});
    return id;
  })()`);
  const source = `${root}.querySelector('[data-card-id="${sourceId}"]')`;
  const boardState = () => evaluate(`hydra.whiteboards.snapshot().find(board=>board.id==='${fixture.boardId}')`);
  await until('source image', () => evaluate(`!!${source}?.querySelector('img')?.naturalWidth`));
  const beginImageDrag = async point => {
    const start = await center(`[data-card-id="${sourceId}"] img`);
    await mouse('mouseMoved', start);
    await mouse('mousePressed', start, {button:'left',clickCount:1});
    await mouse('mouseMoved', {x:start.x-10,y:start.y}, {button:'left',buttons:1});
    await mouse('mouseMoved', point, {button:'left',buttons:1});
  };
  await beginImageDrag(dropPoint);
  assert.equal(await evaluate(`${card}.querySelector('.wb-drop-line').hidden`), false);
  for (const type of ['keyDown','keyUp']) await cdp.send('Input.dispatchKeyEvent', {type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27}, shell);
  await mouse('mouseReleased', dropPoint, {button:'left',clickCount:1});
  assert.equal(await evaluate(`${card}.querySelector('.wb-drop-line').hidden`), true);
  assert.equal(await images(), 2);
  assert.equal((await boardState()).cards.find(card=>card.id===sourceId).x, 650);

  // Leaving Markdown clears the preview and commits an ordinary card move.
  await beginImageDrag(dropPoint);
  const outside = {x:1100,y:400};
  await mouse('mouseMoved', outside, {button:'left',buttons:1});
  assert.equal(await evaluate(`${card}.querySelector('.wb-drop-line').hidden`), true);
  await mouse('mouseReleased', outside, {button:'left',clickCount:1});
  await until('ordinary image move', async () => (await boardState()).cards.find(card=>card.id===sourceId).x !== 650);
  await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'patchCard',id:'${fixture.boardId}',cardId:'${sourceId}',patch:{x:650,y:80}})`);
  await evaluate(`${root}.querySelector('[aria-label="Zoom out"]').click()`);
  const zoomDrop = await evaluate(`(()=>{const r=${card}.querySelectorAll('.wb-rich-editor > p')[0].getBoundingClientRect();return {x:r.x+r.width/2,y:r.bottom-2}})()`);
  const beforeEmbed = await content(), assetsBefore = (await boardState()).assets.length;
  await beginImageDrag(zoomDrop);
  assert.equal(await evaluate(`${card}.querySelector('.wb-drop-line').hidden`), false);
  await shot('01a-card-drop-preview');
  await mouse('mouseReleased', zoomDrop, {button:'left',clickCount:1});
  await until('existing image embedded', async () => await images() === 3 && (await content()).includes('Existing image'));
  const embedded = await content(), boardAfter = await boardState();
  assert.ok(embedded.indexOf('Roast') < embedded.indexOf('Existing image') && embedded.indexOf('Existing image') < embedded.indexOf('Dropped one'), embedded);
  assert.equal(boardAfter.assets.length, assetsBefore);
  await until('source card removed', async () => !(await boardState()).cards.some(card=>card.id===sourceId));
  assert.equal(await evaluate(`${card}.querySelector('.wb-drop-line').hidden`), true);
  await shot('01b-card-embedded');
  // Drag the embedded image back onto empty canvas, first cancelling and then committing.
  const beginEmbeddedDrag = async point => {
    const start = await center(`[data-card-id="${fixture.cardId}"] .wb-markdown-image img[alt="Existing image"]`);
    await mouse('mouseMoved', start);
    await mouse('mousePressed', start, {button:'left',clickCount:1});
    await mouse('mouseMoved', {x:start.x+10,y:start.y}, {button:'left',buttons:1});
    await mouse('mouseMoved', point, {button:'left',buttons:1});
  };
  const canvasDrop = {x:1000,y:300};
  // Also exercise dragging from an inactive Markdown card.
  for (const type of ['mousePressed','mouseReleased']) await mouse(type, canvasDrop, {button:'left',clickCount:1});
  await beginEmbeddedDrag(canvasDrop);
  assert.equal(await evaluate(`${root}.querySelectorAll('.wb-placement').length`), 1);
  for (const type of ['keyDown','keyUp']) await cdp.send('Input.dispatchKeyEvent', {type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27}, shell);
  await mouse('mouseReleased', canvasDrop, {button:'left',clickCount:1});
  assert.equal(await evaluate(`${root}.querySelectorAll('.wb-placement').length`), 0);
  assert.equal(await images(), 3);
  assert.equal((await boardState()).cards.length, 1);
  await beginEmbeddedDrag(canvasDrop);
  await shot('01c-image-extraction-preview');
  await mouse('mouseReleased', canvasDrop, {button:'left',clickCount:1});
  await until('image moved to canvas', async () => (await content()) === beforeEmbed && (await boardState()).cards.length === 2);
  const extracted = (await boardState()).cards.find(card=>card.kind==='image');
  assert.equal(extracted.content, 'Existing image');
  assert.equal(extracted.assetId, boardAfter.assets[0].id);
  assert.equal((await boardState()).assets.length, assetsBefore);
  await shot('01d-image-extracted');
  await evaluate(`${root}.querySelector('[aria-label="Reset view"]').click()`);

  // Paste at the end of the card.
  await evaluate(`(async()=>{
    const data=new DataTransfer(); data.items.add(await imageFile('Pasted','#2f8f5b'));
    const editor=${card}.querySelector('.wb-rich-editor'); editor.focus();
    editor.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,composed:true,cancelable:true,clipboardData:data}));
  })()`);
  await until('pasted image', async () => await images() === 3);

  // Right-click uses the real menu; only the native picker is replaced.
  const last = await evaluate(`(()=>{const r=${card}.querySelector('.wb-rich-editor h1').getBoundingClientRect();return {x:r.x+40,y:r.y+r.height/2}})()`);
  await mouse('mouseMoved', last);
  for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, last, {button: 'right', clickCount: 1});
  await until('card menu', () => evaluate(`[...${root}.querySelectorAll('.wb-context-menu [role=menuitem]')].some(item=>item.textContent==='Image…')`));
  await shot('02-right-click-menu');
  await evaluate(`(async()=>{
    const input=${root}.querySelector('input[aria-label="Upload image"]'); input.click=()=>{};
    [...${root}.querySelectorAll('.wb-context-menu [role=menuitem]')].find(item=>item.textContent==='Image…').click();
    const data=new DataTransfer(); data.items.add(await imageFile('From menu','#7a4fb5')); input.files=data.files; input.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await until('menu image', async () => await images() === 4);
  text = await content();
  assert.ok(text.indexOf('Tomato soup') < text.indexOf('From menu') && text.indexOf('From menu') < text.indexOf('Roast'), text);

  // Resize with real pointer input, at a board zoom other than 100%.
  await evaluate(`${root}.querySelector('[aria-label="Zoom out"]').click()`);
  await evaluate(`${card}.querySelector('.wb-card-content').scrollTop=0`);
  const position = await evaluate(`${card}.style.left`);
  const handle = await center(`[data-card-id="${fixture.cardId}"] .wb-markdown-image-resize`);
  await mouse('mouseMoved', handle);
  await until('handle visible', () => evaluate(`getComputedStyle(${card}.querySelector('.wb-markdown-image-resize')).opacity === '1'`));
  await shot('03-resize-handle');
  await mouse('mousePressed', handle, {button: 'left', clickCount: 1});
  const height = await evaluate(`${card}.querySelector('.wb-markdown-image').getBoundingClientRect().height`);
  const end = {x: handle.x, y: handle.y - height * .4};
  await mouse('mouseMoved', end, {button: 'left', buttons: 1});
  await mouse('mouseReleased', end, {button: 'left', clickCount: 1});
  await until('resized image saved', async () => /#width=(5[5-9]|6[0-5])\)/.test(await content()));
  assert.equal(await evaluate(`${card}.style.left`), position, 'resizing an image must not drag the card');
  const offset = await evaluate(`(()=>{const image=${card}.querySelector('.wb-markdown-image').getBoundingClientRect(), row=${card}.querySelector('.wb-markdown-image').parentElement.getBoundingClientRect();return Math.abs(image.x+image.width/2-row.x-row.width/2)})()`);
  assert.ok(offset < 1, 'resized images stay centered');
  await mouse('mouseMoved', {x: 1200, y: 600});
  await until('resize bar hidden off hover', () => evaluate(`[...${card}.querySelectorAll('.wb-markdown-image-resize')].every(bar=>getComputedStyle(bar).opacity==='0')`));
  await evaluate(`${root}.querySelector('[aria-label="Reset view"]').click()`);
  await shot('04-resized');

  // An agent-style update lands while the editor keeps focus, then typing continues.
  const before = await content(), asset = /hydra-asset:([\da-f-]{36})/.exec(before)[1];
  await evaluate(`(()=>{${card}.querySelector('.wb-rich-editor').focus()})()`);
  await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'patchCard',id:'${fixture.boardId}',cardId:'${fixture.cardId}',patch:{content:${JSON.stringify(before + `\n\nAgent note\n\n![Agent](hydra-asset:${asset}#width=30)`)}}})`);
  await until('outside edit in focused editor', async () => await images() === 5 && await evaluate(`${card}.querySelector('.wb-rich-editor').textContent.includes('Agent note')`));
  await cdp.send('Input.insertText', {text: 'Typed after '}, shell);
  await until('typing kept the agent image', async () => {const value = await content(); return value.includes('Typed after') && value.includes('Agent note') && value.includes('#width=30');});

  // Saved echoes of earlier keystrokes must not rewind a focused editor.
  for (const letter of 'rapidly typed ') await cdp.send('Input.insertText', {text: letter}, shell);
  await until('rapid typing saved', async () => (await content()).includes('rapidly typed Typed after') === false && (await content()).includes('Typed after rapidly typed '));
  await evaluate(`${card}.querySelector('.wb-card-content').scrollTop=0`);
  await shot('05-final-card');
  await evaluate(`${card}.querySelector('.wb-card-content').scrollTop=1e6`);
  await shot('06-pasted-and-agent-images');
  // Click selects an image, in an inactive card and in one being edited; the key removes its row.
  const press = async key => {
    const code = {Backspace: 8, Delete: 46}[key];
    for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code}, shell);
  };
  const clickImage = async alt => {
    const point = await evaluate(`(()=>{const image=${card}.querySelector('.wb-markdown-image img[alt="${alt}"]');image.scrollIntoView({block:'center'});const r=image.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await mouse('mouseMoved', point);
    for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, point, {button: 'left', clickCount: 1});
    await until(`${alt} selected`, () => evaluate(`!!${card}.querySelector('.wb-markdown-image.ProseMirror-selectednode img[alt="${alt}"]')`));
  };
  const blank = {x: 1200, y: 600};
  for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, blank, {button: 'left', clickCount: 1});
  await until('card inactive', () => evaluate(`!${card}.classList.contains('wb-text-active')`));
  await clickImage('Dropped one');
  await shot('06a-image-selected');
  await press('Backspace');
  await until('image deleted with Backspace', async () => await images() === 4 && !(await content()).includes('Dropped one'));
  await clickImage('Dropped two');
  await press('Delete');
  await until('image deleted with Delete', async () => await images() === 3 && !(await content()).includes('Dropped two'));
  text = await content();
  assert.ok(!/\n{3,}/.test(text), 'deleted rows leave no blank paragraphs');
  assert.equal(await evaluate(`!!${card}`), true, 'deleting an image must not delete the card');

  // Read-only boards render the same references from portable file data.
  viewer.setBoard(await evaluate(`(async()=>{const board=hydra.whiteboards.snapshot().find(board=>board.id==='${fixture.boardId}');
    return {...board,assets:await Promise.all(board.assets.map(async asset=>({...asset,data:await hydra.whiteboards.readFile(board.id,asset.id)})))};})()`));
  await evaluate(`hydra.workspaces.createTab(${JSON.stringify(viewer.url)})`);
  const page = await cdp.attach((await until('viewer', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type === 'page' && target.url === viewer.url))).targetId);
  await until('read-only images', () => cdp.evaluate(page, "document.querySelectorAll('.wb-markdown-image img').length === 3 && [...document.querySelectorAll('.wb-markdown-image img')].every(image => image.naturalWidth === 800)"));
  assert.equal(await cdp.evaluate(page, "document.querySelectorAll('.wb-markdown-image-resize').length"), 0);
  assert.ok(Math.abs(await cdp.evaluate(page, "(()=>{const image=document.querySelector('.wb-markdown-image').getBoundingClientRect(), row=document.querySelector('.wb-markdown-image').parentElement.getBoundingClientRect();return image.width/row.width})()") - .6) < .06);
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, page);
  const readonly = path.join(artifacts, '07-read-only.png'); await writeFile(readonly, Buffer.from(data, 'base64')); screenshots.push(readonly);
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed: true, screenshots}, null, 2));
  console.log('PASS: Markdown card images', artifacts);
} catch (error) {await shot('failure').catch(() => {}); throw error;}
finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); if (cdp) await exited; else child.kill('SIGKILL');}
  finally {clearTimeout(kill); cdp?.socket.close(); await viewer.close(); log.end(); events.end(); console.log('Screenshots:', screenshots);}
}
