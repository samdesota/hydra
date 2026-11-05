// Opt-in integration check: uses existing Claude authentication and live Haiku.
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
const artifacts = await mkdtemp(path.join(logRoot, 'spelling-live-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
let child, exited, cdp, shell;
let launches = 0;
const results = [];
async function start() {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    // Imported content and programmatic selection lack Chromium's spelling user-gesture signal.
    // This testing flag enables the real spellchecker; it does not fabricate markers.
    '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl,UnrestrictSpellingAndGrammarForTesting',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--restore-last-session',
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1440,950', ...(launches++ === 0 ? ['about:blank'] : [])], {stdio: ['ignore', 'pipe', 'pipe']});
  let launchError;
  child.on('error', error => {launchError = error;});
  exited = new Promise(resolve => child.once('close', resolve));
  child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
  const active = await until('debugging port', async () => {if (launchError) throw launchError; if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Browser exited: ${child.exitCode ?? child.signalCode}`); return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 90000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('Hydra shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type !== 'tab' && target.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await cdp.send('Emulation.setFocusEmulationEnabled', {enabled: true}, shell);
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
const root = "document.querySelector('webui-browser-app').shadowRoot";
try {
  await start();
  await cdp.evaluate(shell, `(async () => {
    const id = await hydra.whiteboards.importBoard({version:1,id:crypto.randomUUID(),title:'Live spelling check',assets:[],cards:[{id:crypto.randomUUID(),kind:'markdown',x:70,y:60,width:650,height:320,content:'# Volunteer in the park\\n\\nI could **volenteer** at Prospect Park, or volenteer elsewhere.'}]});
    await hydra.workspaces.createTab('hydra-whiteboard://' + id);
  })()`);
  await until('card', () => cdp.evaluate(shell, `!!${root}.querySelector('.ProseMirror strong')`));
  await cdp.evaluate(shell, `(() => {
    window.spellingRequests = [];
    const original = chrome.send;
    chrome.send = function(name, args) {
      if (name === 'hydraAgentRequest') {
        try {const request = JSON.parse(args[1]); if (request.path === '/spelling') window.spellingRequests.push(request);} catch {}
      }
      return original.apply(this, arguments);
    };
  })()`);
  await check('native markers gate requests: correct words make zero model calls', async () => {
    assert.equal(await cdp.evaluate(shell, "typeof document.hydraHasSpellingMarker"), 'function', 'requires rebuilt native bridge');
    await cdp.evaluate(shell, `${root}.querySelector('.ProseMirror').blur()`);
    const typo = await cdp.evaluate(shell, `(() => {const r=${root}.querySelector('.ProseMirror strong').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...typo},shell);
    await cdp.evaluate(shell, `(() => {const range=document.createRange();range.selectNodeContents(${root}.querySelector('.ProseMirror strong'));const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);})()`);
    await cdp.send('Input.insertText', {text:'volenteer'}, shell);
    await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39},shell);
    await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39},shell);
    await until('native misspelling marker', () => cdp.evaluate(shell, `(() => {
      const range = document.createRange(); range.selectNodeContents(${root}.querySelector('.ProseMirror strong'));
      return document.hydraHasSpellingMarker(range);
    })()`));
    const p = await cdp.evaluate(shell, `(() => {
      const range = document.createRange(), text = ${root}.querySelector('.ProseMirror p').firstChild;
      range.setStart(text, 2); range.setEnd(text, 7);
      if (document.hydraHasSpellingMarker(range)) throw new Error('Correct word unexpectedly marked');
      const r=range.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'right',clickCount:1,...p},shell);
    await until('ordinary menu', () => cdp.evaluate(shell, `!!${root}.querySelector('[aria-label="Card options"]:popover-open')`));
    assert.equal(await cdp.evaluate(shell, 'window.spellingRequests.length'), 0);
    assert.equal(await cdp.evaluate(shell, `${root}.querySelector('[aria-label="Card options"]').textContent.includes('Checking spelling')`), false);
    const {data}=await cdp.send('Page.captureScreenshot',{format:'png'},shell);
    const file=path.join(artifacts,'correct-word.png');await writeFile(file,Buffer.from(data,'base64'));console.log(file);
    await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},shell);
    await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},shell);
  });
  await check('live Haiku suggestion through the native worker applies and persists', async () => {
    const p = await cdp.evaluate(shell, `(() => {const r=${root}.querySelector('.ProseMirror strong').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    for (const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'right',clickCount:1,...p},shell);
    await until('live suggestion', async () => {
      const state = await cdp.evaluate(shell, `(() => {const menu=${root}.querySelector('[aria-label="Card options"]'); return menu?.textContent || '';})()`);
      if (/unavailable|expired|timed out/i.test(state)) throw new Error(state);
      return state.includes('Spelling suggestions') && state.includes('volunteer');
    }, 20000);
    assert.equal(await cdp.evaluate(shell, 'window.spellingRequests.length'), 1);
    for (const name of ['suggestion','applied']) {
      if (name === 'applied') {
        await cdp.evaluate(shell, `[...${root}.querySelectorAll('[role=menuitem]')].find(node=>node.textContent === 'volunteer').click()`);
        await until('saved correction', () => cdp.evaluate(shell, `hydra.whiteboards.snapshot()[0].cards[0].content.includes('**volunteer**')`));
        assert.equal(await cdp.evaluate(shell, `${root}.querySelector('.ProseMirror p').textContent`), 'I could volunteer at Prospect Park, or volenteer elsewhere.');
      }
      const {data}=await cdp.send('Page.captureScreenshot',{format:'png'},shell);
      const file=path.join(artifacts, name+'.png');await writeFile(file,Buffer.from(data,'base64'));console.log(file);
    }
  });
} finally {
  if (cdp && shell) {try {const {data}=await cdp.send('Page.captureScreenshot',{format:'png'},shell);await writeFile(path.join(artifacts,'final-state.png'),Buffer.from(data,'base64'));} catch {}}
  await stop();browserLog.end();events.end();console.log('Artifacts:',artifacts);
}
