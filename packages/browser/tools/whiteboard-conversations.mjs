import {checkTabSpinner} from './tab-spinner-check.mjs';
import {checkFullscreen} from './whiteboard-fullscreen-check.mjs';
import {checkMarkdownTable} from '../../agents/tests/conversation-browser.mjs';
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, chmod, rm} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';
import {viewerFixture} from './whiteboard-viewer-fixture.mjs';
await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/whiteboard-conversations-'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}\nimport ${JSON.stringify(pathToFileURL(path.join(repoRoot, process.argv.includes('--spinner') ? 'packages/agents/tests/tab-spinner-codex-fixture.mjs' : 'packages/agents/tests/whiteboard-codex-fixture.mjs')).href)};\n`);
await chmod(executable, 0o755);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const root = "document.querySelector('webui-browser-app').shadowRoot", screenshots = [];
let child, exited, cdp, shell;
const viewer = await viewerFixture();
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--restore-last-session', '--no-first-run', '--no-default-browser-check',
    '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,1000', 'about:blank'],
    {env: {...process.env, HYDRA_CODEX_BIN: executable, HYDRA_AGENT_FIXTURE: artifacts, ...(process.argv.includes('--approval-preview') ? {HYDRA_AGENT_APPROVAL_TEST: 'preview'} : {})}, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError; child.on('error', error => {launchError = error;}); exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
  const info = await until('debugging port', async () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = info.trim().split('\n'); cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId); await until('ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true'"));
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;} finally {clearTimeout(kill); cdp?.socket.close();}
}
const el = selector => `${root}.querySelector(${JSON.stringify(selector)})`;
const evaluate = code => cdp.evaluate(shell, code);
const board = () => evaluate('hydra.whiteboards.snapshot()[0]');
const point = selector => evaluate(`(() => {const r=${el(selector)}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
async function mouse(type, p, button = 'left') {await cdp.send('Input.dispatchMouseEvent', {type, button, clickCount: 1, ...p}, shell);}
async function click(selector) {const p = await point(selector); await mouse('mouseMoved', p); await mouse('mousePressed', p); await mouse('mouseReleased', p);}
async function key(key, code) {for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code: key, windowsVirtualKeyCode: code, ...(key === 'Enter' && type === 'keyDown' ? {text: '\r'} : {})}, shell);}
async function screenshot(name) {const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell); const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); screenshots.push(file);}
async function checkPromptFocus(selector, name) {
  assert.equal(await evaluate(`${el(selector)}.matches(':focus-visible')`), true);
  assert.equal(await evaluate(`getComputedStyle(${el(selector)}).outlineStyle`), 'none', 'Composer suppresses the whiteboard textarea focus outline');
  await screenshot(name);
}
async function drag(p, dx, dy) {await mouse('mouseMoved', p); await mouse('mousePressed', p); await mouse('mouseMoved', {x: p.x + dx, y: p.y + dy, buttons: 1}); await mouse('mouseReleased', {x: p.x + dx, y: p.y + dy});}
async function menu() {
  const p = await point('.wb-viewport'); await mouse('mousePressed', p, 'right'); await mouse('mouseReleased', p, 'right');
  await until('menu', () => evaluate(`${el('.wb-context-menu')}.matches(':popover-open')`));
}
async function saved() {await until('saved', () => evaluate(`${el('.wb')}.dataset.saveState === 'Saved locally'`));}
// Conversations are native pages (chrome://hydra-agent) embedded in their card,
// so their own DOM and input live in the page's target, not the shell.
let conversation;
async function attachConversation(sessionId, standalone = false) {
  const prefix = `chrome://hydra-agent/${sessionId}`;
  const target = await until('conversation page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && (standalone ? t.url === prefix : t.url.startsWith(prefix + '?'))), 30000);
  conversation = await cdp.attach(target.targetId);
  await until('conversation page ready', () => cdp.evaluate(conversation, "document.documentElement.dataset.hydraReady === 'true'"));
  return conversation;
}
const pel = selector => `document.querySelector(${JSON.stringify(selector)})`;
const pevaluate = code => cdp.evaluate(conversation, code);
// Input reaches a page only while it is shown; let a scrolled target settle first.
const ppoint = async selector => {
  await until('conversation page shown', () => pevaluate("document.visibilityState === 'visible' && innerWidth > 0"));
  // A page that just loaded may still follow its transcript to the bottom; wait until the target holds still.
  let previous;
  for (let attempt = 0; attempt < 30; attempt++) {
    const p = await pevaluate(`new Promise(resolve => {const e=${pel(selector)}; e.scrollIntoView({block:'nearest'}); requestAnimationFrame(() => requestAnimationFrame(() => {const r=e.getBoundingClientRect(); resolve({x:r.x+r.width/2,y:r.y+r.height/2});}));})`);
    if (previous && previous.x === p.x && previous.y === p.y) return p;
    previous = p; await new Promise(resolve => setTimeout(resolve, 100));
  }
  return previous;
};
async function pclick(selector) {const p = await ppoint(selector); for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...p}, conversation);}
async function pkey(key, code, modifiers = 0) {for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type, key, code: key, windowsVirtualKeyCode: code, modifiers, ...(key === 'Enter' && type === 'keyDown' ? {text: '\r'} : {})}, conversation);}
async function checkPagePromptFocus(selector, name) {
  assert.equal(await pevaluate(`${pel(selector)}.matches(':focus-visible')`), true);
  assert.equal(await pevaluate(`getComputedStyle(${pel(selector)}).outlineStyle`), 'none', 'Composer suppresses the textarea focus outline');
  await screenshot(name);
}
try {
  await start();
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await click('.new-tab');
  await until('launcher options', () => evaluate(`!!${el('#launcher-results [role=option]')} && ${el('#launcher-results')}.getAttribute('aria-busy') === 'false'`));
  await click('#launcher-results [role=option]');
  await until('board', () => evaluate(`!!${el('.wb')}`), 30000);
  const id = (await board()).id;
  await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'rename',id:${JSON.stringify(id)},title:'Launch ideas'})`);
  await menu(); await screenshot('01-context-menu'); await click('.wb-context-menu button:last-child');
  await key('Escape', 27); assert.equal((await board()).cards.length, 0);
  await menu(); await click('.wb-context-menu button:last-child');
  const bounds = await evaluate(`(() => {const r=${el('.wb-viewport')}.getBoundingClientRect();return {x:r.x,y:r.y};})()`);
  // Panes resize from the center, so this lands at 520,100 with size 570x640.
  await drag({x: bounds.x + 805, y: bounds.y + 420}, 285, 320); await saved();
  await until('conversation', async () => (await board()).cards.length === 1);
  const card = (await board()).cards[0], selector = `[data-card-id="${card.id}"]`;
  assert.equal(card.kind, 'conversation'); assert.equal(card.width, 570); assert.equal(card.height, 640);
  const noteId = await evaluate(`(async () => {const id=crypto.randomUUID();await hydra.whiteboards.client.dispatch('change',{type:'putCard',id:${JSON.stringify(id)},card:{id,kind:'markdown',x:100,y:100,width:340,height:220,content:'# Homepage goals\\n\\nLaunch on Friday.\\n\\n- Clear product headline\\n- One primary action\\n- Show the product early'}});return id;})()`);
  await evaluate(`(async () => {const canvas=document.createElement('canvas');canvas.width=360;canvas.height=240;const ctx=canvas.getContext('2d');ctx.fillStyle='#e9e3fb';ctx.fillRect(0,0,360,240);ctx.fillStyle='#6350a5';ctx.font='24px sans-serif';ctx.fillText('Make room for ideas.',24,65);ctx.fillRect(24,100,150,40);ctx.fillStyle='white';ctx.font='15px sans-serif';ctx.fillText('Get started',55,125);const asset={id:crypto.randomUUID(),name:'mockup.png',data:canvas.toDataURL()};await hydra.whiteboards.client.dispatch('change',{type:'putCard',id:${JSON.stringify(id)},asset,card:{id:crypto.randomUUID(),kind:'image',assetId:asset.id,x:100,y:370,width:340,height:230,content:'Homepage mockup'}});})()`);
  assert.equal(await evaluate(`!!${el(selector + ' .agent-app')}`), false, 'the shell no longer draws conversations');
  await attachConversation(card.sessionId);
  assert.equal(await pevaluate('location.search'), `?board=${id}&card=${card.id}`, 'the page knows its board and card');
  await until('setup', () => pevaluate(`!!${pel('.agent-embedded .setup')}`)); await screenshot('02-conversation-setup');
  const transform = await evaluate(`${el('.wb-world')}.style.transform`);
  // The conversation is a native page: Command and trackpad state reach the
  // shell as they do over web cards (patch 0024; whiteboard-browser-smoke).
  const commandKey = held => cdp.send('Input.dispatchKeyEvent', {type: held ? 'rawKeyDown' : 'keyUp', key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91, nativeVirtualKeyCode: 55, modifiers: held ? 4 : 0}, shell);
  const trackpad = async touches => evaluate(`window.dispatchEvent(new CustomEvent('hydra-trackpad', {detail:${JSON.stringify({command: true, cancelled: false, anchor: await point(selector + ' .wb-browser-surface'), touches})}}))`);
  await commandKey(true);
  await trackpad([{id: 'a', x: 0, y: 0}, {id: 'b', x: 100, y: 0}]);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseWheel', modifiers: 4, ...await point(selector + ' .wb-browser-surface'), deltaX: 0, deltaY: 70}, shell);
  await trackpad([{id: 'a', x: 0, y: 20}, {id: 'b', x: 100, y: 20}]);
  await until('Command wheel pans', () => evaluate(`${el('.wb-world')}.style.transform !== ${JSON.stringify(transform)}`));
  await trackpad([]); await commandKey(false);
  await click('[aria-label="Reset view"]');
  await click('.wb-conversation-content');
  assert.equal(await evaluate(`${el(selector)}.dataset.active`), 'true');
  await until('model', () => pevaluate(`${pel('[aria-label="Model"]')}?.textContent.includes('Test model')`));
  await pclick('[aria-label="First prompt"]'); await cdp.send('Input.insertText', {text: 'Review the note and mockup to my left'}, conversation);
  await checkPagePromptFocus('[aria-label="First prompt"]', 'setup-prompt-focused');
  await checkFullscreen({cdp, shell, root, selector, screenshot});
  assert.equal(await pevaluate(`${pel('[aria-label="First prompt"]')}.value`), 'Review the note and mockup to my left', 'fullscreen keeps the page and its draft');
  await pclick('[aria-label="Start agent"]');
  if (process.argv.includes('--spinner')) {
    await checkTabSpinner({cdp, shell, root, evaluate, click, mouse, point, screenshot, artifacts, sessionId: card.sessionId});
  } else if (process.argv.includes('--approval-preview')) {
    await until('scoped before preview', () => pevaluate(`${pel('.approval-before')}?.textContent.includes('Launch on Friday')`));
    assert.equal(await pevaluate(`${pel('[data-action="approve"]')}.disabled`), false);
    assert.equal(await pevaluate(`${pel('.approval-group')}.querySelectorAll('input').length`), 0);
    await until('visible approval action', () => pevaluate(`(() => {const button=${pel('[data-action="approve"]')}.getBoundingClientRect();const footer=${pel('.conversation footer')}.getBoundingClientRect();return button.top >= footer.top && button.bottom <= footer.bottom;})()`));
    assert.equal(await pevaluate(`!!${pel('.conversation footer .approval-group')} && !${pel('.conversation .composer')}`), true);
    await screenshot('approval-before-after-embedded');
    await click('.wb-conversation-content');
    await pclick('[data-action="stop"]');
    await until('stopped approval', () => pevaluate(`${pel('.turn-interrupted')}?.textContent === 'You interrupted the agent'`));
    console.log('PASS: scoped before/after preview and one-click approval layout in embedded whiteboard');
  } else if (process.argv.includes('--cancel')) {
    await until('live work', () => pevaluate(`!!${pel('.step-heading')} && !!${pel('.step-title')}`));
    await pclick('.step-heading');
    await pclick('.tool-heading');
    await until('tool output', () => pevaluate(`${pel('.tool-output pre')}?.textContent.length > 0`));
    const before = await pevaluate(`${pel('.tool-output pre')}.textContent`);
    await screenshot('before-interruption');
    await pclick('.composer [aria-label="Stop"]');
    await until('cancelled', () => pevaluate(`${pel('.turn-interrupted')}?.textContent === 'You interrupted the agent'`));
    const checkCancelled = async () => {
      assert.equal(await pevaluate(`${pel('.work-heading')}.getAttribute('aria-expanded')`), 'true');
      assert.ok(await pevaluate(`${pel('.work-timeline')}.textContent.includes('Reading the note')`));
      assert.equal(await pevaluate(`${pel('.step-title')}.textContent`), 'Checking the nearby note and mockup.');
      assert.equal(await pevaluate(`!!${pel('.turn-error')} || !!${pel('.is-active')}`), false);
      assert.equal(await pevaluate(`${pel('.turn-interrupted')}.previousElementSibling.className`), 'work-timeline');
    };
    await checkCancelled();
    assert.equal(await pevaluate(`${pel('.tool-output pre')}.textContent`), before);
    await screenshot('after-interruption-expanded-output');
    await pevaluate(`${pel('.step-heading')}.scrollIntoView({block: 'center'})`);
    await pclick('.step-heading');
    await until('tool group collapsed', () => pevaluate(`!${pel('.tool-output')}`));
    await pevaluate(`${pel('.work-heading')}.scrollIntoView({block: 'start'})`);
    await screenshot('after-interruption');
    await pclick('.work-heading');
    assert.equal(await pevaluate(`!!${pel('.work-timeline')}`), false);
    await pclick('.work-heading');
    await saved();
    await stop(); await start();
    await until('restored board', () => evaluate('hydra.whiteboards.snapshot().length > 0'));
    await evaluate(`hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t => t.url === 'hydra-whiteboard://${id}').id)`);
    await attachConversation(card.sessionId);
    await until('reopened cancelled history', () => pevaluate(`!!${pel('.turn-interrupted')} && !!${pel('.step-title')}`));
    await checkCancelled();
    await screenshot('reopened-interruption');
    console.log('PASS: cancellation retains activity, expanded tool output and summary; reopened history stays visible');
  } else {
  await until('live work', () => pevaluate(`${pel('.work-timeline')}?.textContent.includes('Read the board')`)); await screenshot('03-reading-whiteboard');
  await writeFile(path.join(artifacts, 'release'), 'ready');
  await until('answer', () => pevaluate(`${pel('.final-response')}?.textContent.includes('Launch on Friday')`));
  await until('card named after the session', async () => (await board()).cards.find(c => c.id === card.id).content === await pevaluate('document.title'));
  await checkMarkdownTable(code => pevaluate(`(() => {const root = document; ${code}})()`));
  await pevaluate(`${pel('.final-response table')}.scrollIntoView({block: 'center'})`);
  await screenshot('markdown-table-embedded');
  // Links open real workspace tabs; whiteboard links also support pointer placement.
  const link = '.final-response table a';
  const linkUrl = await pevaluate(`${pel(link)}.href`);
  const revealLink = () => pevaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{${pel(link)}.scrollIntoView({block:'center'});requestAnimationFrame(resolve);})))`);
  const returnToBoard = async () => {
    await evaluate(`hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t=>t.url==='hydra-whiteboard://${id}').id)`);
    await attachConversation(card.sessionId);
    await until('conversation remounted', () => evaluate(`!!${el(selector + ' .wb-browser-surface cr-tab-webview')}`) );
    await until('conversation kept', () => pevaluate(`!!${pel(link)}`));
    await click('.wb-conversation-content');
    await revealLink();
  };
  const tabCount = () => evaluate('hydra.database.snapshot().tabs.length');
  const tabsBefore = await tabCount();
  await until('turn finished', () => pevaluate(`!!${pel('.composer [aria-label="Send"]')}`));
  await click('.wb-conversation-content');
  await revealLink();
  const options = link;
  await pclick(options);
  await until('link menu', () => evaluate(`${el('.wb-link-menu')}.matches(':popover-open')`));
  assert.equal(await tabCount(), tabsBefore, 'Link click opens a menu, not a tab');
  assert.equal(await pevaluate(`!!${pel('.conversation-link-options')}`), false, 'No caret');
  assert.deepEqual(await evaluate(`[...${el('.wb-link-menu')}.querySelectorAll('button')].map(button=>button.textContent.trim())`), ['Open in new tab', 'Place on whiteboard']);
  await screenshot('link-options');
  await click('.wb-link-menu button:first-child');
  await until('menu creates tab', async () => await tabCount() === tabsBefore + 1);
  await returnToBoard();
  await click('[aria-label="Zoom out"]');
  // Include both pan and zoom in the expected drop coordinates.
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel', modifiers:4, x:bounds.x+50, y:bounds.y+50, deltaX:20, deltaY:30}, shell);
  await click('.wb-conversation-content');
  await revealLink();
  await pclick(options);
  await until('link menu after zoom', () => evaluate(`${el('.wb-link-menu')}.matches(':popover-open')`));
  const dragOption = '.wb-link-menu button:last-child';
  const destination = {x: bounds.x + 80, y: bounds.y + 60};
  const expected = await evaluate(`(() => {const r=${el('.wb-viewport')}.getBoundingClientRect();const matrix=new DOMMatrix(getComputedStyle(${el('.wb-world')}).transform);return {x:(${destination.x}-r.left-matrix.e)/matrix.a,y:(${destination.y}-r.top-matrix.f)/matrix.d,zoom:matrix.a};})()`);
  const cardsBefore = (await board()).cards.length;
  await click(dragOption);
  assert.equal((await board()).cards.length, cardsBefore, 'Menu click only arms placement');
  assert.equal(await evaluate(`getComputedStyle(${el('.wb-placement-input')}).cursor`), 'crosshair');
  await screenshot('link-crosshair');
  // Dragging from the center by half the size puts the top-left corner at the destination.
  const paneCenter = {x: destination.x + 180, y: destination.y + 140};
  await mouse('mousePressed', paneCenter); await mouse('mouseMoved', {x: paneCenter.x + 180, y: paneCenter.y + 140, buttons:1});
  await screenshot('link-placement-preview');
  await key('Escape', 27); await mouse('mouseReleased', paneCenter);
  assert.equal((await board()).cards.length, cardsBefore, 'Escape cancels link placement');
  await click('.wb-conversation-content');
  await pclick(options);
  await until('link menu again', () => evaluate(`${el('.wb-link-menu')}.matches(':popover-open')`));
  await click(dragOption); await drag(paneCenter, 180, 140);
  await until('browser placed', async () => (await board()).cards.some(c=>c.kind==='browser'));
  await saved();
  const linkedBrowser = (await board()).cards.find(c=>c.kind==='browser');
  assert.equal(linkedBrowser.content, linkUrl);
  assert.ok(Math.abs(linkedBrowser.width - 360/expected.zoom)<1 && Math.abs(linkedBrowser.height - 280/expected.zoom)<1, 'Drag determines size at current zoom');
  assert.ok(Math.abs(linkedBrowser.x-expected.x)<1 && Math.abs(linkedBrowser.y-expected.y)<1, 'Drop uses canvas coordinates');
  await until('browser surface', () => evaluate(`!!${el(`[data-card-id="${linkedBrowser.id}"] .wb-browser-surface`)}?.firstElementChild`));
  await screenshot('link-browser-placed');
  await click('[aria-label="Reset view"]');
  const created = JSON.parse(await readFile(path.join(artifacts, 'created-card.json'), 'utf8'));
  await until('agent-created HTML synchronized', async () => (await board()).cards.some(c => c.id === created.id && c.content === created.content));
  await screenshot('07-agent-created-card');
  await click('.wb-conversation-content');
  await pkey('Backspace', 8);
  await key('Backspace', 8);
  assert.ok((await board()).cards.some(item => item.id === card.id), 'Backspace inside an active conversation does not delete its card');
  // Scrolling works without activation, including after clicking outside.
  await click('[aria-label="Whiteboard title"]');
  // Start above the bottom, then verify scrolling does not move the board.
  await pevaluate(`${pel('.transcript')}.scrollTop=0`);
  const beforeWheel = await evaluate(`${el('.wb-world')}.style.transform`);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseWheel', ...await ppoint('.transcript'), deltaX: 0, deltaY: 160}, conversation);
  await until('transcript scroll', () => pevaluate(`${pel('.transcript')}.scrollTop > 0`));
  assert.equal(await evaluate(`${el('.wb-world')}.style.transform`), beforeWheel);
  await pevaluate(`${pel('.transcript')}.scrollTop=${pel('.transcript')}.scrollHeight`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel', ...await ppoint('.transcript'), deltaX:0, deltaY:160}, conversation);
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  assert.equal(await evaluate(`${el('.wb-world')}.style.transform`), beforeWheel, 'scroll boundary cannot pan board');

  await screenshot('04-active-conversation'); await key('Escape', 27);
  assert.equal(await evaluate(`${el(selector)}.dataset.active`), 'false');
  await drag(await point(selector + ' .wb-resize'), 50, 30); await saved();
  assert.equal((await board()).cards[0].width, 620);
  // Move at non-unit zoom and cancel a resize without committing geometry.
  await click('[aria-label="Zoom out"]');
  const beforeMove = (await board()).cards[0]; await drag(await point(selector + ' .wb-card-top'), 25, 10); await saved();
  assert.ok(Math.abs((await board()).cards[0].x - beforeMove.x - 30) < 1);
  const resizePoint = await point(selector + ' .wb-resize'); await mouse('mousePressed', resizePoint); await mouse('mouseMoved', {...resizePoint, x: resizePoint.x + 80, buttons: 1}); await key('Escape', 27); await mouse('mouseReleased', {...resizePoint, x: resizePoint.x + 80});
  assert.equal((await board()).cards[0].width, 620); await click('[aria-label="Reset view"]');
  await click('.wb-conversation-content'); await pclick('[aria-label="Message agent"]'); await cdp.send('Input.insertText', {text: 'What changed in the note?'}, conversation);
  await checkPagePromptFocus('[aria-label="Message agent"]', 'follow-up-prompt-focused');
  await pkey('Tab', 9);
  await pkey('Tab', 9, 8);
  await checkPagePromptFocus('[aria-label="Message agent"]', 'follow-up-keyboard-focused');
  // A board edit the shell has not saved yet reaches the agent: the page asks
  // the window to flush before the turn starts (agents/server/agent-page.mjs).
  await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'patchCard',id:${JSON.stringify(id)},cardId:${JSON.stringify(noteId)},patch:{content:'# Updated plan\\n\\nLaunch on Monday.'}})`);
  assert.equal(await pevaluate(`${pel('[aria-label="Message agent"]')}.value`), 'What changed in the note?', 'Board updates preserve the composer draft');
  await pkey('Enter', 13, 4);
  await until('updated answer', () => pevaluate(`${pel('.transcript')}.textContent.includes('Launch on Monday')`));
  const context = JSON.parse(await readFile(path.join(artifacts, 'context-2.json'), 'utf8')); assert.match(context.prompt, /Launch on Monday/);
  const persisted = (await board()).cards[0]; await stop(); await start();
  await until('restored board', () => evaluate('hydra.whiteboards.snapshot().length > 0'));
  await evaluate(`hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t=>t.url==='hydra-whiteboard://${id}').id)`);
  await attachConversation(card.sessionId);
  await until('restored conversation', () => pevaluate(`${pel('.transcript')}?.textContent.includes('Launch on Monday')`));
  assert.deepEqual((await board()).cards.find(c=>c.id===linkedBrowser.id), linkedBrowser);
  assert.deepEqual((await board()).cards[0], persisted); assert.equal(await readFile(path.join(artifacts, 'count'), 'utf8'), '2');
  await screenshot('05-restored-conversation');
  await click('.wb-conversation-content'); await click('[aria-label="Whiteboard title"]');
  assert.equal(await evaluate(`${el(selector)}.dataset.active`), 'false');
  const snapshot = await board();
  viewer.setBoard({...snapshot, cards: snapshot.cards.map(({sessionId, ...card}) => card)});
  await evaluate(`hydra.workspaces.createTab(${JSON.stringify(viewer.url)})`);
  const viewerTarget = await until('published page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === viewer.url));
  const page = await cdp.attach(viewerTarget.targetId);
  await until('conversation placeholder', () => cdp.evaluate(page, "!!document.querySelector('.wb-conversation-placeholder')"));
  assert.equal(await cdp.evaluate(page, "!!document.querySelector('.agent-app, textarea')"), false);
  await cdp.send('Page.captureScreenshot', {format: 'png'}, page);
  await screenshot('06-published-placeholder');
  await evaluate(`hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t=>t.url==='hydra-whiteboard://${id}').id)`);
  await until('card remounted', () => evaluate(`!!${el(selector)}`));
  // The same conversation in a standalone agent tab has ordinary links only.
  await evaluate(`hydra.workspaces.createTab('chrome://hydra-agent/${card.sessionId}')`);
  await attachConversation(card.sessionId, true);
  await until('standalone conversation', () => pevaluate(`!!${pel('.agent-host .final-response table a')}`));
  assert.equal(await pevaluate(`!!${pel('.agent-host .conversation-link-options')}`), false);
  const standaloneTabs = await tabCount();
  await pclick('.agent-host .final-response table a');
  await until('standalone link creates tab', async () => await tabCount() === standaloneTabs + 1);
  await returnToBoard();
  // Keyboard users open the menu from the conversation page; its choices are
  // the shell's, as for links in web cards.
  await pevaluate(`${pel(options)}.focus()`);
  await pkey('Enter', 13);
  await until('keyboard opens menu', () => evaluate(`${el('.wb-link-menu')}.matches(':popover-open')`));
  const keyboardCards = (await board()).cards.length;
  await click(dragOption);
  assert.equal((await board()).cards.length, keyboardCards, 'Choosing placement does not place a browser yet');
  assert.equal(await evaluate(`!!${el('.wb-placing')}`), true, 'Choosing placement arms it');
  await key('Escape', 27); // Cancel placement.
  await key('Escape', 27); // Leave the conversation before deleting its card.
  const emptyPoint = {x: bounds.x + 1100, y: bounds.y + 850};
  await mouse('mousePressed', emptyPoint, 'right'); await mouse('mouseReleased', emptyPoint, 'right');
  await until('new pane menu', () => evaluate(`${el('.wb-context-menu')}.matches(':popover-open')`));
  await evaluate(`[...${el('.wb-context-menu')}.querySelectorAll('button')].find(button=>button.textContent==='New Web Pane').click()`);
  await key('Enter', 13);
  await until('blank pane after cancelled link', async () => (await board()).cards.some(c=>c.kind==='browser' && c.content==='about:blank'));
  const blankPane = (await board()).cards.find(c=>c.kind==='browser' && c.content==='about:blank');
  await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'removeCard',id:${JSON.stringify(id)},cardId:${JSON.stringify(blankPane.id)}})`);
  // Editable Markdown links use the same menu as conversation links.
  const markdownLinkId = await evaluate(`(async () => {const cardId=crypto.randomUUID();await hydra.whiteboards.client.dispatch('change',{type:'putCard',id:${JSON.stringify(id)},card:{id:cardId,kind:'markdown',x:100,y:400,width:340,height:240,content:'[Project reference](https://example.com/markdown)'}});return cardId;})()`);
  const markdownLink = `[data-card-id="${markdownLinkId}"] a`;
  await until('Markdown link', () => evaluate(`!!${el(markdownLink)}`));
  await click(markdownLink);
  await until('Markdown menu', () => evaluate(`${el('.wb-link-menu')}.matches(':popover-open')`));
  await screenshot('markdown-link-menu');
  await key('ArrowDown', 40); await key('Enter', 13); await key('Enter', 13);
  await until('Markdown URL placed', async () => (await board()).cards.some(c => c.content === 'https://example.com/markdown'));
  const markdownPane = (await board()).cards.find(c => c.kind === 'browser' && c.content === 'https://example.com/markdown');
  assert.equal(markdownPane.width, 520); assert.equal(markdownPane.height, 576);
  for (const cardId of [markdownPane.id, markdownLinkId]) await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'removeCard',id:${JSON.stringify(id)},cardId:${JSON.stringify(cardId)}})`);
  const htmlLinkId = await evaluate(`(async () => {const cardId=crypto.randomUUID();await hydra.whiteboards.client.dispatch('change',{type:'putCard',id:${JSON.stringify(id)},card:{id:cardId,kind:'code',x:100,y:400,width:340,height:240,content:'<style>body{font:18px system-ui;padding:20px;background:#f5f3ff}</style><h2>HTML reference</h2><a href="https://example.com/html">Read the guide</a>'}});return cardId;})()`);
  const htmlCard = `[data-card-id="${htmlLinkId}"]`;
  await until('HTML frame', () => evaluate(`!!${el(htmlCard + ' iframe')}`));
  await evaluate(`window.dispatchEvent(new MessageEvent('message',{source:window,data:{type:'hydra-whiteboard-link',url:'https://example.com/forged',x:20,y:20}}))`);
  assert.equal(await evaluate(`${el('.wb-link-menu')}.matches(':popover-open')`), false, 'Unrelated senders cannot open the preview link menu');
  const previewTarget = await until('HTML link target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.url.startsWith('chrome-untrusted://hydra-whiteboard-preview/') && decodeURIComponent(t.url).includes('HTML reference')));
  const preview = await cdp.attach(previewTarget.targetId);
  const offset = await evaluate(`(() => {const r=${el(htmlCard + ' iframe')}.getBoundingClientRect();return {x:r.left,y:r.top};})()`);
  const linkPoint = await cdp.evaluate(preview, `(() => {const r=document.querySelector('a').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await mouse(type, {x:offset.x+linkPoint.x,y:offset.y+linkPoint.y});
  await until('HTML menu', () => evaluate(`${el('.wb-link-menu')}.matches(':popover-open')`));
  await screenshot('html-link-menu');
  await click(dragOption); await key('Enter', 13);
  await until('HTML URL placed', async () => (await board()).cards.some(c => c.content === 'https://example.com/html'));
  const htmlPane = (await board()).cards.find(c => c.kind === 'browser' && c.content === 'https://example.com/html');
  for (const cardId of [htmlPane.id, htmlLinkId]) await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'removeCard',id:${JSON.stringify(id)},cardId:${JSON.stringify(cardId)}})`);

  await saved();
  await click(selector + ' .wb-card-top'); await key('Backspace', 8);
  await until('inactive conversation deleted', async () => !(await board()).cards.some(item => item.id === card.id));
  }
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed: true, screenshots}, null, 2));
  if (!process.argv.includes('--spinner') && !process.argv.includes('--approval-preview') && !process.argv.includes('--cancel')) console.log('PASS: conversation links create tabs, link menu and keyboard access, crosshair sizing with pan/zoom and cancellation, Markdown and HTML link menus, persistence, and existing conversation checks');
  console.log(screenshots.join('\n'));
} catch (error) {await screenshot('failure').catch(() => {}); console.error('Artifacts:', artifacts); throw error;}
finally {await stop(); await viewer.close(); events.end(); browserLog.end();}
