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
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/subtabs-'));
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
const workingFolder = path.join(artifacts, 'project'); await mkdir(workingFolder);
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const fixtureServer = createServer((request, response) => {
  if (request.url === '/favicon.svg') {
    response.writeHead(200, {'Content-Type': 'image/svg+xml'});
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="7" fill="#55a5e8"/><path d="M9 8h9a6 6 0 0 1 0 12h-5v5H9zm4 4v4h5a2 2 0 0 0 0-4z" fill="white"/></svg>');
  } else {
    response.writeHead(200, {'Content-Type': 'text/html'});
    response.end('<!doctype html><title>Research notes</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><style>body{margin:64px;background:#14202b;color:#dce6ee;font:16px system-ui}h1{font-size:32px;font-weight:500}p{color:#9db0c0}</style><h1>Research notes</h1><p>A browser page alongside your whiteboard.</p>');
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
  await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const point = await evaluate(`(() => {const r = (${expression}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point},shell);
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
async function open() {
  await click(`${root}.querySelector('.new-tab')`);
  await until('launcher focused', () => evaluate(`${popup}?.open && ${root}.activeElement === ${input}`));
}
try {
  const portFile = await until('debugging port', () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = portFile.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true'"));
  const board = await evaluate(`(async () => {const id=crypto.randomUUID(); await hydra.whiteboards.client.dispatch('change', {type:'create',id}); return hydra.workspaces.createTab('hydra-whiteboard://'+id, 'Project board');})()`);
  await until('board visible', () => evaluate(`!!${root}.querySelector('.whiteboard-host')`));
  // Exercise the real whiteboard link menu for both roots and child boards.
  const linkBoardId = board.url.slice('hydra-whiteboard://'.length);
  await evaluate(`hydra.whiteboards.client.dispatch('change',{type:'putCard',id:${JSON.stringify(linkBoardId)},card:{id:crypto.randomUUID(),kind:'markdown',x:100,y:100,width:340,height:200,content:${JSON.stringify('[Research notes](' + fixtureUrl + ')')}}})`);
  const menuLink = `${root}.querySelector('.wb-markdown a')`;
  const openedLinks = [];
  for (const scenario of ['ungrouped', 'group-root', 'group-child']) {
    let source = board;
    if (scenario === 'group-child') {
      source = await evaluate(`hydra.workspaces.createTab(${JSON.stringify(board.url)}, 'Child board', ${JSON.stringify(board.id)})`);
    } else await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(board.id)})`);
    await until('whiteboard link visible', () => evaluate(`!!${menuLink}`));
    await click(menuLink);
    await until('whiteboard link menu', () => evaluate(`${root}.querySelector('.wb-link-menu')?.matches(':popover-open')`));
    const before = await evaluate('hydra.database.snapshot().tabs.map(t=>t.id)');
    await click(`${root}.querySelector('.wb-link-menu button:first-child')`);
    const opened = await until('menu link becomes a subtab', () => evaluate(`hydra.database.snapshot().tabs.find(t=>!${JSON.stringify(before)}.includes(t.id) && t.url===${JSON.stringify(fixtureUrl)})`));
    assert.equal(opened.parentTabId, board.id, scenario + ' uses the board group');
    assert.equal(await evaluate('hydra.workspaces.state().selectedId'), opened.id, 'menu link remains foreground');
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(source.id)})`);
    await until('subtab bar visible', () => evaluate(`${root}.querySelectorAll('.subtab [role="tab"]').length===${scenario === 'group-child' ? 5 : openedLinks.length + 2}`));
    await screenshot('whiteboard-link-' + scenario);
    openedLinks.push(opened.id);
    if (source.id !== board.id) await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(source.id)})`);
  }
  for (const id of openedLinks) await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(id)})`);
  await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(board.id)})`);
  // UI shortcut path; the native accelerator must also be tested with a rebuilt binary.
  assert.equal(await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'T',code:'KeyT',metaKey:true,shiftKey:true,bubbles:true,cancelable:true}))`), true, 'Cmd+Shift+T is not consumed by the launcher');
  assert.equal(await evaluate(`!!${popup}`), false);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'†',code:'KeyT',metaKey:true,altKey:true,bubbles:true}))`);
  await until('subtab chooser', () => evaluate(`!!${popup}?.open`));
  assert.match(await evaluate(`${popup}.querySelector('.launcher-placement').getAttribute('aria-label')`), /^New subtab of .*(Project board|whiteboard)/i);
  await screenshot('parent-prefilled');
  await click(input);
  // Use a local fixture URL accepted by the chooser, without requiring network.
  await cdp.send('Input.insertText', {text:fixtureUrl}, shell);
  await until('URL option', () => evaluate(`${popup}.querySelector('[aria-selected="true"] small')?.textContent==='Open website'`));
  await key('Enter');
  await until('browser subtab', () => evaluate(`hydra.database.snapshot().tabs.some(t=>t.parentTabId===${JSON.stringify(board.id)}) && !${popup}`));
  const childTab = await evaluate(`hydra.database.snapshot().tabs.find(t=>t.parentTabId===${JSON.stringify(board.id)})`);
  if (process.env.HYDRA_TEST_PAGE_LINK_SUBTABS === '1') {
    const pageTarget = await until('source page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === fixtureUrl));
    const page = await cdp.attach(pageTarget.targetId);
    await cdp.evaluate(page, `document.body.insertAdjacentHTML('beforeend', '<a id="cmd-link" href="/cmd-link">Cmd-click</a><a id="blank-link" href="/blank-link" target="_blank" rel="noopener">New tab</a><button id="script-link">Open</button>'); document.getElementById('script-link').onclick=()=>window.open('/script-link','_blank','noopener')`);
    for (const [id, modifiers] of [['cmd-link', 4], ['blank-link', 0], ['script-link', 0]]) {
      await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(childTab.id)})`);
      const point = await cdp.evaluate(page, `(() => {const r=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point},shell);
  if (await evaluate(`(${expression}).matches('.subtab-split,.subtab-close')`)) await until('hover controls visible',()=>evaluate(`getComputedStyle((${expression}).closest('.subtab-split-overlay') || (${expression})).opacity==='1'`));
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount:1,modifiers,...point}, page);
      const opened = await until(`${id} becomes a subtab (requires rebuilt native source metadata)`, () => evaluate(`hydra.database.snapshot().tabs.find(t=>t.url===${JSON.stringify(new URL('/'+id, fixtureUrl).href)} && t.parentTabId===${JSON.stringify(board.id)})`));
      if (modifiers) assert.equal(await evaluate('hydra.workspaces.state().selectedId'), childTab.id, 'Cmd-click remains background');
      else await until('foreground page selected', () => evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(opened.id)}`));
      await screenshot('page-opened-'+id);
      await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(opened.id)})`);
    }
    await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(childTab.id)})`);
  } else console.log('SKIP native page-link routing: set HYDRA_TEST_PAGE_LINK_SUBTABS=1 with a rebuilt binary');
  await until('bar rendered', () => evaluate(`${root}.querySelectorAll('.subtab [role="tab"]').length===2`));
  await until('live favicon in subtab bar', () => evaluate(`${root}.querySelector('.subtab:nth-child(2) .tab-favicon')?.complete`));
  assert.equal(await evaluate(`${root}.querySelectorAll('.subtab-icon').length`), 2);
  const outsideStack = await evaluate(`hydra.database.snapshot().tabs.find(t=>!t.parentTabId && t.id!==${JSON.stringify(board.id)}).id`);
  await click(`${root}.querySelector('[data-tab-id="${outsideStack}"] .tab-select')`);
  await until('outside tab selected', () => evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(outsideStack)}`));
  await click(`${root}.querySelector('[data-tab-id="${board.id}"] .tab-select')`);
  await until('sidebar restores previous subtab', () => evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(childTab.id)} && ${root}.querySelector('[data-subtab-id="${childTab.id}"]').classList.contains('active')`));
  await screenshot('restored-subtab');
  await click(`${root}.querySelector('.subtab-home [role="tab"]')`);
  await until('Home remains directly selectable', () => evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(board.id)}`));
  await click(`${root}.querySelector('[data-tab-id="${outsideStack}"] .tab-select')`);
  await until('outside tab selected again', () => evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(outsideStack)}`));
  await click(`${root}.querySelector('[data-tab-id="${board.id}"] .tab-select')`);
  await until('sidebar remembers Home', () => evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(board.id)}`));
  await screenshot('restored-home');
  await click(`${root}.querySelector('[data-subtab-id="${childTab.id}"] [role="tab"]')`);
  await until('child selected again', () => evaluate(`hydra.workspaces.state().selectedId===${JSON.stringify(childTab.id)}`));
  const tabBarStyle = await evaluate(`(() => {const bar=${root}.querySelector('.subtab-bar').getBoundingClientRect(),tab=${root}.querySelector('.subtab').getBoundingClientRect(),close=${root}.querySelector('.subtab-close');return {left:bar.left,tabLeft:tab.left,width:close.getBoundingClientRect().width,icon:close.querySelector('svg').getBoundingClientRect().width}})()`);
  assert.equal(tabBarStyle.tabLeft, tabBarStyle.left, 'tab bar has no left inset');
  assert.equal(tabBarStyle.width, 16);
  assert.equal(tabBarStyle.icon, 10);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:100,y:400}, shell);
  await evaluate(`${root}.activeElement?.blur()`);
  assert.equal(await evaluate(`getComputedStyle(${root}.querySelector('.subtab-close')).opacity`), '0');
  await screenshot('tab-bar-rest');
  const tabPoint = await evaluate(`(() => {const r=${root}.querySelector('.subtab:nth-child(2)').getBoundingClientRect();return {x:r.x+20,y:r.y+r.height/2}})()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...tabPoint}, shell);
  await until('close appears after hover intent',()=>evaluate(`getComputedStyle(${root}.querySelector('.subtab-close')).opacity==='1'`));
  const spacing = await evaluate(`[...${root}.querySelectorAll('.subtab-list > .subtab')].map(tab => {const r=tab.getBoundingClientRect(),icon=tab.querySelector('.subtab-icon').getBoundingClientRect(),end=(tab.querySelector('.subtab-close, .subtab-close-slot')).getBoundingClientRect();return {left:icon.left-r.left,right:r.right-end.right}})`);
  assert.ok(spacing.every(tab => tab.left===10 && tab.right===11), 'each tab has equal side padding');
  const closePoint = await evaluate(`(() => {const r=${root}.querySelector('.subtab-close').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...closePoint}, shell);
  assert.equal(await evaluate(`getComputedStyle(${root}.querySelector('.subtab-close')).backgroundColor`), 'rgba(0, 0, 0, 0)', 'close hover has no background');
  await screenshot('tab-bar-hover');
  const extra = await evaluate(`hydra.workspaces.createTab('about:blank', 'Second subtab', ${JSON.stringify(board.id)})`);
  await until('third horizontal tab', () => evaluate(`${root}.querySelectorAll('.subtab-list > .subtab').length===3`));
  const order = () => evaluate(`[...${root}.querySelectorAll('.subtab-list > .subtab')].map(t=>t.dataset.subtabId)`);
  const settled=()=>until('drag animations settled',()=>evaluate(`!${root}.querySelector('.item-drag-layer') && ![...${root}.querySelectorAll('[data-drag-id]')].some(el=>el.getAnimations().some(a=>a.playState==='running'))`));
  async function dragHorizontal(id, target, capture = false) {
    await settled();
    const points = await evaluate(`(() => {const a=${root}.querySelector('[data-subtab-id="${id}"]').getBoundingClientRect(),b=${root}.querySelector('[data-subtab-id="${target}"]').getBoundingClientRect();return {from:{x:a.left+35,y:a.top+a.height/2},to:{x:b.left+4,y:b.top+b.height/2}}})()`);
    await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...points.from}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:points.from.x-8,y:points.from.y}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,...points.to}, shell);
    if (capture) {
      assert.equal(await evaluate(`!!${root}.querySelector('.item-drag-line')`),false);
      const ghost = await evaluate(`(() => {const r=${root}.querySelector('.item-drag-ghost').getBoundingClientRect();return {left:r.left,top:r.top,height:r.height}})()`);
      assert.ok(Math.abs(ghost.left-(points.to.x-35))<1, 'drag preserves horizontal grab offset');
      assert.ok(Math.abs(ghost.top-(points.to.y-ghost.height/2))<1, 'drag preserves vertical grab offset without jumping down');
      await screenshot('horizontal-drag');
    }
    assert.equal(await evaluate(`${root}.querySelector('[role="tooltip"]')?.textContent`), '', 'strip drop never offers promotion');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,...points.to}, shell);
    await until('move committed',()=>evaluate(`!${root}.querySelector('.item-drag-layer')`));
  }
  const sidebarExpansion=()=>evaluate(`[...${root}.querySelectorAll('.subtab-toggle')].map(el=>el.getAttribute('aria-expanded'))`);
  const expansionBeforeReorder=await sidebarExpansion();
  await dragHorizontal(extra.id, childTab.id, true);
  assert.deepEqual(await sidebarExpansion(),expansionBeforeReorder,'horizontal reorder preserves sidebar expansion');
  await until('child order saved', async () => JSON.stringify(await order())===JSON.stringify([board.id,extra.id,childTab.id]));
  await dragHorizontal(childTab.id, board.id);
  await until('first position reorders without promotion', async () => JSON.stringify(await order())===JSON.stringify([childTab.id,board.id,extra.id]));
  assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(childTab.id)}).parentTabId`), board.id);
  await dragHorizontal(board.id, childTab.id);
  await until('home can reorder normally', async () => JSON.stringify(await order())===JSON.stringify([board.id,childTab.id,extra.id]));
  async function makeParent(id, parentId, cancel = false) {
    await settled();
    await evaluate(`${root}.querySelector('[data-tab-id="${parentId}"] .subtab-toggle[aria-expanded="false"]')?.click()`);
    const points=await evaluate(`(() => {const a=${root}.querySelector('[data-tab-id="${id}"]').getBoundingClientRect(),b=${root}.querySelector('[data-tab-id="${parentId}"]').getBoundingClientRect();return {from:{x:a.left+80,y:a.top+a.height/2},to:{x:b.left+80,y:b.top+b.height/2}}})()`);
    await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...points.from},shell);
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:points.from.x+9,y:points.from.y},shell);
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,...points.to},shell);
    await until('make parent tooltip',()=>evaluate(`${root}.querySelector('[role="tooltip"]:not([hidden])')?.textContent==='Make parent'`));
    await screenshot(cancel?'make-parent-cancel':id===childTab.id?'make-parent-tooltip':'restore-parent-tooltip');
    if(cancel) await key('Escape');
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...points.to},shell);
    await settled();
    assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(id)}).parentTabId`),cancel?parentId:null);
  }
  await makeParent(childTab.id,board.id,true);
  await makeParent(childTab.id,board.id);
  assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(board.id)}).parentTabId`), childTab.id);
  assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(extra.id)}).parentTabId`), childTab.id);
  assert.equal(await evaluate(`${root}.querySelector('[data-tab-id="${childTab.id}"] .subtab-toggle').getAttribute('aria-expanded')`), 'true', 'promoted stack stays expanded');
  await screenshot('promoted-parent');
  await makeParent(board.id,childTab.id);
  await screenshot('horizontal-reordered');
  const dropFolder = await evaluate(`hydra.workspaces.createFolder([])`);
  const otherParent = await evaluate(`hydra.database.snapshot().tabs.find(t=>!t.parentTabId && t.id!==${JSON.stringify(board.id)}).id`);
  async function dragToSidebar(target, name, cancel = false) {
    await settled();
    const points = await evaluate(`(() => {const a=${root}.querySelector('[data-subtab-id="${extra.id}"]').getBoundingClientRect(),b=(${target}).getBoundingClientRect();return {from:{x:a.left+35,y:a.top+a.height/2},to:{x:b.left+b.width/2,y:${name === 'sidebar-root' ? 'b.bottom-20' : 'b.top+b.height/2'}}}})()`);
    await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...points.from}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:points.from.x-9,y:points.from.y}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,...points.to}, shell);
    assert.equal(await evaluate(`!!${root}.querySelector('.item-drag-ghost')`), true, 'visible lifted tab');
    assert.equal(await evaluate(`!!${root}.querySelector('[data-item-drop]')`), name !== 'sidebar-root', 'only container drops highlight a destination');
    await screenshot(name+'-drag');
    if (cancel) await key('Escape');
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,...points.to}, shell);
    await until('move committed',()=>evaluate(`!${root}.querySelector('.item-drag-layer')`));
  }
  await dragToSidebar(`${root}.querySelector('[data-folder-id="${dropFolder}"]')`, 'folder-cancel', true);
  assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(extra.id)}).parentTabId`), board.id, 'Escape cancels without moving');
  await dragToSidebar(`${root}.querySelector('[data-folder-id="${dropFolder}"]')`, 'sidebar-folder');
  await until('tab moved into folder', () => evaluate(`hydra.database.snapshot().folderTabs.some(t=>t.id===${JSON.stringify(extra.id)} && t.folderId===${JSON.stringify(dropFolder)})`));
  assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(extra.id)}).parentTabId`), null);
  await evaluate(`hydra.workspaces.placeTab({id:${JSON.stringify(extra.id)},parentTabId:${JSON.stringify(board.id)},folderId:null,beforeId:null})`);
  await until('tab returned to bar', () => evaluate(`!!${root}.querySelector('[data-subtab-id="${extra.id}"]')`));
  await dragToSidebar(`${root}.querySelector('[data-tab-id="${otherParent}"]')`, 'sidebar-parent');
  await until('tab moved under another parent', () => evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(extra.id)}).parentTabId===${JSON.stringify(otherParent)}`));
  await evaluate(`hydra.workspaces.placeTab({id:${JSON.stringify(extra.id)},parentTabId:${JSON.stringify(board.id)},folderId:null,beforeId:null})`);
  await until('tab back in bar', () => evaluate(`!!${root}.querySelector('[data-subtab-id="${extra.id}"]')`));
  await dragToSidebar(`${root}.querySelector('.tab-list')`, 'sidebar-root');
  await until('tab unparented', () => evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(extra.id)}).parentTabId===null`));
  assert.equal(await evaluate(`hydra.database.snapshot().folderTabs.some(t=>t.id===${JSON.stringify(extra.id)})`), false);
  await screenshot('sidebar-unparented');
  // Within the sidebar, dragging straight onto a tab reorders; nesting needs a rightward drag.
  async function sidebarOnto(id, targetId, shift, name) {
    await settled();
    const points = await evaluate(`(() => {const a=${root}.querySelector('[data-tab-id="${id}"]').getBoundingClientRect(),b=${root}.querySelector('[data-tab-id="${targetId}"]').getBoundingClientRect();return {from:{x:a.left+35,y:a.top+a.height/2},to:{x:a.left+35+${shift},y:b.top+b.height/2}}})()`);
    await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...points.from}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:points.from.x,y:points.from.y+9}, shell);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,...points.to}, shell);
    const marked = await evaluate(`${root}.querySelector('[data-item-drop]')?.dataset.dragId||null`);
    await screenshot(name);
    await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,...points.to}, shell);
    await until('sidebar drop settled',()=>evaluate(`!${root}.querySelector('.item-drag-layer')`));
    return marked;
  }
  assert.equal(await sidebarOnto(extra.id, otherParent, 0, 'sidebar-straight-onto-tab'), null, 'straight drag does not offer nesting');
  assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(extra.id)}).parentTabId`), null, 'straight drag reorders instead of nesting');
  assert.equal(await sidebarOnto(extra.id, otherParent, 40, 'sidebar-indented-onto-tab'), otherParent, 'rightward drag offers nesting');
  await until('rightward drag nests', () => evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(extra.id)}).parentTabId===${JSON.stringify(otherParent)}`));
  await evaluate(`hydra.workspaces.placeTab({id:${JSON.stringify(extra.id)},parentTabId:null,folderId:null,beforeId:null})`);
  await until('tab back at root', () => evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(extra.id)}).parentTabId===null`));
  // Bring that top-level sidebar tab back into the visible horizontal group.
  await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(board.id)})`);
  await until('destination group visible', () => evaluate(`!!${root}.querySelector('.subtab-home')`));
  const incoming = await evaluate(`(() => {const a=${root}.querySelector('[data-tab-id="${extra.id}"]').getBoundingClientRect(),b=${root}.querySelector('[data-subtab-id="${childTab.id}"]').getBoundingClientRect();return {from:{x:a.left+35,y:a.top+a.height/2},to:{x:b.left+5,y:b.top+b.height/2}}})()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...incoming.from}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:incoming.from.x+9,y:incoming.from.y}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,...incoming.to}, shell);
  assert.equal(await evaluate(`${root}.querySelector('[role="tooltip"]')?.textContent`), '', 'horizontal stack drop has no promotion tooltip');
  await screenshot('sidebar-into-stack');
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,...incoming.to}, shell);
  await until('sidebar tab joins stack', () => evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(extra.id)}).parentTabId===${JSON.stringify(board.id)}`));
  assert.deepEqual(await order(), [board.id,extra.id,childTab.id], 'sidebar drop inserts at indicated position');
  assert.equal(await evaluate(`hydra.workspaces.state().selectedId`), board.id, 'drag does not switch selected content');

  await settled();
  await evaluate(`${root}.querySelector('[data-tab-id="${board.id}"] .subtab-toggle[aria-expanded="true"]')?.click()`);
  await evaluate(`hydra.workspaces.removeFolder(${JSON.stringify(dropFolder)},false)`);

  await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(extra.id)})`);
  await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(childTab.id)})`);
  await until('extra tab closed', () => evaluate(`${root}.querySelectorAll('.subtab-list > .subtab').length===2`));
  await evaluate(`${root}.querySelector('[data-tab-id="${board.id}"] .subtab-toggle[aria-expanded="true"]')?.click()`);
  const parentRow = `${root}.querySelector('[data-tab-id="${board.id}"]')`;
  const point = await evaluate(`(() => {const r=${parentRow}.getBoundingClientRect();return {x:r.x+15,y:r.y+r.height/2}})()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',...point}, shell);
  await until('chevron on hover', () => evaluate(`getComputedStyle(${parentRow}.querySelector('.subtab-toggle')).opacity==='1'`));
  await screenshot('collapsed-hover');
  await click(`${parentRow}.querySelector('.subtab-toggle')`);
  await until('expanded child', () => evaluate(`${root}.querySelectorAll('.subtab-row').length===1`));
  assert.equal(await evaluate('hydra.workspaces.state().selectedId'), childTab.id, 'expanding must not change selection');
  const bounds = await evaluate(`(() => {const bar=${root}.querySelector('.subtab-bar').getBoundingClientRect(),view=[...${root}.querySelector('#contentRegion').shadowRoot.querySelectorAll('cr-tab-webview')].find(item => getComputedStyle(item).visibility === 'visible').getBoundingClientRect(),nav=${root}.querySelector('.navigation-bar').getBoundingClientRect();return {bar:bar.bottom,main:view.top,navTop:nav.top,navBottom:nav.bottom}})()`);
  assert.ok(bounds.bar <= bounds.navTop, 'tabs must appear above the URL bar');
  assert.ok(bounds.main >= bounds.navBottom, 'URL bar must not cover browser content');
  await screenshot('expanded-browser');
  await click(`${parentRow}.querySelector('.subtab-toggle')`);
  assert.equal(await evaluate(`${root}.activeElement===${parentRow}.querySelector('.subtab-toggle')`),false,'mouse click releases toggle focus');
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:100,y:600},shell);
  await until('favicon restored after mouse leaves',()=>evaluate(`getComputedStyle(${parentRow}.querySelector('.subtab-toggle')).opacity==='0'`));
  await screenshot('collapsed-after-mouse-click');
  await click(`${parentRow}.querySelector('.tab-select')`);
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:100,y:600},shell);
  await until('tab selection restores favicon after unhover',()=>evaluate(`getComputedStyle(${parentRow}.querySelector('.subtab-toggle')).opacity==='0' && getComputedStyle(${parentRow}.querySelector('.tab-select > :first-child')).visibility==='visible'`));
  await screenshot('selected-parent-after-unhover');
  await key('Tab','Tab',{windowsVirtualKeyCode:9});

  await evaluate(`${parentRow}.querySelector('.tab-select').focus()`);
  await evaluate(`${parentRow}.querySelector('.subtab-toggle').focus()`);
  await key('Enter','Enter',{text:'\r'});
  assert.equal(await evaluate(`${root}.activeElement===${parentRow}.querySelector('.subtab-toggle')`),true,'keyboard toggle retains focus');
  await until('keyboard expands children',()=>evaluate(`${root}.querySelectorAll('.subtab-row').length===1`));

  // Drag into expanded sidebar children without ever hiding them.
  const sidebarChildDrop = await evaluate(`(() => {const a=${root}.querySelector('[data-tab-id="${otherParent}"]').getBoundingClientRect(),b=${root}.querySelector('[data-tab-id="${childTab.id}"]').getBoundingClientRect();return {from:{x:a.left+35,y:a.top+a.height/2},to:{x:b.left+35,y:b.top+4}}})()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...sidebarChildDrop.from}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:sidebarChildDrop.from.x+9,y:sidebarChildDrop.from.y}, shell);
  assert.equal(await evaluate(`${root}.querySelectorAll('.subtab-row').length`), 1, 'expanded children remain visible when dragging begins');
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,...sidebarChildDrop.to}, shell);
  assert.ok(await evaluate(`${root}.querySelectorAll('.subtab-row').length>=1`), 'expanded children remain visible at drop target');
  assert.equal(await evaluate(`!!${root}.querySelector('.item-drag-line')`), false);
  await screenshot('sidebar-expanded-child-drop');
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,...sidebarChildDrop.to}, shell);
  await until('sidebar-only child insertion', () => evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(otherParent)}).parentTabId===${JSON.stringify(board.id)}`));
  assert.deepEqual(await order(), [board.id,otherParent,childTab.id]);
  await settled();
  // Child rows use the same reorder controller as top-level rows, even with folders present.
  const animationFolder=await evaluate(`hydra.workspaces.createFolder([])`);
  const childReorder=await evaluate(`(() => {const a=${root}.querySelector('[data-tab-id="${childTab.id}"]').getBoundingClientRect(),b=${root}.querySelector('[data-tab-id="${otherParent}"]').getBoundingClientRect();return {from:{x:a.left+60,y:a.top+a.height/2},to:{x:b.left+60,y:b.top+2}}})()`);
  await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...childReorder.from},shell);
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,...childReorder.to},shell);
  assert.ok(await evaluate(`[...${root}.querySelectorAll('[data-drag-id]')].some(el=>el.getAnimations().length)`),'rows animate with folders present');
  await screenshot('sidebar-child-reorder');
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...childReorder.to},shell);
  await settled();
  assert.deepEqual(await order(),[board.id,childTab.id,otherParent]);
  // Keyboard move can choose the position, cancel a preview, and restore focus.
  await evaluate(`${root}.querySelector('[data-tab-id="${otherParent}"] .tab-select').focus()`);
  await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'M',code:'KeyM',modifiers:9},shell);
  await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'M',code:'KeyM',modifiers:9},shell);
  await until('keyboard move dialog',()=>evaluate(`!!${root}.querySelector('#hydra-move-items[open]')`));
  await screenshot('keyboard-move');
  await key('Escape');
  await until('keyboard move cancelled',()=>evaluate(`!${root}.querySelector('#hydra-move-items')`));
  assert.equal(await evaluate(`${root}.activeElement?.closest('[data-drag-id]')?.dataset.dragId`),otherParent);
  await evaluate(`${root}.querySelector('[data-tab-id="${otherParent}"] .tab-select').focus()`);
  await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'M',code:'KeyM',modifiers:9},shell);
  await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'M',code:'KeyM',modifiers:9},shell);
  await until('second move dialog',()=>evaluate(`!!${root}.querySelector('#hydra-move-items[open]')`));
  await evaluate(`(() => {const select=${root}.querySelector('[aria-label="Move position"]');select.value=${JSON.stringify(childTab.id)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await evaluate(`${root}.querySelector('.item-move-form').requestSubmit()`);
  await until('keyboard move committed',()=>evaluate(`!${root}.querySelector('#hydra-move-items')`));
  assert.deepEqual(await order(),[board.id,otherParent,childTab.id]);
  await evaluate(`hydra.workspaces.removeFolder(${JSON.stringify(animationFolder)},false)`);
  await evaluate(`hydra.workspaces.placeTab({id:${JSON.stringify(otherParent)},parentTabId:null,folderId:null,beforeId:${JSON.stringify(board.id)}})`);
  await until('sidebar-only drop fixture restored', () => evaluate(`${root}.querySelectorAll('.subtab-row').length===1`));

  await click(`${root}.querySelector('.subtab [role="tab"]')`);
  await until('parent board selected', () => evaluate(`!!${root}.querySelector('.whiteboard-host')`));
  const boardBounds = await evaluate(`(() => {const bar=${root}.querySelector('.subtab-bar').getBoundingClientRect(),board=${root}.querySelector('.whiteboard-host').getBoundingClientRect();return {top:bar.top,bottom:bar.bottom,boardTop:board.top}})()`);
  assert.equal(boardBounds.top, 0, 'whiteboard subtabs start at the top without an empty URL-bar area');
  assert.equal(boardBounds.boardTop, boardBounds.bottom, 'whiteboard content starts directly below its tabs');
  await screenshot('expanded-whiteboard');
  const dragPoints = await evaluate(`(() => {const from=${parentRow}.getBoundingClientRect(),to=${root}.querySelector('.tab-row').getBoundingClientRect();return {from:{x:from.x+100,y:from.y+from.height/2},to:{x:to.x+100,y:to.y+2}}})()`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...dragPoints.from}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,x:dragPoints.from.x,y:dragPoints.from.y-8}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',button:'left',buttons:1,...dragPoints.to}, shell);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,...dragPoints.to}, shell);
  await until('parent reordered with children', () => evaluate(`${root}.querySelector('.tab-row')?.dataset.tabId===${JSON.stringify(board.id)} && ${root}.querySelectorAll('.subtab-row').length===1`));
  assert.equal(await evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(childTab.id)}).parentTabId`), board.id);

  // The launcher's placement menu (beside its close button) also makes a subtab of the current group's parent.
  await settled();
  await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(board.id)})`);
  await open();
  const placement = `${popup}.querySelector('.launcher-placement')`;
  const placementLabel = () => evaluate(`${placement}.getAttribute('aria-label')`);
  const menuItem = text => `[...${root}.querySelectorAll('.launcher-placement-menu:popover-open [role="menuitemradio"]')].find(row => ${text})`;
  const openPlacement = async () => {
    await click(placement);
    await until('placement menu', () => evaluate(`!!${root}.querySelector('.launcher-placement-menu:popover-open')`));
  };
  assert.equal(await placementLabel(), 'Open as a new tab');
  assert.equal(await evaluate(`!!${popup}.querySelector('[aria-label="Add files or folders"]')`), true, 'folder + remains separate');
  assert.equal(await evaluate(`!!${popup}.querySelector('.launcher-footer .ds-menu-select')`), false, 'the footer no longer has a parent picker');
  await until('chooser search settled', () => evaluate(`!${popup}.querySelector('.launcher-footer').textContent.includes('Searching')`));
  await screenshot('no-parent');
  await openPlacement();
  assert.match(await evaluate(`${menuItem(`row.textContent.startsWith('New subtab')`)}.textContent`), /Under .*whiteboard/i);
  await screenshot('parent-picker');
  await click(menuItem(`row.textContent.startsWith('New subtab')`));
  assert.match(await placementLabel(), /^New subtab of .*whiteboard/i);
  // A subtab shows the child-tab icon, the same size as the other placement icons.
  assert.equal(await evaluate(`${placement}.querySelector('.ds-icon').getBoundingClientRect().width`), 16);
  await screenshot('parent-chip');
  await click(`${popup}.querySelector('#launcher-results .launcher-result:first-child')`);
  await until('whiteboard subtab', () => evaluate(`hydra.database.snapshot().tabs.filter(t=>t.parentTabId===${JSON.stringify(board.id)}).length===2 && !${popup}`));
  const boardChild = await evaluate(`hydra.database.snapshot().tabs.find(t=>t.parentTabId===${JSON.stringify(board.id)} && t.url.startsWith('hydra-whiteboard:'))`);
  assert.ok(boardChild);
  // A shortcut from a child chooses its top-level parent.
  await evaluate(`window.dispatchEvent(new CustomEvent('hydra-shortcut', {detail: 'new-subtab'}))`);
  await until('chooser reopened', () => evaluate(`!!${popup}`));
  await until('reopened chooser search settled', () => evaluate(`!${popup}.querySelector('.launcher-footer').textContent.includes('Searching')`));
  assert.match(await placementLabel(), /^New subtab of .*(Project board|whiteboard)/i);
  await openPlacement();
  await screenshot('parent-none-option');
  await click(menuItem(`row.textContent.startsWith('New tab')`));
  assert.equal(await placementLabel(), 'Open as a new tab');
  // Option in a chord does not pick a parent; tapping it alone does.
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Alt',altKey:true}));window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true}));window.dispatchEvent(new KeyboardEvent('keyup',{key:'Alt'}))`);
  assert.equal(await placementLabel(), 'Open as a new tab');
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Alt',altKey:true}));window.dispatchEvent(new KeyboardEvent('keyup',{key:'Alt'}))`);
  assert.match(await placementLabel(), /whiteboard/i);
  await screenshot('option-selects-parent');
  await openPlacement();
  await click(menuItem(`row.textContent.startsWith('New tab')`));
  assert.equal(await placementLabel(), 'Open as a new tab', 'New tab clears the parent');
  await click(`${popup}.querySelector('#launcher-results .launcher-result:first-child')`);
  await until('top-level creation', () => evaluate(`!${popup} && hydra.database.snapshot().tabs.filter(t=>!t.parentTabId && t.url.startsWith('hydra-whiteboard:')).length===2`));
  await evaluate(`hydra.workspaces.selectTab(${JSON.stringify(childTab.id)})`);
  await cdp.send('Page.reload', {}, shell);
  await until('reload ready', () => evaluate(`document.documentElement.dataset.hydraReady==='true' && ${root}.querySelectorAll('.subtab [role="tab"]').length===3`));
  assert.equal(await evaluate('hydra.workspaces.state().selectedId'), childTab.id);
  await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(childTab.id)})`);
  await until('child closed', () => evaluate(`!hydra.database.snapshot().tabs.some(t=>t.id===${JSON.stringify(childTab.id)})`));
  assert.equal(await evaluate('hydra.workspaces.state().selectedId'), board.id);
  await evaluate(`hydra.workspaces.closeTab(${JSON.stringify(board.id)})`);
  assert.equal(await evaluate(`hydra.database.snapshot().tabs.some(t=>t.parentTabId===${JSON.stringify(board.id)})`), false);
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({ui:'passed',nativeShortcut:'requires rebuilt binary; UI shortcut and event tested'}, null, 2));
  console.log('PASS subtab creation, parent picker, bar/sidebar switching, layout, persistence and closing');
  console.log('Artifacts:', artifacts);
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
