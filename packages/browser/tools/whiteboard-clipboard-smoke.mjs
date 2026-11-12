import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, rm, chmod} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';
import './ui.mjs';
const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'whiteboard-clipboard-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}\nimport ${JSON.stringify(pathToFileURL(path.join(repoRoot, 'packages/agents/tests/clipboard-codex-fixture.mjs')).href)};\n`);
await chmod(executable, 0o755);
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
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,950', ...(launches++ === 0 ? ['about:blank'] : [])], {env: {...process.env, HYDRA_CODEX_BIN: executable, HYDRA_AGENT_FIXTURE: artifacts}, stdio: ['ignore', 'pipe', 'pipe']});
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
async function marquee(start, end, modifiers = 0, cancel = false) {
  const offset = await cdp.evaluate(shell, `(() => {const r=${element('.wb-viewport')}.getBoundingClientRect(); const m=new DOMMatrix(getComputedStyle(${element('.wb-world')}).transform); return {x:r.x+m.e,y:r.y+m.f,zoom:m.a};})()`);
  const point = p => ({x:offset.x+p.x*offset.zoom,y:offset.y+p.y*offset.zoom});
  await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', clickCount:1, modifiers, ...point(start)}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', button:'left', buttons:1, modifiers, ...point(end)}, shell);
  if (cancel) await key('Escape', 'Escape', 27);
  else await screenshot('selection-rectangle');
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', clickCount:1, modifiers, ...point(end)}, shell);
}
const selectedCount = () => cdp.evaluate(shell, `${root}.querySelectorAll('.wb-selected').length`);
// CDP supplies the platform edit command that macOS associates with Cmd+C/V.
async function clipboardKey(action) {
  const key = action === 'Copy' ? 'c' : 'v', code = 'Key' + key.toUpperCase();
  await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key, code, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers: 4, commands: [action]}, shell);
  await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key, code, modifiers: 0}, shell);
}
async function panesReady(count) {
  await until('native panes ready', () => cdp.evaluate(shell, `(() => {
    const panes=[...${root}.querySelectorAll('.wb-browser-surface cr-tab-webview')];
    return panes.length===${count} && panes.every(pane=>pane.shadowRoot?.querySelector('embed[data-content-id]'));
  })()`));
}
try {
  await start();
  if (!process.argv.includes('--conversation-only')) {
  const fixture = await cdp.evaluate(shell, `(async () => {
    const id = crypto.randomUUID();
    await hydra.whiteboards.client.dispatch('change', {type:'create', id});
    await hydra.whiteboards.client.dispatch('change', {type:'rename', id, title:'Copy and paste — source'});
    const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 300;
    const context = canvas.getContext('2d'); context.fillStyle = '#d9ccb2'; context.fillRect(0,0,600,300);
    context.fillStyle = '#514938'; context.font = 'bold 48px sans-serif'; context.fillText('Knitwear sample', 100, 165);
    const asset = await hydra.whiteboards.uploadFile(id, 'knitwear.png', canvas.toDataURL().split(',')[1]);
    const cards = [
      {id:crypto.randomUUID(),kind:'markdown',x:70,y:90,width:330,height:350,content:'# Collection\\n\\n![Knitwear](hydra-asset:'+asset.id+'#width=80)\\n\\nAutumn notes'},
      {id:crypto.randomUUID(),kind:'browser',x:470,y:90,width:420,height:350,content:'about:blank'},
      {id:crypto.randomUUID(),kind:'markdown',x:70,y:540,width:330,height:100,content:'Leave this card behind'}
    ];
    for (const card of cards) await hydra.whiteboards.client.dispatch('change',{type:'putCard',id,card});
    await hydra.workspaces.createTab('hydra-whiteboard://'+id);
    return {id,cards};
  })()`);
  fixtureBoardId = fixture.id;
  const sourceId = fixture.id;
  const first = `[data-card-id="${fixture.cards[0].id}"]`;
  await until('image loaded', () => cdp.evaluate(shell, `${element(first + ' .wb-markdown-image img')}?.naturalWidth === 600`));
  await check('Cmd+C / Cmd+V duplicates the selected image in its card', async () => {
    await click(first + ' .wb-markdown-image img');
    await until('image selected', () => cdp.evaluate(shell, `!!${element(first + ' .ProseMirror-selectednode')}`));
    await screenshot('01-selected-image');
    await clipboardKey('Copy'); await clipboardKey('Paste');
    await until('image duplicated', () => cdp.evaluate(shell, `${element(first)}.querySelectorAll('.wb-markdown-image img').length === 2`));
    await saved();
    const value = (await board()).cards[0].content;
    assert.equal((value.match(/hydra-asset:/g) || []).length, 2);
    assert.equal((value.match(/#width=80/g) || []).length, 2);
    await screenshot('02-duplicated-image');
  });
  await check('text fields retain native copy and paste even with cards selected', async () => {
    await click('[aria-label="Whiteboard title"]');
    await cdp.evaluate(shell, `${element('[aria-label="Whiteboard title"]')}.setSelectionRange(0,4)`);
    await clipboardKey('Copy');
    await cdp.evaluate(shell, `${element('[aria-label="Whiteboard title"]')}.select()`);
    await clipboardKey('Paste');
    assert.equal(await cdp.evaluate(shell, `${element('[aria-label="Whiteboard title"]')}.value`), 'Copy');
    assert.equal((await board()).cards.length, 3);
    await cdp.evaluate(shell, `${element('[aria-label="Whiteboard title"]')}.select()`);
    await cdp.send('Input.insertText', {text:'Copy and paste — source'}, shell);
    await cdp.evaluate(shell, `${element('.wb-viewport')}.focus()`);
    await saved();
  });
  await check('Cmd+C copies the full mixed selection and survives switching boards', async () => {
    await marquee({x:40,y:480},{x:930,y:80});
    assert.equal(await selectedCount(), 2);
    await clipboardKey('Copy');
    await screenshot('03-mixed-selection');
    fixtureBoardId = await cdp.evaluate(shell, `(async () => {
      const id=crypto.randomUUID(); await hydra.whiteboards.client.dispatch('change',{type:'create',id});
      await hydra.whiteboards.client.dispatch('change',{type:'rename',id,title:'Copy and paste — destination'});
      await hydra.workspaces.createTab('hydra-whiteboard://'+id); return id;
    })()`);
    await until('destination open', () => cdp.evaluate(shell, `${element('[aria-label="Whiteboard title"]')}?.value === 'Copy and paste — destination'`));
    await click('.wb-viewport');
    await clipboardKey('Paste');
    await until('selection pasted', async () => (await board()).cards.length === 2);
    await saved();
    const pasted = await board();
    assert.deepEqual(pasted.cards.map(card => card.kind), ['markdown','browser']);
    assert.equal(pasted.cards[1].x - pasted.cards[0].x, 400);
    assert.ok(pasted.cards.every(card => !fixture.cards.some(original => original.id === card.id)));
    assert.equal(await selectedCount(), 2);
    await until('copied images loaded', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.wb-markdown-image img')].filter(img=>img.naturalWidth===600).length === 2`));
    await panesReady(1);
    await screenshot('04-cross-board-paste');
  });
  await check('pasting again from the canvas duplicates the whole selection without changing the source', async () => {
    const before = await board();
    // Native web panes take focus when created; return to the canvas.
    await marquee({x:40,y:750},{x:41,y:751});
    await clipboardKey('Paste');
    await until('second paste', async () => (await board()).cards.length === 4);
    const after = await board();
    assert.equal(new Set(after.cards.map(card => card.id)).size, 4);
    assert.equal(after.cards[2].x - before.cards[0].x, 24);
    assert.equal(after.cards[3].x - after.cards[2].x, 400);
    assert.equal(await selectedCount(), 2);
    assert.equal(await cdp.evaluate(shell, `hydra.whiteboards.snapshot().find(board=>board.id==='${sourceId}').cards.length`), 3);
    await panesReady(2);
    await screenshot('05-repeat-paste');
  });
  await check('copying pasted cards duplicates them on the same board', async () => {
    const before = await board();
    await click(`[data-card-id="${before.cards[2].id}"] .wb-card-top`);
    await clipboardKey('Copy'); await clipboardKey('Paste');
    await until('same board paste', async () => (await board()).cards.length === 6);
    const after = await board();
    assert.equal(after.cards[4].x, before.cards[2].x + 24);
    assert.equal(after.cards[5].x - after.cards[4].x, 400);
    await panesReady(3);
    assert.equal(await selectedCount(), 2);
  });
  await check('copied content and assets survive reopening the browser', async () => {
    const before = await board();
    const boardTab = await cdp.evaluate(shell, 'hydra.workspaces.state().selectedId');
    await stop(); await start();
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(${JSON.stringify(boardTab)})`);
    await until('restored board', async () => (await board())?.cards.length === 6);
    assert.deepEqual(await board(), before);
    await until('restored images', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.wb-markdown-image img')].filter(img=>img.naturalWidth===600).length === 6`));
  });
  }
  await check('conversation paste preserves history and continues an independent provider session', async () => {
    const original = await cdp.evaluate(shell, `(async () => {
      const id=crypto.randomUUID(), cardId=crypto.randomUUID(), sessionId=crypto.randomUUID();
      await hydra.whiteboards.client.dispatch('change',{type:'create',id});
      await hydra.whiteboards.client.dispatch('change',{type:'rename',id,title:'Conversation — original'});
      await hydra.whiteboards.client.dispatch('change',{type:'putCard',id,card:{id:cardId,sessionId,kind:'conversation',x:80,y:60,width:570,height:640,content:''}});
      await hydra.workspaces.createTab('hydra-whiteboard://'+id);return {id,cardId,sessionId};
    })()`);
    await until('conversation setup', () => cdp.evaluate(shell, `!!${element('[aria-label="First prompt"]')}`));
    await click('.wb-conversation-content');
    await until('test model', () => cdp.evaluate(shell, `${element('[aria-label="Model"]')}?.textContent.includes('Test model')`));
    await click('[aria-label="First prompt"]');
    await cdp.send('Input.insertText', {text:'Remember the blue sweater'}, shell);
    await click('[aria-label="Start agent"]');
    await until('original response', () => cdp.evaluate(shell, `${element('.final-response')}?.textContent.includes('Remember the blue sweater')`));
    await key('Escape','Escape',27);
    await marquee({x:60,y:740},{x:680,y:40});
    assert.equal(await selectedCount(), 1);
    await screenshot('conversation-selected');
    await clipboardKey('Copy');
    await until('conversation in clipboard', async () => (await cdp.evaluate(shell, 'navigator.clipboard.readText()', true)).includes(original.sessionId));
    fixtureBoardId = await cdp.evaluate(shell, `(async () => {const id=crypto.randomUUID();await hydra.whiteboards.client.dispatch('change',{type:'create',id});await hydra.whiteboards.client.dispatch('change',{type:'rename',id,title:'Conversation — independent copy'});await hydra.workspaces.createTab('hydra-whiteboard://'+id);return id;})()`);
    await until('copy board', () => cdp.evaluate(shell, `${element('[aria-label="Whiteboard title"]')}?.value==='Conversation — independent copy'`));
    await click('.wb-viewport'); await clipboardKey('Paste');
    await until('conversation card pasted', async () => {
      const state = await cdp.evaluate(shell, `${element('.wb')}.dataset.saveState`);
      if (state !== 'Saved locally' && state !== 'Saving…') console.log('Paste state:', state);
      return (await board()).cards.length === 1;
    });
    await until('copied transcript', () => cdp.evaluate(shell, `${element('.final-response')}?.textContent.includes('Remember the blue sweater')`));
    const pasted = (await board()).cards[0]; assert.notEqual(pasted.sessionId, original.sessionId);
    await screenshot('06-copied-conversation');
    await click('.wb-conversation-content'); await click('[aria-label="Message agent"]');
    await cdp.send('Input.insertText', {text:'Add green trousers'}, shell);
    await key('Enter','Enter',13,4);
    await until('independent continuation', () => cdp.evaluate(shell, `[...${root}.querySelectorAll('.final-response')].some(node=>node.textContent.includes('Remember the blue sweater → Add green trousers'))`));
    await screenshot('07-continued-copy');
    await cdp.evaluate(shell, `hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t=>t.url==='hydra-whiteboard://${original.id}').id)`);
    await until('original restored', () => cdp.evaluate(shell, `${element('.final-response')}?.textContent.includes('Remember the blue sweater')`));
    assert.equal(await cdp.evaluate(shell, `${element('.transcript')}.textContent.includes('Add green trousers')`), false);
  });
} catch (error) {
  await screenshot('failure').catch(()=>{}); throw error;
} finally {
  await stop(); browserLog.end(); events.end(); console.log('Artifacts:', artifacts);
}
