// Real native textarea markers and composers; model/session transport is mocked.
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
const artifacts = await mkdtemp(path.join(logRoot, 'spelling-composer-'));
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
async function capture(name) {
  const {data}=await cdp.send('Page.captureScreenshot',{format:'png'},shell);
  const file=path.join(artifacts,name+'.png');await writeFile(file,Buffer.from(data,'base64'));console.log(file);
}
async function mouse(point,button='left') {
  for(const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button,clickCount:1,...point},shell);
}
try {
  await start();
  await cdp.evaluate(shell, `(() => {
    window.spellingRequests=0;window.agentSends=0;window.composerMode='first';
    const original=chrome.send;
    chrome.send=function(name,args) {
      if(name!=='hydraAgentRequest') return original.apply(this,arguments);
      const request=JSON.parse(args[1]);let result,error;
      if(request.path==='/providers') result=[{id:'anthropic',name:'Claude',models:[{id:'haiku',name:'Haiku'}]}];
      else if(request.path==='/sessions') {if(request.body)window.agentSends++;result=[];}
      else if(request.path.includes('/events')) result=[];
      else if(request.path.startsWith('/sessions/')) {
        if(request.body)window.agentSends++;
        if(window.composerMode==='first') error='Session not found.';
        else result={session:{id:request.path.split('/')[2],title:'Spelling composer test',provider:'anthropic',model:'haiku',folders:[],cursor:0,activeTurn:''},turns:[]};
      } else if(request.path==='/spelling') {window.spellingRequests++;result={id:'test'};}
      else if(request.path.startsWith('/spelling/')) result={status:'done',corrections:['volunteer','volunteers','volunteered']};
      else return original.apply(this,arguments);
      setTimeout(()=>window.cr.webUIResponse(args[0],true,JSON.stringify(error?{error}:{result})),request.path.startsWith('/spelling/')?300:0);
    };
  })()`);
  for(const mode of ['first','followup']) {
    await check(mode+' composer uses native markers, replaces precisely and supports undo',async()=>{
      await cdp.evaluate(shell, `window.composerMode=${JSON.stringify(mode)};hydra.workspaces.createTab('hydra-agent://'+crypto.randomUUID())`);
      const label=mode==='first'?'First prompt':'Message agent';
      const selector=`textarea[aria-label="${label}"]`;
      await until('composer',()=>cdp.evaluate(shell,`!!${root}.querySelector(${JSON.stringify(selector)})`));
      const point=await cdp.evaluate(shell,`(() => {const t=${root}.querySelector(${JSON.stringify(selector)}),r=t.getBoundingClientRect();return {x:r.x+30,y:r.y+25};})()`);
      await mouse(point);
      const original='I could volenteer at the park.';
      await cdp.send('Input.insertText',{text:original},shell);
      const typo=await until('native textarea marker',()=>cdp.evaluate(shell,`(() => {
        const t=${root}.querySelector(${JSON.stringify(selector)}),r=t.getBoundingClientRect();
        for(let y=r.y+8;y<r.bottom;y+=5)for(let x=r.x+4;x<r.right;x+=4){const offsets=document.hydraTextAreaSpellingAtPoint(t,x,y);if(offsets.length)return {x,y,offsets};}
      })()`));
      assert.deepEqual(typo.offsets,[8,17]);
      const count=await cdp.evaluate(shell,'window.spellingRequests');
      await mouse({x:typo.x,y:typo.y},'right');
      await until('suggestions',()=>cdp.evaluate(shell,`${root}.querySelector('[aria-label="Text options"]')?.textContent.includes('volunteer')`));
      assert.equal(await cdp.evaluate(shell,'window.spellingRequests'),count+1);
      assert.equal(await cdp.evaluate(shell,`${root}.querySelector('[aria-label="Text options"]').textContent.includes('Select all')`),true);
      await capture(mode+'-suggestions');
      await cdp.evaluate(shell,`[...${root}.querySelectorAll('[aria-label="Text options"] [role=menuitem]')].find(n=>n.textContent==='volunteer').click()`);
      assert.equal(await cdp.evaluate(shell,`${root}.querySelector(${JSON.stringify(selector)}).value`),'I could volunteer at the park.');
      assert.equal(await cdp.evaluate(shell,'window.agentSends'),0);
      await capture(mode+'-applied');
      for(const type of ['keyDown','keyUp'])await cdp.send('Input.dispatchKeyEvent',{type,key:'z',code:'KeyZ',modifiers:4,windowsVirtualKeyCode:90,...(type==='keyDown'?{commands:['undo']}:{})},shell);
      await until('undo replacement',()=>cdp.evaluate(shell,`${root}.querySelector(${JSON.stringify(selector)}).value===${JSON.stringify(original)}`));
      await cdp.evaluate(shell,`(() => {const t=${root}.querySelector(${JSON.stringify(selector)}),r=t.getBoundingClientRect();window.correctWordOffsets=document.hydraTextAreaSpellingAtPoint(t,r.x+20,r.y+20);})()`);
      assert.deepEqual(await cdp.evaluate(shell,'window.correctWordOffsets'),[]);
      await until('marker restored',()=>cdp.evaluate(shell,`document.hydraTextAreaSpellingAtPoint(${root}.querySelector(${JSON.stringify(selector)}),${typo.x},${typo.y}).length===2`));
      await mouse({x:typo.x,y:typo.y},'right');
      await until('menu reopened',()=>cdp.evaluate(shell,`!!${root}.querySelector('[aria-label="Text options"]')`));
      await cdp.evaluate(shell,`[...${root}.querySelectorAll('[aria-label="Text options"] [role=menuitem]')].find(n=>n.textContent==='Select all').click()`);
      assert.deepEqual(await cdp.evaluate(shell,`(() => {const t=${root}.querySelector(${JSON.stringify(selector)});return [t.selectionStart,t.selectionEnd];})()`),[0,original.length]);
      await mouse({x:typo.x,y:typo.y},'right');
      await until('stale suggestion',()=>cdp.evaluate(shell,`${root}.querySelector('[aria-label="Text options"]')?.textContent.includes('volunteer')`));
      await cdp.evaluate(shell,`(() => {const t=${root}.querySelector(${JSON.stringify(selector)});t.value='New draft';t.dispatchEvent(new Event('input',{bubbles:true,composed:true}));})()`);
      await cdp.evaluate(shell,`[...${root}.querySelectorAll('[aria-label="Text options"] [role=menuitem]')].find(n=>n.textContent==='volunteer').click()`);
      assert.equal(await cdp.evaluate(shell,`${root}.querySelector(${JSON.stringify(selector)}).value`),'New draft');
      assert.equal(await cdp.evaluate(shell,'window.agentSends'),0);
    });
  }
} finally {if(cdp&&shell){try{await capture('final-state');}catch{}}await stop();browserLog.end();events.end();console.log('Artifacts:',artifacts);}
