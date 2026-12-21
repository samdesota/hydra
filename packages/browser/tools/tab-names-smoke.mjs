import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, chmod, cp} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import {buildApp} from '../../app-kit/tools/build.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/tab-names-'));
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
const evaluate = code => cdp.evaluate(shell, code);
async function click(expression, count = 1) {
  await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const point = await evaluate(`(() => {const r = (${expression}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point},shell);
  if (await evaluate(`(${expression}).matches('.subtab-split,.subtab-close')`)) await until('hover controls visible',()=>evaluate(`getComputedStyle((${expression}).closest('.subtab-split-overlay') || (${expression})).opacity==='1'`));
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button:'left', clickCount:count,...point}, shell);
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

  const label = id => `${root}.querySelector('[data-tab-id="${id}"] .tab-select > span')`;
  const editor = `${root}.querySelector('.tab-name-input')`;
  const saved = id => evaluate(`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(id)})`);
  async function edit(expression) {
    await click(expression); await click(expression, 2);
    await until('rename input focused', () => evaluate(`!!${editor} && ${root}.activeElement===${editor}`));
  }
  async function replace(text) {
    await key('a', 'KeyA', {modifiers: 4});
    if (text) await cdp.send('Input.insertText', {text}, shell);
    else await key('Backspace', 'Backspace', {windowsVirtualKeyCode: 8});
  }
  async function rename(expression, text, blur = false) {
    await edit(expression); await replace(text);
    if (blur) await click(`${root}.querySelector('.sidebar-header')`); else await key('Enter');
    await until('editor closed', () => evaluate(`!${editor}`));
  }
  const tab = await evaluate(`hydra.workspaces.createTab(${JSON.stringify(fixtureUrl)}, 'Research notes', null, {permanent:true})`);
  await until('page title', async () => (await saved(tab.id)).title === 'Research notes');
  await rename(label(tab.id), 'My research');
  await until('custom name persisted', async () => (await saved(tab.id)).customName === 'My research');
  const pageTarget = await until('page target', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t=>t.type==='page' && t.url===fixtureUrl));
  const page = await cdp.attach(pageTarget.targetId);
  await cdp.evaluate(page, `document.title='Updated research notes'`);
  await until('real title updated', async () => (await saved(tab.id)).title === 'Updated research notes');
  assert.equal(await evaluate(`${label(tab.id)}.textContent`), 'My research');
  await edit(label(tab.id)); await replace('');
  assert.equal(await evaluate(`${editor}.placeholder`), 'Updated research notes');
  await screenshot('clear-name-preview');
  await key('Enter');
  await until('override cleared', async () => !(await saved(tab.id)).customName);
  await edit(label(tab.id)); await replace('Cancelled'); await key('Escape');
  assert.equal((await saved(tab.id)).customName, undefined);
  await rename(label(tab.id), 'Saved research', true);
  await until('blur saved', async () => (await saved(tab.id)).customName === 'Saved research');
  const temporary = await evaluate(`hydra.workspaces.createTab('about:blank', 'Temporary')`);
  await rename(label(temporary.id), 'Temporary name');
  await until('temporary renamed', async () => (await saved(temporary.id)).customName === 'Temporary name');
  assert.equal((await saved(temporary.id)).temporary, 1);
  const childTab = await evaluate(`hydra.workspaces.createTab('about:blank', 'Child', ${JSON.stringify(tab.id)})`);
  const childLabel = `${root}.querySelector('[data-subtab-id="${childTab.id}"] .subtab-title')`;
  await until('child visible', () => evaluate(`!!${childLabel}`));
  await rename(childLabel, 'Stack notes');
  await until('subtab saved', async () => (await saved(childTab.id)).customName === 'Stack notes');
  await edit(childLabel); await replace('Stack research');
  assert.ok(await evaluate(`${editor}.getBoundingClientRect().width >= 160`), 'subtab editor leaves room for the name');
  assert.equal(await evaluate(`getComputedStyle(${root}.querySelector('[data-subtab-id="${childTab.id}"] .subtab-split-overlay')).display`), 'none');
  await screenshot('subtab-name-edit'); await key('Escape');
  await evaluate(`${root}.querySelector('[data-tab-id="${tab.id}"] .subtab-toggle').click()`);
  await until('sidebar child visible', () => evaluate(`!!${label(childTab.id)}`));
  await rename(label(childTab.id), 'Sidebar child');
  await until('bar follows sidebar', () => evaluate(`${childLabel}.textContent==='Sidebar child'`));
  await rename(childLabel, '', true);
  await until('blur clears subtab override', async () => !(await saved(childTab.id)).customName);
  const board = await evaluate(`(async () => {const id=crypto.randomUUID(); await hydra.whiteboards.client.dispatch('change',{type:'create',id}); return hydra.workspaces.createTab('hydra-whiteboard://'+id,'Whiteboard');})()`);
  await rename(label(board.id), 'Launch ideas');
  await until('underlying board renamed', () => evaluate(`hydra.whiteboards.snapshot().find(b=>b.id===${JSON.stringify(board.url.slice('hydra-whiteboard://'.length))})?.title==='Launch ideas'`));
  await rename(label(board.id), '');
  assert.equal(await evaluate(`${label(board.id)}.textContent`), 'Launch ideas');
  await screenshot('whiteboard-renamed');
  const fixture = path.join(artifacts, 'app');
  await cp(path.join(repoRoot, 'packages/app-kit/starter'), fixture, {recursive:true});
  const {output:bundle} = await buildApp(fixture);
  const app = await evaluate(`hydra.apps.request({type:'install', consent: true,directory:${JSON.stringify(bundle)}})`);
  const appTab = await evaluate(`hydra.workspaces.createTab(${JSON.stringify('hydra-app://' + app.id)}, 'App')`);
  await rename(label(appTab.id), 'Research notebook');
  await until('underlying app renamed', () => evaluate(`hydra.apps.request({type:'list'}).then(apps=>apps.find(a=>a.id===${JSON.stringify(app.id)})?.manifest.name==='Research notebook')`));
  await screenshot('app-renamed');
  const sessionId = crypto.randomUUID();
  const agent = (route, body) => evaluate(`import('chrome://resources/js/cr.js').then(({sendWithPromise})=>sendWithPromise('hydraAgentRequest',JSON.stringify({path:${JSON.stringify(route)},body:${JSON.stringify(body)}}))).then(JSON.parse)`);
  const created = await agent('/sessions', {sessionId,id:crypto.randomUUID(),provider:'codex',model:'fixture',folders:[],prompt:'Review launch ideas'});
  assert.ok(!created.error, created.error);
  const conversation = await evaluate(`hydra.workspaces.createTab('chrome://hydra-agent/${sessionId}', 'Conversation')`);
  await rename(label(conversation.id), 'Launch review');
  await until('underlying conversation renamed', async () => (await agent('/sessions/'+sessionId)).result?.session.title === 'Launch review');
  // The conversation page (chrome://hydra-agent) follows the new title, and the tab follows the page.
  await until('conversation page retitled', () => evaluate(`hydra.workspaces.state().native.find(t => t.id === ${JSON.stringify(conversation.id)})?.title === 'Launch review'`));
  await screenshot('conversation-renamed');
  await cdp.send('Page.reload', {}, shell);
  await until('reload ready', () => evaluate(`document.documentElement.dataset.hydraReady==='true' && !!${label(tab.id)}`));
  assert.equal((await saved(tab.id)).customName, 'Saved research');
  assert.equal((await saved(temporary.id)).customName, 'Temporary name');
  assert.equal((await agent('/sessions/'+sessionId)).result.session.title, 'Launch review');
  console.log('PASS inline names: permanent, temporary, subtabs, real-title updates, clear, blur, Escape, persistence, whiteboards, apps and conversations');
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
