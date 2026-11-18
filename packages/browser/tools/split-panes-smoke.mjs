import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, chmod} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/split-panes-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}
if (process.argv.includes('app-server')) {
  const {createInterface} = await import('node:readline');
  for await (const line of createInterface({input:process.stdin})) {
    const request=JSON.parse(line); if (!request.id) continue;
    let result=request.method==='account/read' ? {account:{type:'chatgpt'}} : request.method==='model/list' ? {data:[{model:'fixture',displayName:'Test model',isDefault:true},{model:'fixture-alt',displayName:'Alternate test model'}],nextCursor:null} : {};
    if (request.method.startsWith('thread/')) result={thread:{id:'fixture-thread'}};
    if (request.method==='turn/start') result={turn:{id:'fixture-turn'}};
    process.stdout.write(JSON.stringify({id:request.id,result})+'\\n');
    if (request.method==='turn/start') {
      process.stdout.write(JSON.stringify({method:'item/completed',params:{threadId:'fixture-thread',turnId:'fixture-turn',item:{id:'answer',type:'agentMessage',text:'Local fixture complete.'}}})+'\\n');
      process.stdout.write(JSON.stringify({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:'fixture-turn',status:'completed'}}})+'\\n');
    }
  }
} else {
  for await (const chunk of process.stdin) {}
  for (const event of [{type:'thread.started',thread_id:'fixture-thread'},{type:'item.completed',item:{id:'answer',type:'agent_message',text:'Local fixture complete.'}},{type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}]) process.stdout.write(JSON.stringify(event)+'\\n');
}
`);
await chmod(executable, 0o755);
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const fixtureServer = createServer((request, response) => {
  if (request.url === '/favicon.svg') {
    response.writeHead(200, {'Content-Type': 'image/svg+xml'});
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="7" fill="#55a5e8"/><path d="M9 8h9a6 6 0 0 1 0 12h-5v5H9zm4 4v4h5a2 2 0 0 0 0-4z" fill="white"/></svg>');
  } else {
    response.writeHead(200, {'Content-Type': 'text/html'});
    response.end(`<!doctype html><title>${request.url === '/reference' ? 'Reference' : request.url === '/details' ? 'Details and supporting research notes' : 'Research notes'}</title><style>body{margin:36px;background:#14202b;color:#dce6ee;font:16px system-ui}h1{font-size:28px;font-weight:500}p{color:#9db0c0}a{color:#86c5ff}input{display:block;margin:24px 0;padding:10px;max-width:80%}</style><h1>${request.url === '/reference' ? 'Reference' : request.url === '/details' ? 'Details' : 'Research notes'}</h1><p>Compare your notes side by side.</p><input placeholder="Type a note"><a href="/opened" target="_blank">Open supporting material</a>`);
  }
});
await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
const fixtureUrl = `http://127.0.0.1:${fixtureServer.address().port}/`;
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1200,850', 'about:blank'], {env: {...process.env, HYDRA_CODEX_BIN: executable}, stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log); child.stderr.pipe(log);
let launchError; child.on('error', error => {launchError = error;});
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, shell;
const root = "document.querySelector('webui-browser-app').shadowRoot";
const popup = `${root}.querySelector('.new-tab-popup')`;
const input = `${popup}.querySelector('textarea')`;
const evaluate = code => cdp.evaluate(shell, code);
async function click(expression) {
  const point = await evaluate(`(() => {const r = (${expression}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...point}, shell);
  if (await evaluate(`(${expression}).matches('.subtab-split,.subtab-close')`)) await until('hover controls visible',()=>evaluate(`getComputedStyle((${expression}).closest('.subtab-split-overlay') || (${expression})).opacity==='1'`));
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'left', clickCount:1,...point}, shell);
}
async function key(key, code = key, extra = {}) {
  await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key,code,windowsVirtualKeyCode: key === 'Escape' ? 27 : key === 'Enter' ? 13 : 0,...extra}, shell);
  await cdp.send('Input.dispatchKeyEvent', {type:'keyUp',key,code,windowsVirtualKeyCode: key === 'Escape' ? 27 : key === 'Enter' ? 13 : 0,...extra}, shell);
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format:'png'}, shell);
  await writeFile(path.join(artifacts, `${name}.png`), Buffer.from(data, 'base64'));
}
try {
  const portFile = await until('debugging port', () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = portFile.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true'"));
  await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]}, shell);
  const parent = await evaluate(`hydra.workspaces.createTab(${JSON.stringify(fixtureUrl)}, 'Research notes')`);
  const reference = await evaluate(`hydra.workspaces.createTab(${JSON.stringify(fixtureUrl+'reference')}, 'Reference', ${JSON.stringify(parent.id)})`);
  const details = await evaluate(`hydra.workspaces.createTab(${JSON.stringify(fixtureUrl+'details')}, 'Details', ${JSON.stringify(parent.id)})`);
  await until('native pages loaded',()=>evaluate(`hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(details.id)})?.url===${JSON.stringify(fixtureUrl+'details')}`));
  const tab = id => `${root}.querySelector('[data-subtab-id="${id}"]')`;
  const bars = `${root}.querySelectorAll('.subtab-bar')`;
  await until('three stack tabs', () => evaluate(`${root}.querySelectorAll('[data-subtab-id]').length===3`));
  await click(`${tab(details.id)}.querySelector('[role="tab"]')`);
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:100,y:400},shell);
  await until('mouse selection releases tab focus',()=>evaluate(`!${tab(details.id)}.matches(':focus-within') && getComputedStyle(${tab(details.id)}.querySelector('.subtab-close')).opacity==='0' && getComputedStyle(${tab(details.id)}.querySelector('.subtab-split-overlay')).opacity==='0'`));
  await screenshot('mouse-selected-tab');
  await evaluate(`${tab(details.id)}.querySelector('[role="tab"]').focus()`);
  await key('Enter','Enter',{text:'\r'});
  await until('keyboard selection retains tab focus',()=>evaluate(`${root}.activeElement===${tab(details.id)}.querySelector('[role="tab"]') && getComputedStyle(${tab(details.id)}.querySelector('.subtab-split-overlay')).opacity==='1'`));
  await screenshot('keyboard-focused-tab');
  await evaluate(`${tab(details.id)}.querySelector('[role="tab"]').blur()`);
  const tabWidth=await evaluate(`${tab(details.id)}.getBoundingClientRect().width`);
  const hover=await evaluate(`(() => {const b=${tab(details.id)}.getBoundingClientRect();return {x:b.left+30,y:b.top+b.height/2}})()`);
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...hover},shell);
  assert.equal(await evaluate(`getComputedStyle(${tab(details.id)}.querySelector('.subtab-split-overlay')).opacity`),'0','quick hover does not reveal split controls');
  assert.equal(await evaluate(`getComputedStyle(${tab(details.id)}.querySelector('.subtab-close')).opacity`),'0','quick hover does not reveal close');
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:100,y:400},shell);
  await evaluate(`new Promise(resolve=>setTimeout(resolve,220))`);
  assert.equal(await evaluate(`${tab(details.id)}.classList.contains('actions-hover')`),false,'leaving cancels pending hover');
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...hover},shell);
  await until('hover intent reveals both controls',()=>evaluate(`getComputedStyle(${tab(details.id)}.querySelector('.subtab-split-overlay')).opacity==='1' && getComputedStyle(${tab(details.id)}.querySelector('.subtab-close')).opacity==='1'`));
  await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  assert.equal(await evaluate(`${tab(details.id)}.getBoundingClientRect().width`),tabWidth,'hover does not resize the tab');
  assert.equal(await evaluate(`getComputedStyle(${tab(details.id)}.querySelector('.subtab-split-overlay')).position`),'absolute','split controls do not reserve tab width');
  assert.ok(await evaluate(`(() => {const t=${tab(details.id)},a=t.querySelector('.subtab-title').getBoundingClientRect(),b=t.querySelector('.subtab-split-overlay').getBoundingClientRect();return a.right>b.left})()`),'split controls overlay the title');
  assert.ok(await evaluate(`(() => {const t=${tab(details.id)};return t.querySelector('.subtab-split-caret').getBoundingClientRect().right<=t.querySelector('.subtab-split:not(.subtab-split-caret)').getBoundingClientRect().left})()`),'caret sits left of the split button');
  await screenshot('split-hover-overlay');
  await click(`${tab(details.id)}.querySelector('.subtab-split-caret')`);
  await until('split options visible',()=>evaluate(`!!${root}.querySelector('.split-tab-menu:popover-open')`));
  await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  await screenshot('split-options');
  await key('ArrowDown');
  assert.equal(await evaluate(`${root}.activeElement?.textContent`), 'Split right');
  await key('Enter', 'Enter', {text:'\r'});
  await until('split right',()=>evaluate(`${bars}.length===2`));
  assert.deepEqual(await evaluate(`Array.from(${bars}, bar=>Array.from(bar.querySelectorAll('[data-subtab-id]'),t=>t.dataset.subtabId))`), [[parent.id,reference.id],[details.id]]);
  await screenshot('split-right');
  await evaluate(`hydra.workspaces.moveItems({kind:'pane',ids:[${JSON.stringify(details.id)}],parentId:${JSON.stringify(parent.id)},pane:0,beforeId:null})`);
  await until('stack reunited',()=>evaluate(`${bars}.length===1`));
  await click(`${tab(parent.id)}.querySelector('.subtab-split:not(.subtab-split-caret)')`);
  await until('two panes', () => evaluate(`${bars}.length===2 && hydra.layout.state().panes.filter(Boolean).length===2`));
  assert.deepEqual(await evaluate(`Array.from(${bars}, bar=>Array.from(bar.querySelectorAll('[data-subtab-id]'),t=>t.dataset.subtabId))`), [[parent.id],[reference.id,details.id]]);
  for (const [pane, selected] of [[1,details.id],[0,parent.id]]) {
    const point=await evaluate(`(() => {const list=${root}.querySelector('.subtab-bar[data-pane-id="${pane}"] .subtab-list'),b=list.getBoundingClientRect(),last=list.lastElementChild.getBoundingClientRect();if(last.right>=b.right-8)throw new Error('No empty tab space');return {x:b.right-8,y:b.top+b.height/2}})()`);
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point},shell);
    for(const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...point},shell);
    await until('empty tab area focuses pane',()=>evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(selected)} && ${root}.querySelector('.subtab-bar[data-pane-id="${pane}"]').classList.contains('pane-focused')`));
  }
  await screenshot('empty-tab-area-focus');
  // Exercise input through the shell's composited native surfaces in both panes.
  async function pageClick(savedId, selector, text) {
    const native = await evaluate(`hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(savedId)})`);
    const target = await until('page target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&t.url===native.url));
    const session = await cdp.attach(target.targetId);
    await until('surface viewport resized', async()=>Math.abs(await cdp.evaluate(session,'innerWidth') - await evaluate(`hydra.tabs.surface(${JSON.stringify(native.nativeId)}).clientWidth`)) < 2);
    await cdp.evaluate(session,'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const point = await cdp.evaluate(session, `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    const bounds = await evaluate(`(()=>{const r=hydra.tabs.surface(${JSON.stringify(native.nativeId)}).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width};})()`);
    assert.ok(bounds.width < 800 && bounds.width > 200);
    for(const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,x:bounds.x+point.x,y:bounds.y+point.y},shell);
    if(text) {await until('input focused',()=>cdp.evaluate(session,`document.activeElement===document.querySelector('input')`)); await cdp.send('Input.insertText',{text},shell); await until('pane input',()=>cdp.evaluate(session,`document.querySelector('input').value===${JSON.stringify(text)}`));}
  }
  await pageClick(parent.id,'input','Left pane');
  await pageClick(details.id,'input','Right pane');
  await screenshot('two-web-panes');
  // Drag the divider over the live web surfaces; pages and their bars move together and stay adjacent.
  const geometry = () => evaluate(`(() => {
    const surface = id => hydra.tabs.surface(hydra.workspaces.state().native.find(t=>t.id===id).nativeId).getBoundingClientRect();
    const columns = Array.from(${root}.querySelectorAll('.pane-bar-column'), c => c.getBoundingClientRect());
    const left = surface(${JSON.stringify(parent.id)}), right = surface(${JSON.stringify(details.id)});
    const divider = ${root}.querySelector('.pane-resizer').getBoundingClientRect();
    return {leftWidth:left.width, rightWidth:right.width, gap:right.left-left.right, rightLeft:right.left,
      barSplit:columns[1].left, divider:divider.left+divider.width/2, cursor:getComputedStyle(${root}.querySelector('.pane-resizer')).cursor};
  })()`);
  const initial = await geometry();
  assert.equal(initial.cursor, 'col-resize');
  assert.ok(Math.abs(initial.divider - initial.rightLeft) <= 1, 'divider sits on the pane boundary');
  assert.ok(Math.abs(initial.leftWidth - initial.rightWidth) <= 1, 'panes start with equal widths');
  async function dragDivider(dx, escape=false) {
    const start = await evaluate(`(() => {const r=${root}.querySelector('.pane-resizer').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height*0.6};})()`);
    assert.equal(await evaluate(`${root}.elementFromPoint(${start.x},${start.y})?.classList.contains('pane-resizer')`), true, 'divider receives pointer input over web pages');
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...start},shell);
    await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...start},shell);
    for (let i=1;i<=5;i++) await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:start.x+dx*i/5,y:start.y},shell);
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const during = await geometry();
    if (escape) await key('Escape');
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:start.x+dx,y:start.y},shell);
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    return during;
  }
  const during = await dragDivider(-180);
  assert.ok(Math.abs(during.leftWidth - (initial.leftWidth - 180)) <= 2, `left pane follows pointer (${during.leftWidth})`);
  assert.ok(Math.abs(during.rightWidth - (initial.rightWidth + 180)) <= 2, `right pane grows (${during.rightWidth})`);
  const resized = await geometry();
  assert.deepEqual(resized, during, 'release keeps the new widths');
  assert.ok(Math.abs(resized.gap) <= 1, 'panes stay side by side');
  assert.ok(Math.abs(resized.barSplit - resized.rightLeft) <= 1, 'pane bars follow the divider');
  assert.ok(Math.abs(resized.divider - resized.rightLeft) <= 1, 'divider follows the boundary');
  assert.equal(await evaluate(`!!${root}.querySelector('.pane-resize-shield:popover-open')`), false);
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:100,y:400},shell);
  assert.equal(await evaluate(`${root}.querySelector('.pane-resizer').matches(':focus')`), false, 'a mouse drag leaves the divider unfocused');
  await until('divider highlight clears after release', async () => await evaluate(`getComputedStyle(${root}.querySelector('.pane-resizer'),'::after').backgroundColor`) === 'rgba(0, 0, 0, 0)' || undefined, 3000);
  await screenshot('resized-panes');
  const limited = await dragDivider(-2000);
  assert.ok(limited.leftWidth >= 239, `left pane keeps a minimum width (${limited.leftWidth})`);
  await dragDivider(400, true);
  assert.deepEqual(await geometry(), limited, 'Escape restores the widths from before the drag');
  await evaluate(`${root}.querySelector('.pane-resizer').focus()`);
  await key('ArrowRight');
  await until('keyboard resize', async () => (await geometry()).leftWidth > limited.leftWidth + 15);
  await dragDivider(resized.divider - (await geometry()).divider);
  await screenshot('resized-panes-restored');
  for (const pane of [0, 1]) {
    await click(`${root}.querySelector('.subtab-bar[data-pane-id="${pane}"] [aria-label="New subtab"]')`);
    await until('plus launcher focused',()=>evaluate(`${popup}?.open && ${root}.activeElement === ${input}`));
    await click(input);
    const url=fixtureUrl+'plus-'+pane;
    await cdp.send('Input.insertText',{text:url},shell);
    await until('plus URL entered',()=>evaluate(`${input}.value===${JSON.stringify(url)}`));
    await until('plus search settled',()=>evaluate(`!${popup}.querySelector('.launcher-footer').textContent.includes('Searching')`));
    await key('Enter');
    const created=await until('plus creates in clicked pane',()=>evaluate(`hydra.database.snapshot().tabs.find(t=>t.url===${JSON.stringify(url)}&&t.pane===${pane})`));
    assert.equal(created.parentTabId,parent.id);
    await screenshot('plus-in-pane-'+pane);
    await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(created.id)})`);
  }
  await pageClick(parent.id,'a');
  const opened = await until('target blank opens right',()=>evaluate(`hydra.database.snapshot().tabs.find(t=>t.url===${JSON.stringify(fixtureUrl+'opened')}&&t.parentTabId===${JSON.stringify(parent.id)}&&t.pane===1)`));
  assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(parent.id)}).pane`),0);
  await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(parent.id)})`);
  await cdp.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'t',code:'KeyT',windowsVirtualKeyCode:84,nativeVirtualKeyCode:17,modifiers:5},shell);
  await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'t',code:'KeyT',windowsVirtualKeyCode:84,nativeVirtualKeyCode:17,modifiers:5},shell);
  await until('subtab launcher focused',()=>evaluate(`${popup}?.open && ${root}.activeElement === ${input}`));
  await click(input);
  await cdp.send('Input.insertText',{text:fixtureUrl+'shortcut'},shell);
  await until('launcher URL entered',()=>evaluate(`${input}.value===${JSON.stringify(fixtureUrl+'shortcut')}`));
  await until('launcher search settled',()=>evaluate(`!${popup}.querySelector('.launcher-footer').textContent.includes('Searching')`));
  await key('Enter');
  const shortcut = await until('shortcut opens right',()=>evaluate(`hydra.database.snapshot().tabs.find(t=>t.url===${JSON.stringify(fixtureUrl+'shortcut')}&&t.pane===1)`));
  await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(shortcut.id)})`);
  const rightmost = await evaluate(`hydra.workspaces.createTab(${JSON.stringify(fixtureUrl+'rightmost')},'Rightmost',${JSON.stringify(shortcut.id)})`);
  assert.equal(rightmost.pane,1);
  // Real pointer drag, with the insertion preview captured before committing.
  async function dragTab(id, pane, beforeId, cancel=false, capture=false) {
    await evaluate(`${tab(id)}.scrollIntoView({block:'nearest',inline:'nearest'})`);
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const from=await evaluate(`(()=>{const r=(${tab(id)}).getBoundingClientRect();return {x:r.x+35,y:r.y+r.height/2};})()`);
    const to=await evaluate(`(()=>{const r=(${beforeId ? tab(beforeId) : `${bars}[${pane}]`}).getBoundingClientRect();return {x:${beforeId ? 'r.x+4' : 'r.right-12'},y:r.y+r.height/2};})()`);
    await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...from},shell);
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:from.x-8,y:from.y},shell);
    await until('drag lifted',()=>evaluate(`!!${root}.querySelector('.item-drag-layer')`));
    for(let i=1;i<=6;i++) await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:from.x+(to.x-from.x)*i/6,y:from.y+(to.y-from.y)*i/6},shell);
    if(capture) await screenshot('drag-between-panes');
    if(cancel) await key('Escape');
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...to},shell);
    await until('drag ends',()=>evaluate(`!${root}.querySelector('.item-drag-layer')`));
  }
  await until('last page loaded',()=>evaluate(`hydra.workspaces.state().native.find(t=>t.id===${JSON.stringify(rightmost.id)})?.url===${JSON.stringify(fixtureUrl+'rightmost')}`));
  const membership=()=>evaluate('hydra.database.snapshot().tabs.map(({id,parentTabId,pane,panePosition,position})=>({id,parentTabId,pane,panePosition,position}))');
  const before=await membership();
  await dragTab(reference.id,0,parent.id,true);
  assert.deepEqual(await membership(),before,'Escape leaves membership untouched');
  await dragTab(reference.id,0,parent.id,false,true);
  await until('drag membership',()=>evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(reference.id)}).pane===0`));
  assert.deepEqual(await evaluate(`Array.from(${bars}[0].querySelectorAll('[data-subtab-id]'),t=>t.dataset.subtabId)`),[reference.id,parent.id]);
  await click(`${tab(reference.id)}.querySelector('.subtab-split:not(.subtab-split-caret)')`);
  await until('three panes',()=>evaluate(`${bars}.length===3`));
  await screenshot('three-panes');
  await dragTab(reference.id,1,parent.id);
  await until('empty pane collapsed',()=>evaluate(`${bars}.length===2`));
  const board = await evaluate(`(async()=>{const id=crypto.randomUUID();await hydra.whiteboards.client.dispatch('change',{type:'create',id});await hydra.whiteboards.client.dispatch('change',{type:'putCard',id,card:{id:crypto.randomUUID(),kind:'markdown',x:30,y:30,width:360,height:240,content:${JSON.stringify('# Working notes\n\nCompare sources while keeping notes visible.')}}});return hydra.workspaces.createTab('hydra-whiteboard://'+id,'Working notes',${JSON.stringify(parent.id)});})()`);
  await until('mixed panes',()=>evaluate(`!!${root}.querySelector('.whiteboard-host') && hydra.layout.state().panes.filter(Boolean).length===1`));
  await pageClick(reference.id,'input','Back to web');
  await until('focus returns from internal to native pane',()=>evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(reference.id)}`));
  await click(`${root}.querySelector('.whiteboard-host')`);
  await until('internal pane focus',()=>evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(board.id)}`));
  await screenshot('web-and-whiteboard');
  // A web pane followed by an internal pane still gets a full-height divider in the sidebar border colour.
  const divider = await evaluate(`(() => {const pane=getComputedStyle(${root}.querySelector('.pane-internal')), sidebar=getComputedStyle(${root}.querySelector('.sidebar-resizer'),'::after');
    return {width:pane.borderLeftWidth, color:pane.borderLeftColor, sidebar:sidebar.backgroundColor};})()`);
  assert.equal(divider.width, '1px', 'internal pane after a web pane draws a divider');
  assert.equal(divider.color, divider.sidebar, 'pane divider matches the sidebar border');
  await cdp.send('Page.reload',{},shell);
  await until('restored split',()=>evaluate(`document.documentElement.dataset.hydraReady==='true' && ${bars}.length===2 && !!${root}.querySelector('.whiteboard-host')`));
  assert.equal(await evaluate('hydra.workspaces.state().selectedId'),board.id);
  await screenshot('restored-split');
  await writeFile(path.join(artifacts,'results.json'),JSON.stringify({status:'passed',checks:['divider drag resizes panes, bars and keeps them adjacent','divider minimum width, Escape and keyboard','hover intent delay and cancellation','mouse selection blurs and keyboard selection retains focus','empty tab area focus','split hover overlay without reserved width','split direction menu and keyboard choice','split right','plus creates in its own pane','split','native input in both panes','target blank routing','Command+Option+T','rightmost fallback','drag cancellation','cross-pane insertion','repeated split','empty pane collapse','mixed whiteboard/web','web-to-internal divider','reload']},null,2));
  console.log('PASS split panes and routing'); console.log('Artifacts:',artifacts);
} catch (error) {
  console.error(error);
  if (cdp && shell) {
    console.error(await evaluate(`({tabs:hydra.database.snapshot().tabs,state:hydra.workspaces.state(),text:${root}.querySelector('#hydra-shell').innerText})`).catch(String));
    await screenshot('failure').catch(() => {});
  }
  throw error;
} finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); log.end(); events.end(); fixtureServer.close();}
}
