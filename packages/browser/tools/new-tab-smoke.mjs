import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, chmod} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import {checkLauncherSearch} from './new-tab-search-checks.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/new-tab-'));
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
const modelTrigger = `${popup}.querySelector('[aria-label="Model"]')`;
const evaluate = code => cdp.evaluate(shell, code);
async function click(expression) {
  const point = await evaluate(`(() => {const r = (${expression}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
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
  // New tab sits under the sidebar divider, which appears once tabs load; click it after it settles.
  const top = () => evaluate(`${root}.querySelector('.new-tab')?.getBoundingClientRect().top`);
  await until('New tab settles', async () => {const before = await top(); await new Promise(resolve => setTimeout(resolve, 150)); return before !== undefined && before === await top();});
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
  await evaluate(`import('chrome://resources/js/cr.js').then(({sendWithPromise}) => sendWithPromise('hydraAgentRequest', JSON.stringify({path:'/sessions',body:{id:crypto.randomUUID(),sessionId:crypto.randomUUID(),provider:'codex',model:'fixture',folders:[${JSON.stringify(workingFolder)}],prompt:'Seed recent folder'}})))`);
  await open();
  await until('default folder', () => evaluate(`${popup}.querySelector('.folder-control-chip')?.textContent.includes('project')`));
  await until('models loaded' , () => evaluate(`!${popup}.textContent.includes('Loading models')`));
  assert.equal(await evaluate(`${popup}.querySelector('.launcher-heading')`), null);
  assert.equal(await evaluate(`${popup}.textContent.includes('@ folders')`), false);
  assert.equal(await evaluate(`${popup}.querySelector('.folder-control-chip .ds-select-chevron')`), null);
  const folderStyle = await evaluate(`(() => {const chip=${popup}.querySelector('.folder-control-chip button'); const s=getComputedStyle(chip); return {border:s.borderTopWidth, background:s.backgroundColor};})()`);
  assert.deepEqual(folderStyle, {border:'0px',background:'rgba(0, 0, 0, 0)'});
  await screenshot('empty');
  await click(`${popup}.querySelector('.folder-control-chip [data-select-trigger]')`);
  await until('chip picker', () => evaluate(`!!${popup}.querySelector('.ds-menu-select-panel:popover-open')`));
  await screenshot('chip-picker');
  await key('Escape');
  await until('Escape closes launcher from folder picker', () => evaluate(`!${popup}`));
  await screenshot('escape-closed');
  await open();
  await until('default folder', () => evaluate(`!!${popup}.querySelector('.folder-control-chip')`));
  await click(input);
  await cdp.send('Input.insertText', {text:'whiteboa'}, shell);
  await until('whiteboard action', () => evaluate(`${popup}.querySelector('[aria-selected="true"] strong')?.textContent === 'New whiteboard'`));
  await screenshot('whiteboard');
  await key('Enter');
  await until('whiteboard opened', () => evaluate(`!${popup} && !!${root}.querySelector('.whiteboard-host')`));
  await open();
  await until('default folder', () => evaluate(`!!${popup}.querySelector('.folder-control-chip')`));
  await click(`${popup}.querySelector('.folder-control-remove')`);
  assert.equal(await evaluate(`!!${popup}.querySelector('.folder-control-chip')`), false);
  assert.equal(await evaluate(`!!${popup}.querySelector('.ds-menu-select-panel:popover-open')`), false, 'remove must not open the picker');
  await click(input);
  await cdp.send('Input.insertText', {text:'Help me build @'}, shell);
  await until('folder results', () => evaluate(`${popup}.querySelector('#launcher-results').getAttribute('aria-label') === 'Recent folders'`));
  await screenshot('folders');
  await key('Enter');
  assert.equal(await evaluate(`${input}.value`), 'Help me build ');
  assert.ok(await evaluate(`${popup}.querySelector('.folder-control-chip').textContent.includes('project')`));
  await cdp.send('Input.insertText', {text:'@'}, shell);
  await key('Escape');
  await until('one Escape closes launcher with folder suggestions', () => evaluate(`!${popup}`));
  await open();
  await until('default folder', () => evaluate(`!!${popup}.querySelector('.folder-control-chip')`));
  await click(`${popup}.querySelector('.folder-control-remove')`);
  await click(`${popup}.querySelector('[aria-label="Model"]')`);
  await click(`${popup}.querySelector('.ds-menu-select-panel:popover-open .ds-menu-select-option:nth-child(3)')`);
  await click(input);
  await cdp.send('Input.insertText', {text:'Build a small example'}, shell);
  await screenshot('agent');
  await key('Enter');
  await key('Enter');
  await until('agent created', () => evaluate(`!${popup} && hydra.database.snapshot().tabs.find(t => t.id === hydra.workspaces.state().selectedId)?.url.startsWith('chrome://hydra-agent/')`));
  // The conversation is a native page; let it open and take focus before the launcher does.
  await until('conversation page live', () => evaluate(`hydra.workspaces.state().native.some(t => t.id === hydra.workspaces.state().selectedId && t.title === 'Build a small example')`));
  const sessions = JSON.parse(await evaluate(`import('chrome://resources/js/cr.js').then(({sendWithPromise}) => sendWithPromise('hydraAgentRequest', JSON.stringify({path:'/sessions'})))`)).result;
  assert.equal(sessions.length, 2, 'double Enter starts only one session');
  assert.deepEqual(sessions[0].folders, []);
  assert.equal(sessions[0].model, 'fixture-alt');
  await open();
  await until('models ready', () => evaluate(`!${popup}.textContent.includes('Loading models')`));
  // "Last used" (the default) follows the most recently started agent, not the provider default.
  await until('last used model preselected', () => evaluate(`${modelTrigger}.textContent.includes('Alternate test model')`));
  await screenshot('last-used-model');
  assert.equal(await evaluate(`!!${popup}.querySelector('.folder-control-chip')`), false, 'latest folderless session clears defaults');
  await cdp.send('Input.insertText', {text:'https://example.com/'}, shell);
  assert.equal(await evaluate(`${popup}.querySelector('#launcher-results [aria-selected="true"] small').textContent`), 'Open website');
  await screenshot('url');
  await key('Enter');
  await until('URL tab', () => evaluate("hydra.database.snapshot().tabs.some(t=>t.url==='https://example.com/')"));
  const capability = await evaluate("import('chrome://resources/js/load_time_data.js').then(({loadTimeData:d}) => d.valueExists('hydraLauncherSearch') && d.getBoolean('hydraLauncherSearch'))");
  assert.ok(capability, 'launcher search regression requires the native search API');
  await checkLauncherSearch({evaluate, insertText: text => cdp.send('Input.insertText', {text}, shell), open, key, screenshot, popup, input});
  // A manual default from Settings overrides the last used model.
  if (await evaluate(`!!${popup}`)) {await key('Escape'); await until('launcher closed', () => evaluate(`!${popup}`));}
  await evaluate(`${root}.querySelector('.settings-trigger').click()`);
  await until('settings tabs', () => evaluate(`!!${root}.querySelector('#settings-tab-Models')`));
  await evaluate(`${root}.querySelector('#settings-tab-Models').click()`);
  const agentDefault = `${root}.querySelector('[aria-label="Default new agent model"]')`;
  await until('agent default setting', () => evaluate(`${agentDefault}?.textContent.includes('Last used')`));
  await click(agentDefault);
  await until('agent model options', () => evaluate(`[...${root}.querySelectorAll('.ds-menu-select-panel:popover-open .ds-menu-select-option')].some(o => o.textContent.includes('Test model'))`));
  await screenshot('settings-agent-model-options');
  await click(`[...${root}.querySelectorAll('.ds-menu-select-panel:popover-open .ds-menu-select-option')].find(o => o.textContent.trim().startsWith('Test model'))`);
  await until('manual default saved', () => evaluate(`${agentDefault}.textContent.includes('Test model') && ${root}.textContent.includes('Saved')`));
  await screenshot('settings-agent-model');
  await evaluate(`${root}.querySelector('#hydra-settings').close()`);
  await until('settings closed', () => evaluate(`!${root}.querySelector('#settings-tab-Models')`));
  await open();
  await until('manual default preselected', () => evaluate(`${modelTrigger}.textContent.includes('Test model') && !${modelTrigger}.textContent.includes('Alternate')`));
  await screenshot('manual-default-model');
  await key('Escape');
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({ui: 'passed', nativeSearchAvailable: capability, nativeShortcut: 'not verified by UI-only check'}, null, 2));
  console.log('PASS popup focus, last used and manual default agent models, whiteboard action, folder mention/Escape, URL submission, search continuity and current-query submission');
  console.log('Artifacts:', artifacts);
  if (!capability) console.log('Native bookmark/history/search and Cmd+T require a rebuilt browser; not verified.');
} finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); log.end(); events.end();}
}
