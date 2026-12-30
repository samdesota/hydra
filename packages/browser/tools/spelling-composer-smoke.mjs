// Real native textarea markers and composers; model/session transport is mocked.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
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
  child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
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
// Ordinary web documents: HTML, a subframe, and XML (created without V8's context snapshot).
const site = createServer((request, response) => {
  const xml = request.url === '/page.xml';
  response.setHeader('Content-Type', xml ? 'application/xml' : 'text/html');
  response.end(xml ? '<page/>' : request.url === '/page' ? '<!doctype html><title>Page</title><iframe src="/frame"></iframe>' : '<!doctype html><title>Frame</title>');
});
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${site.address().port}`;
async function openPage(url) {
  await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(url)})`);
  const target = await until(url, async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === url));
  const page = await cdp.attach(target.targetId);
  await until(url + ' loaded', () => cdp.evaluate(page, `location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`));
  return page;
}
// Methods visible on a window's document or its prototype.
const exposed = (page, win = 'window') => cdp.evaluate(page, `['hydraHasSpellingMarker', 'hydraTextAreaSpellingAtPoint']
  .filter(name => name in ${win}.document || name in ${win}.Document.prototype)`);
try {
  await start();
  await check('spelling methods exist only on Hydra pages', async () => {
    const both = ['hydraHasSpellingMarker', 'hydraTextAreaSpellingAtPoint'];
    assert.deepEqual(await exposed(shell), both, 'shell');
    assert.deepEqual(await exposed(await openPage('chrome://hydra-agent/' + crypto.randomUUID())), both, 'agent page');
    const page = await openPage(origin + '/page');
    assert.deepEqual(await exposed(page), [], 'web page');
    assert.equal(await cdp.evaluate(page, "frames[0].location.pathname"), '/frame');
    assert.deepEqual(await exposed(page, 'frames[0]'), [], 'web subframe');
    assert.deepEqual(await exposed(await openPage(origin + '/page.xml')), [], 'XML document');
  });
  // Conversations are native pages (chrome://hydra-agent); mock their worker
  // transport before the page's own scripts run.
  const mock = mode => `(() => {
    window.spellingRequests=0;window.agentSends=0;window.composerMode=${JSON.stringify(mode)};
    // WebUI bindings may add chrome.send after this script starts.
    const install=()=>{
    if(!window.chrome?.send) {setTimeout(install,0);return;}
    const original=chrome.send;
    window.mockInstalled=true;
    chrome.send=function(name,args) {
      if(name!=='hydraAgentRequest') return original.apply(this,arguments);
      const request=JSON.parse(args[1]);let result,error;
      if(request.path==='/providers') result={providers:[{id:'anthropic',name:'Claude',models:[{id:'haiku',name:'Haiku'}]}],checking:false};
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
    };
    install();
  })()`;
  for(const mode of ['first','followup']) {
    await check(mode+' composer uses native markers, replaces precisely and supports undo',async()=>{
      const url='chrome://hydra-agent/'+crypto.randomUUID();
      await cdp.evaluate(shell, `hydra.workspaces.createTab(${JSON.stringify(url)})`);
      const target=await until('conversation page',async()=>(await cdp.send('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&t.url===url));
      const page=await cdp.attach(target.targetId);
      await cdp.send('Page.enable',{},page);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:mock(mode)},page);
      await cdp.send('Page.reload',{},page);
      await cdp.send('Emulation.setFocusEmulationEnabled',{enabled:true},page);
      const inPage=code=>cdp.evaluate(page,code);
      const pageMouse=async(point,button='left')=>{for(const type of ['mouseMoved','mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button,clickCount:1,...point},page);};
      const label=mode==='first'?'First prompt':'Message agent';
      const selector=`textarea[aria-label="${label}"]`;
      const field=`document.querySelector(${JSON.stringify(selector)})`;
      await until('composer',()=>inPage(`window.composerMode===${JSON.stringify(mode)} && window.mockInstalled && !!${field}`));
      const point=await inPage(`(() => {const r=${field}.getBoundingClientRect();return {x:r.x+30,y:r.y+25};})()`);
      await pageMouse(point);
      const original='I could volenteer at the park.';
      await cdp.send('Input.insertText',{text:original},page);
      const typo=await until('native textarea marker',()=>inPage(`(() => {
        const t=${field},r=t.getBoundingClientRect();
        // Aim at the middle of the word: input coordinates are whole pixels.
        for(let y=Math.round(r.y)+8;y<r.bottom;y+=5)for(let x=Math.round(r.x)+4;x<r.right;x+=4){const offsets=document.hydraTextAreaSpellingAtPoint(t,x,y);if(offsets.length){let end=x;while(document.hydraTextAreaSpellingAtPoint(t,end+2,y).length)end+=2;return {x:Math.round((x+end)/2),y,offsets};}}
      })()`));
      assert.deepEqual(typo.offsets,[8,17]);
      const count=await inPage('window.spellingRequests');
      await pageMouse({x:typo.x,y:typo.y},'right');
      await until('suggestions',()=>inPage(`document.querySelector('[aria-label="Text options"]')?.textContent.includes('volunteer')`));
      assert.equal(await inPage('window.spellingRequests'),count+1);
      assert.equal(await inPage(`document.querySelector('[aria-label="Text options"]').textContent.includes('Select all')`),true);
      await capture(mode+'-suggestions');
      await inPage(`[...document.querySelectorAll('[aria-label="Text options"] [role=menuitem]')].find(n=>n.textContent==='volunteer').click()`);
      assert.equal(await inPage(`${field}.value`),'I could volunteer at the park.');
      assert.equal(await inPage('window.agentSends'),0);
      await capture(mode+'-applied');
      for(const type of ['keyDown','keyUp'])await cdp.send('Input.dispatchKeyEvent',{type,key:'z',code:'KeyZ',modifiers:4,windowsVirtualKeyCode:90,...(type==='keyDown'?{commands:['undo']}:{})},page);
      await until('undo replacement',()=>inPage(`${field}.value===${JSON.stringify(original)}`));
      await inPage(`(() => {const t=${field},r=t.getBoundingClientRect();window.correctWordOffsets=document.hydraTextAreaSpellingAtPoint(t,r.x+20,r.y+20);})()`);
      assert.deepEqual(await inPage('window.correctWordOffsets'),[]);
      await until('marker restored',()=>inPage(`document.hydraTextAreaSpellingAtPoint(${field},${typo.x},${typo.y}).length===2`));
      await pageMouse({x:typo.x,y:typo.y},'right');
      await until('menu reopened',()=>inPage(`!!document.querySelector('[aria-label="Text options"]')`));
      await inPage(`[...document.querySelectorAll('[aria-label="Text options"] [role=menuitem]')].find(n=>n.textContent==='Select all').click()`);
      assert.deepEqual(await inPage(`[${field}.selectionStart,${field}.selectionEnd]`),[0,original.length]);
      await pageMouse({x:typo.x,y:typo.y},'right');
      await until('stale suggestion',()=>inPage(`document.querySelector('[aria-label="Text options"]')?.textContent.includes('volunteer')`));
      await inPage(`(() => {const t=${field};t.value='New draft';t.dispatchEvent(new Event('input',{bubbles:true,composed:true}));})()`);
      await inPage(`[...document.querySelectorAll('[aria-label="Text options"] [role=menuitem]')].find(n=>n.textContent==='volunteer').click()`);
      assert.equal(await inPage(`${field}.value`),'New draft');
      assert.equal(await inPage('window.agentSends'),0);
    });
  }
} finally {if(cdp&&shell){try{await capture('final-state');}catch{}}await stop();site.closeAllConnections();site.close();browserLog.end();events.end();console.log('Artifacts:',artifacts);}
