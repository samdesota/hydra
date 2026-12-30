import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, chmod} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CDP, until} from '../../browser/tools/cdp.mjs';
import {displayArgs, spawnBrowser} from '../../browser/tools/test-browser.mjs';
import {checkBatchApprovals} from './batch-approval-browser.mjs';
import {checkAutoApprovals} from './auto-approval-browser.mjs';
import {checkAccounts} from './accounts-browser.mjs';
import {checkApprovals} from './approval-browser.mjs';
import {checkAttachments} from './attachments-browser.mjs';
import {checkSelection, checkResponses, finalResponse} from './conversation-browser.mjs';
import '../../browser/tools/ui.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
await mkdir(path.join(root, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(root, '.logs/native-agents-'));
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
// Exercise the app-server protocol and production worker through the actual
// native bridge, with a deterministic executable standing in for the model.
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}
import {readFile,writeFile,access} from 'node:fs/promises';
const root = process.env.HYDRA_AGENT_FIXTURE;
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import(${JSON.stringify(new URL('./codex-fixture-server.mjs', import.meta.url).href)});
  await fixtureServer();
  process.exit(0);
}
const number = Number(await readFile(root+'/count','utf8').catch(()=> '0'))+1;
await writeFile(root+'/count',String(number));
await writeFile(root+'/sdk-pid',String(process.pid));
for await (const chunk of process.stdin) {}
const emit = value => process.stdout.write(JSON.stringify(value)+'\\n');
emit({type:'thread.started',thread_id:'fixture-thread'});
if (${process.argv.includes('--recovery')}) emit({method:'error',params:{willRetry:true,error:{message:'WebSocket stream disconnected'}}});
emit({type:'item.started',item:{id:'thought',type:'reasoning',text:''}});
emit({method:'item/reasoning/summaryTextDelta',params:{itemId:'thought',summaryIndex:0,delta:'**I’ll check how turn summaries '}});
emit({method:'item/reasoning/summaryTextDelta',params:{itemId:'thought',summaryIndex:0,delta:'and tool details are loaded.**'}});
for (const id of ['web-one','web-two']) emit({type:'item.completed',item:{id,type:'mcp_tool_call',server:'codex_apps',tool:'search_service.web_run',status:'completed'}});
emit({type:'item.completed',item:{id:'board',type:'mcp_tool_call',server:'hydra_whiteboard',tool:'update_whiteboard_card',status:'completed'}});
emit({type:'item.completed',item:{id:'comment',type:'agent_message',text:'Checking the conversation API and its pagination.'}});
emit({type:'item.started',item:{id:'tool',type:'command_execution',command:'Read conversation routes',aggregated_output:'',status:'in_progress'}});
while(number !== 1 || !await access(root+'/release').then(()=>true,()=>false)) await new Promise(r=>setTimeout(r,40));
emit({type:'item.completed',item:{id:'tool',type:'command_execution',command:'Read conversation routes',aggregated_output:'Tool output loads only when opened.\\n'.repeat(3000),status:'completed',exit_code:0}});
emit({type:'item.completed',item:{id:'failed',type:'mcp_tool_call',server:'custom',tool:'lookup_record',status:'failed'}});
emit({type:'item.started',item:{id:'answer',type:'agent_message',phase:'final_answer',text:''}});
emit({method:'item/agentMessage/delta',params:{itemId:'answer',delta:'The conversation loads **turn summaries first**.'}});
while(!await access(root+'/finish').then(()=>true,()=>false)) await new Promise(r=>setTimeout(r,40));
emit({type:'item.completed',item:{id:'answer',type:'agent_message',phase:'final_answer',text:${JSON.stringify(finalResponse)}}});
emit({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}});
`); await chmod(executable, 0o755);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(root, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1280,1000', 'about:blank'],
  {env: {...process.env, HYDRA_CODEX_BIN: executable, HYDRA_AGENT_FIXTURE: artifacts, ...(process.argv.includes('--attachments') ? {HYDRA_AGENT_ATTACHMENT_TEST: '1'} : {}), ...((process.argv.includes('--auto-approvals') || process.argv.includes('--approvals') || process.argv.includes('--batch-approvals')) ? {HYDRA_AGENT_APPROVAL_TEST: process.argv.includes('--auto-approvals') ? 'auto' : process.argv.includes('--batch-approvals') ? 'batch' : '1'} : {})}, stdio: ['ignore','pipe','pipe']});
child.stdout.pipe(browserLog); child.stderr.pipe(browserLog);
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, shell, launchError; child.on('error', error => {launchError = error;});
const screenshots = [], dom = "document.querySelector('webui-browser-app').shadowRoot";
async function evaluate(code) {return cdp.evaluate(shell, `(() => {const root = ${dom}; ${code}})()`);}
async function click(selector) {
  await evaluate(`root.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'nearest'}); return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));`);
  const point = await evaluate(`const e = root.querySelector(${JSON.stringify(selector)}); if (!e) throw Error('Missing ${selector}'); const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};`);
  await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point}, shell);
  for (const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type,button:'left',clickCount:1,...point},shell);
}
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format:'png'},shell);
  const file = path.join(artifacts,name+'.png'); await writeFile(file,Buffer.from(data,'base64')); screenshots.push(file);
}
async function monitor() {
  await cdp.evaluate(shell, `window.agentRequests=[]; if (!window.agentOriginalSend) {window.agentOriginalSend=chrome.send; chrome.send=function(name,args) {if(name==='hydraAgentRequest') agentRequests.push(JSON.parse(args[1])); return agentOriginalSend.apply(this,arguments);};}`);
}
const requestCount = fragment => cdp.evaluate(shell, `agentRequests.filter(r=>r.path.includes(${JSON.stringify(fragment)})).length`);
try {
  const info = await until('debugging port',async()=> {if(launchError) throw launchError;return readFile(path.join(profile,'DevToolsActivePort'),'utf8');},30000);
  const [port,endpoint]=info.trim().split('\n'); cdp=await CDP.open(`ws://127.0.0.1:${port}${endpoint}`,events);
  const target=await until('shell',async()=> (await cdp.send('Target.getTargets')).targetInfos.find(t=>t.type!=='tab'&&t.url.startsWith('chrome://webui-browser')));
  shell=await cdp.attach(target.targetId);
  await until('shell ready',()=>cdp.evaluate(shell,"document.documentElement.dataset.hydraReady === 'true'"));
  const nativeCount=await cdp.evaluate(shell,'hydra.tabs.list().length');
  await monitor();
  if (process.argv.includes('--setup-states')) await cdp.evaluate(shell, `window.setupProviders=[]; const previous=chrome.send; chrome.send=function(name,args) {
    if(name==='hydraAgentRequest') {const request=JSON.parse(args[1]); let result;
      // holdProviders delays discovery so tests can see the cached list first.
      if(request.path==='/providers') {if(window.holdProviders) {window.releaseProviders=()=>cr.webUIResponse(args[0],true,JSON.stringify({result:{providers:setupProviders,checking:false}}));return;} result={providers:setupProviders,checking:false};}
      if(request.path==='/sessions' && !request.body) result=[{folders:['/tmp/hydra-project','/tmp/another-project']}];
      if(request.path.startsWith('/folders?')) {
        const url=new URL(request.path,'https://agent.invalid'), path=url.searchParams.get('path')||'/Users/test';
        const children=({'/Users/test':['Photos','Projects'],'/Users/test/Projects':['hydra','notes'],'/Users/test/Projects/hydra':['src']}[path]||[]).filter(name=>name.toLowerCase().includes((url.searchParams.get('q')||'').toLowerCase()));
        result={path,parent:path.slice(0,path.lastIndexOf('/'))||'/',home:'/Users/test',children,total:children.length};
      }
      if(result) {queueMicrotask(()=>cr.webUIResponse(args[0],true,JSON.stringify({result})));return;}
    } return previous.apply(this,arguments);
  };`);
  await until('new tab control', () => evaluate('return !!root.querySelector(".new-tab");'));
  await evaluate('root.querySelector(".new-tab").click();');
  await until('launcher ready', () => evaluate("return root.querySelector('#launcher-results').getAttribute('aria-busy') === 'false' && !root.querySelector('.launcher-composer [aria-label=\"Model\"]').disabled;"));
  assert.deepEqual(await evaluate("return [...root.querySelectorAll('#launcher-results strong')].map(node=>node.textContent);"), ['New whiteboard', 'Apps', 'Library', 'New agent']);
  await screenshot('new-tab-options');
  await click('.launcher-composer [data-select-trigger][aria-label="Add files or folders"]');
  assert.equal(await evaluate("return root.querySelector('.ds-menu-select-panel:popover-open [role=option]').textContent;"),'Upload files…');
  await screenshot('new-tab-add-menu');
  await evaluate("root.querySelector('.ds-menu-select-panel:popover-open').hidePopover();");
  await click('#launcher-results [role=option]:last-child');
  await until('launcher closed',()=>evaluate("return !root.querySelector('.new-tab-popup');"));
  if (process.argv.includes('--unsupported-native')) {
    await until('rebuild message',()=>evaluate("return root.querySelector('.agent-app')?.textContent.includes('Rebuild Hydra');"));
    assert.equal(await requestCount(''),0, 'Unsupported native messages must never be sent');
    assert.equal(await evaluate("return !!root.querySelector('.navigation-bar');"),false);
    await screenshot('unsupported-native');
    const webId=await cdp.evaluate(shell,"hydra.database.snapshot().tabs.find(t=>t.url==='about:blank').id");
    await cdp.evaluate(shell,`hydra.workspaces.selectTab(${JSON.stringify(webId)})`);
    assert.equal(await evaluate("return !!root.querySelector('.navigation-bar');"),true);
    console.log('PASS: older native binary shows rebuild message without sending unsupported messages; browser remains usable');
    await writeFile(path.join(artifacts,'results.json'),JSON.stringify({passed:true,screenshots},null,2));console.log(screenshots.join('\n'));
  } else if (process.argv.includes('--setup-states')) {
    await until('empty model selector',()=>evaluate("return root.querySelector('[data-select-trigger][aria-label=\"Model\"]')?.textContent.includes('No models connected');"));
    assert.equal(await evaluate("return !!root.querySelector('[aria-label=\"Folder path\"]');"),false);
    assert.equal(await evaluate("return root.querySelectorAll('.agent-app select').length;"),0);
    await click('[data-select-trigger][aria-label="Model"]');
    assert.equal(await evaluate("return root.querySelector('.ds-menu-select-panel:popover-open [role=listbox]').children.length;"),1);
    await screenshot('select-empty-models');
    await evaluate("root.querySelector('.ds-menu-select-panel:popover-open').hidePopover();");
    assert.equal(await evaluate("return root.querySelector('[aria-label=\"Start agent\"]').disabled;"),true);
    await click('[aria-label="First prompt"]');
    await screenshot('setup-no-providers');
    await click('[data-select-trigger][aria-label="Model"]'); await click('.ds-menu-select-panel:popover-open .ds-menu-select-action'); await screenshot('setup-connections');
    await cdp.evaluate(shell, `window.setupProviders=[{id:'codex',name:'Codex',models:[{id:'model-one',name:'Model One',default:true},{id:'model-two',name:'Model Two'}]}];`);
    await evaluate("root.querySelector('.provider-panel > button').click();");
    await until('models populated',()=>evaluate("return root.querySelector('[data-select-trigger][aria-label=\"Model\"]')?.textContent.includes('Model One');"));
    await click('[aria-label="Close provider connections"]');
    await click('[data-select-trigger][aria-label="Model"]');
    await screenshot('select-connected-models');
    for (const name of ['ArrowDown','ArrowUp']) {await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:name,code:name,windowsVirtualKeyCode:name==='ArrowDown'?40:38},shell);await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code:name},shell);}
    assert.equal(await evaluate("return root.querySelector('.ds-menu-select-panel:popover-open .is-active').textContent;"),'Model One');
    await cdp.send('Input.insertText',{text:'two'},shell);
    await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13},shell);
    await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13},shell);
    assert.equal(await evaluate("return root.querySelector('[data-select-trigger][aria-label=\"Model\"]').textContent.includes('Model Two');"),true);
    assert.equal(await evaluate("return !!root.querySelector('.folder-control-chip');"),false);
    await click('[data-select-trigger][aria-label="Add files or folders"]');
    await screenshot('select-recent-folders');
    assert.deepEqual(await evaluate("return [...root.querySelectorAll('.ds-menu-select-panel:popover-open .ds-menu-select-group')].map(e=>e.textContent);"),['Files','Recent folders']);
    await evaluate("[...root.querySelectorAll('.ds-menu-select-panel:popover-open [role=option]')].find(e=>e.textContent.includes('/tmp/hydra-project')).click();");
    assert.equal(await evaluate("return root.querySelector('.folder-control-chip').textContent.includes('hydra-project');"),true);
    await screenshot('setup-connected-recent-folder');
    await click('[data-select-trigger][aria-label="Add files or folders"]');
    assert.equal(await evaluate("return root.querySelector('.ds-menu-select-panel:popover-open [role=option]').textContent;"),'Upload files…');
    await evaluate("[...root.querySelectorAll('.ds-menu-select-panel:popover-open [role=option]')].find(e=>e.textContent.includes('/')).click();");
    assert.equal(await evaluate("return root.querySelectorAll('.folder-control-chip').length === 2;"),true);
    await click('.folder-control-chip [data-select-trigger]'); await screenshot('select-multiple-folders');
    assert.equal(await evaluate("return !!root.querySelector('.folder-control-chip .ds-select-chevron');"), false);
    await evaluate("root.querySelector('.ds-menu-select-panel:popover-open').hidePopover();");
    await click('[aria-label="Remove folder another-project"]');
    assert.equal(await evaluate("return root.querySelectorAll('.folder-control-chip').length;"), 1);
    await screenshot('folder-removed');
    await click('[data-select-trigger][aria-label="Add files or folders"]');
    for (const name of ['Tab','Enter']) {for(const type of ['keyDown','keyUp']) await cdp.send('Input.dispatchKeyEvent',{type,key:name,code:name,windowsVirtualKeyCode:name==='Tab'?9:13,...(name==='Enter' && type==='keyDown' ? {text:'\r',unmodifiedText:'\r'} : {})},shell);}
    await until('folder browser',()=>evaluate("return !!root.querySelector('.folder-picker[open]') && !!root.querySelector('.picker-row');"));
    assert.equal(await evaluate("return root.activeElement?.getAttribute('aria-label');"),'Search folders');
    assert.equal(await evaluate("return root.querySelector('.picker-path').textContent;"),'~');
    await screenshot('setup-folder-browser');
    const key=async(name,code)=>{for(const type of ['keyDown','keyUp']) await cdp.send('Input.dispatchKeyEvent',{type,key:name,code:name,windowsVirtualKeyCode:code},shell);};
    await key('ArrowDown',40);assert.equal(await evaluate("return root.querySelector('.picker-row[aria-selected=true]').textContent;"),'Photos');
    await key('ArrowUp',38);assert.equal(await evaluate("return root.querySelector('.picker-row[aria-selected=true]').textContent.includes('Use this folder');"),true);
    await cdp.send('Input.insertText',{text:'proj'},shell);
    await until('folder search',()=>evaluate("return root.querySelector('.picker-row')?.textContent==='Projects';"));
    await screenshot('folder-search'); await key('ArrowRight',39);
    await until('navigate inside',()=>evaluate("return root.querySelector('.picker-path')?.textContent==='~/Projects' && !root.querySelector('[aria-label=\"Search folders\"]').value;"));
    await cdp.send('Input.insertText',{text:'hyd'},shell);
    await until('nested search',()=>evaluate("return root.querySelector('.picker-row')?.textContent==='hydra';"));
    await key('ArrowRight',39); await until('nested folder',()=>evaluate("return root.querySelector('.picker-path')?.textContent==='~/Projects/hydra';"));
    await screenshot('folder-nested');
    await key('ArrowLeft',37); await until('parent navigation',()=>evaluate("return root.querySelector('.picker-path')?.textContent==='~/Projects';"));
    await cdp.send('Input.insertText',{text:'not-a-folder'},shell);
    await until('no matches',()=>evaluate("return root.querySelector('.picker-empty')?.textContent.includes('No folders match');"));
    await key('Enter',13);assert.equal(await evaluate("return !!root.querySelector('.folder-picker[open]');"),true);
    await screenshot('folder-no-matches');
    await click('[aria-label="Clear folder search"]');
    await until('cleared',()=>evaluate("return root.querySelector('.picker-row')?.textContent.includes('Use this folder');"));
    await cdp.send('Input.insertText',{text:'hyd'},shell);await until('selectable folder',()=>evaluate("return root.querySelector('.picker-row')?.textContent==='hydra';"));
    await key('Enter',13);
    await until('folder selected',()=>evaluate("return !root.querySelector('.folder-picker') && root.querySelectorAll('.folder-control-chip').length === 2;"));
    assert.equal(await evaluate("return root.activeElement?.getAttribute('aria-label');"),'Add files or folders');
    await click('[data-select-trigger][aria-label="Add files or folders"]');await click('.ds-menu-select-panel:popover-open .ds-menu-select-action');await until('reopen at home',()=>evaluate("return root.querySelector('.picker-path')?.textContent==='~' && !!root.querySelector('.picker-row');"));
    await key('Escape',27);await until('escape closes',()=>evaluate("return !root.querySelector('.folder-picker');"));
    const before=await evaluate("return getComputedStyle(root.querySelector('.agent-app')).backgroundColor;");
    await cdp.evaluate(shell, "const w=hydra.database.snapshot().workspaces.find(w=>w.id===hydra.workspaces.state().workspaceId);hydra.workspaces.updateWorkspace(w.id,{name:w.name,emoji:w.emoji,hue:315});");
    await until('workspace hue applied',()=>evaluate(`return getComputedStyle(root.querySelector('.agent-app')).backgroundColor!==${JSON.stringify(before)};`));
    await screenshot('setup-workspace-hue');
    await cdp.evaluate(shell,"localStorage.setItem('hydra.design.theme','light');window.dispatchEvent(new StorageEvent('storage',{key:'hydra.design.theme',storageArea:localStorage}));");
    await until('light theme',()=>cdp.evaluate(shell,"document.querySelector('webui-browser-app').dataset.theme==='light'")); await screenshot('setup-light');
    // Discovered models are cached; the launcher shows them before discovery finishes, then updates.
    assert.match(await cdp.evaluate(shell,"localStorage.getItem('hydra.agents.providers')"),/Model One/);
    await cdp.evaluate(shell,"window.holdProviders=true;window.setupProviders=[{id:'codex',name:'Codex',models:[{id:'model-one',name:'Model One',default:true},{id:'model-two',name:'Model Two'},{id:'model-three',name:'Model Three'}]}];");
    await evaluate('root.querySelector(".new-tab").click();');
    await until('launcher with cached models',()=>evaluate("const t=root.querySelector('.launcher-composer [data-select-trigger][aria-label=\"Model\"]');return !!t && !t.disabled && t.textContent.includes('Model One');"));
    assert.equal(await cdp.evaluate(shell,"typeof window.releaseProviders"),'function','discovery is still pending');
    await screenshot('launcher-cached-models');
    await cdp.evaluate(shell,"window.holdProviders=false;window.releaseProviders();");
    await until('cache refreshed',()=>cdp.evaluate(shell,"localStorage.getItem('hydra.agents.providers').includes('Model Three')"));
    await click('.launcher-composer [data-select-trigger][aria-label="Model"]');
    await until('fresh models shown',()=>evaluate("return [...root.querySelectorAll('.ds-menu-select-panel:popover-open [role=option]')].some(e=>e.textContent.includes('Model Three'));"));
    await screenshot('launcher-refreshed-models');
    await evaluate("root.querySelector('.ds-menu-select-panel:popover-open').hidePopover();");
    // Composer text boxes start at two lines, grow with their text, and stop at 300px.
    const composerGrowth=async(label,prefix)=>{
      const height=()=>evaluate(`return root.querySelector('[aria-label="${label}"]').getBoundingClientRect().height;`);
      const lines=()=>evaluate(`const t=root.querySelector('[aria-label="${label}"]'),s=getComputedStyle(t);return (t.clientHeight-parseFloat(s.paddingTop)-parseFloat(s.paddingBottom))/parseFloat(s.lineHeight);`);
      assert.ok(Math.abs(await lines()-2)<0.1,`${label} starts at two lines`);
      const empty=await height();
      await click(`[aria-label="${label}"]`); await cdp.send('Input.insertText',{text:'one\ntwo\nthree\nfour'},shell);
      const four=await height(); assert.ok(four>empty+20,`${label} grows with its text`);
      await screenshot(`${prefix}-composer-grown`);
      await cdp.send('Input.insertText',{text:'\nmore'.repeat(30)},shell);
      assert.equal(await height(),300,`${label} stops growing at 300px`);
      assert.ok(await evaluate(`const t=root.querySelector('[aria-label="${label}"]');return t.scrollHeight>t.clientHeight;`),`${label} scrolls past 300px`);
      await screenshot(`${prefix}-composer-max`);
      await evaluate(`root.querySelector('[aria-label="${label}"]').select();`); await cdp.send('Input.insertText',{text:'x'},shell);
      await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8},shell);await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8},shell);
      assert.equal(await height(),empty,`${label} shrinks back to two lines`);
    };
    await composerGrowth('Search or ask an agent','launcher');
    // Typing "new agent" selects a real New agent result, which opens a blank agent.
    await click('[aria-label="Search or ask an agent"]'); await cdp.send('Input.insertText',{text:'new agent'},shell);
    await until('new agent result',()=>evaluate("return root.querySelector('#launcher-results [aria-selected=true] strong')?.textContent==='New agent';"));
    assert.equal(await evaluate("return [...root.querySelectorAll('#launcher-results strong')].some(e=>e.textContent.startsWith('Ask agent'));"),false);
    await screenshot('launcher-new-agent-typed');
    const tabsBefore=await cdp.evaluate(shell,'hydra.database.snapshot().tabs.length');
    for(const type of ['keyDown','keyUp']) await cdp.send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='keyDown'?{text:'\r',unmodifiedText:'\r'}:{})},shell);
    await until('blank agent opened',()=>cdp.evaluate(shell,`hydra.database.snapshot().tabs.length===${tabsBefore}+1`));
    await until('launcher closed after new agent',()=>evaluate("return !root.querySelector('.new-tab-popup');"));
    await until('blank agent setup',()=>evaluate("return root.querySelector('[aria-label=\"First prompt\"]')?.value==='';"));
    await screenshot('launcher-new-agent-opened');
    await composerGrowth('First prompt','setup');
    console.log('PASS: disconnected/connected models, connect panel, recent folders, folder browser, reactive workspace hue, and cached models');
    await writeFile(path.join(artifacts,'results.json'),JSON.stringify({passed:true,screenshots},null,2));console.log(screenshots.join('\n'));
  } else if (process.argv.includes('--attachments')) {
    await checkAttachments({cdp, shell, evaluate, click, screenshot, artifacts});
    await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed: true, screenshots}, null, 2)); console.log(screenshots.join('\n'));
  } else if (process.argv.includes('--accounts')) {
    await checkAccounts({cdp, shell, evaluate, click, screenshot});
    await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed: true, screenshots}, null, 2)); console.log(screenshots.join('\n'));
  } else if (process.argv.includes('--auto-approvals') || process.argv.includes('--approvals') || process.argv.includes('--batch-approvals')) {
    await (process.argv.includes('--auto-approvals') ? checkAutoApprovals : process.argv.includes('--batch-approvals') ? checkBatchApprovals : checkApprovals)({cdp, shell, evaluate, click, screenshot, artifacts});
    await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed: true, screenshots}, null, 2));
    console.log(screenshots.join('\n'));
  } else {
  await until('native setup',()=>evaluate("return !!root.querySelector('[aria-label=\"First prompt\"]');"));
  assert.equal(await cdp.evaluate(shell,'hydra.tabs.list().length'),nativeCount);
  assert.equal(await evaluate("return !!root.querySelector('.navigation-bar');"),false);
  await until('connected models',()=>evaluate("return root.querySelector('[data-select-trigger][aria-label=\"Model\"]')?.textContent.includes('Test model');"));
  await screenshot('01-native-setup');
  await click('[aria-label="First prompt"]');await cdp.send('Input.insertText',{text:'Review the agent session design'},shell);
  await click('.agent-app .primary');
  await until('streamed work',()=>evaluate("return root.querySelector('.work-timeline')?.textContent.includes('Running a command');"));
  if (process.argv.includes('--recovery')) {
    await until('visible recovery',()=>evaluate("return root.querySelector('.work-timeline')?.textContent.includes('Codex is reconnecting');"));
    await screenshot('transport-recovery');
    await writeFile(path.join(artifacts,'results.json'),JSON.stringify({passed:true,screenshots},null,2));
    console.log(screenshots.join('\n'));
  } else {
  assert.equal(await requestCount('/payload/'),0);
  assert.equal(await evaluate("return root.querySelectorAll('.work-timeline .response-copy, .work-timeline .response-actions').length;"), 0);
  // Thinking leads its step in place; the calls it led to follow it.
  assert.deepEqual(await evaluate("return [...root.querySelectorAll('.step-heading')].map(e=>[e.querySelector('.step-title')?.textContent||'', e.querySelector('.step-summary').textContent]);"),
    [['I’ll check how turn summaries and tool details are loaded.', 'Searched the web, edited the board'], ['', 'Running a command']]);
  // Thought titles use the interface's upright sans-serif, like the rest of the row.
  assert.deepEqual(await evaluate("const title=getComputedStyle(root.querySelector('.step-title')), row=getComputedStyle(root.querySelector('.step-heading')); return [title.fontStyle, title.fontFamily===row.fontFamily];"), ['normal', true]);
  assert.equal(await evaluate("return root.querySelectorAll('.step-heading .activity-text.is-active').length;"), 1);
  assert.equal(await evaluate("return getComputedStyle(root.querySelector('.step-heading .activity-text.is-active')).animationName;"), 'tool-shimmer');
  assert.equal(await evaluate("return root.querySelectorAll('.work-summary, .thinking').length;"), 0);
  assert.equal(await evaluate("return root.querySelector('.work-timeline').lastElementChild.classList.contains('step') && root.querySelector('.work-timeline > .step:last-child .step-heading').getAttribute('aria-expanded');"), 'false', 'The live step sits collapsed at the bottom');
  await screenshot('02-live-worker');
  await click('.step-heading');
  assert.equal(await evaluate("return root.querySelectorAll('.step:first-child .tool-heading').length;"), 3);
  assert.equal(await requestCount('/payload/'),0);
  await screenshot('02-individual-calls');
  await click('.step-heading');
  await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]}, shell);
  assert.equal(await evaluate("return getComputedStyle(root.querySelector('.step-heading .activity-text.is-active')).animationName;"), 'none');
  await screenshot('02-reduced-motion');
  await cdp.send('Emulation.setEmulatedMedia', {features:[]}, shell);
  const selected=await cdp.evaluate(shell,'hydra.workspaces.state().selectedId');
  const saved=await cdp.evaluate(shell,`hydra.database.snapshot().tabs.find(t=>t.id===${JSON.stringify(selected)})`);
  await cdp.evaluate(shell,`hydra.workspaces.closeTab(${JSON.stringify(selected)})`);
  assert.equal(await evaluate("return !!root.querySelector('.navigation-bar');"),true);
  await cdp.evaluate(shell,`hydra.workspaces.createTab(${JSON.stringify(saved.url)},${JSON.stringify(saved.title)})`);
  await until('reopened live work',()=>evaluate("return root.querySelector('.work-timeline')?.textContent.includes('Running a command');"));
  assert.equal(await readFile(path.join(artifacts,'count'),'utf8'),'1');
  await writeFile(path.join(artifacts,'release'),'ready');
  await until('streaming final answer',()=>evaluate("return root.querySelector('.streaming-response strong')?.textContent==='turn summaries first';"));
  assert.equal(await evaluate("return root.querySelectorAll('.final-response, .streaming-response .response-copy').length;"),0);
  assert.equal(await evaluate("return root.querySelector('.work-heading').getAttribute('aria-expanded');"),'false','Work folds away once the answer streams');
  await screenshot('02-streaming-answer');
  await writeFile(path.join(artifacts,'finish'),'ready');
  await until('final',()=>evaluate("return !!root.querySelector('.final-response') && root.querySelector('.work-heading').getAttribute('aria-expanded')==='false';"));
  assert.equal(await evaluate("return root.querySelectorAll('.final-response .response-copy').length;"), 1);
  assert.equal(await evaluate("return root.querySelectorAll('.work-summary, .thinking, .streaming-response').length;"), 0);
  await screenshot('03-collapsed-turn');
  await click('[aria-label="More options"]');
  await until('more menu',()=>evaluate("return !!root.querySelector('.more-menu-panel:popover-open');"));
  await screenshot('conversation-more-menu');
  await click('.more-menu-panel [role=menuitem]');
  await until('conversation integrations',()=>evaluate("return !!root.querySelector('.accounts-panel');"));
  await screenshot('conversation-accounts');
  await click('.accounts-control [aria-label="Close dialog"]');
  await checkSelection({cdp, shell, evaluate, screenshot}, '.final-response .markdown p', 'response-selection');
  // Switching away and back mounts a fresh view, loading only summaries.
  const agentId=await cdp.evaluate(shell,'hydra.workspaces.state().selectedId');
  const webId=await cdp.evaluate(shell,"hydra.database.snapshot().tabs.find(t=>t.url==='about:blank').id");
  await cdp.evaluate(shell,`hydra.workspaces.selectTab(${JSON.stringify(webId)})`);await monitor();
  await cdp.evaluate(shell,`hydra.workspaces.selectTab(${JSON.stringify(agentId)})`);
  await until('restored summary',()=>evaluate("return !!root.querySelector('.final-response');"));
  assert.equal(await requestCount('/work/'),0);assert.equal(await requestCount('/payload/'),0);
  await click('.work-heading'); await until('work details',()=>evaluate("return !!root.querySelector('.step-heading');"));
  assert.equal(await evaluate("return root.querySelectorAll('.work-summary, .thinking, .streaming-response').length;"), 0);
  assert.equal(await requestCount('/work/'),1);assert.equal(await requestCount('/payload/'),0);await screenshot('04-expanded-work');
  assert.equal(await evaluate("return root.querySelectorAll('.activity-text.is-active').length;"), 0);
  assert.equal(await evaluate("const issue = root.querySelector('.work-timeline > .step:last-child .step-issue.is-failed'); return [issue.textContent, issue.title, !!issue.querySelector('svg.error-icon')].join('|');"), '|1 failed|true');
  assert.ok(await evaluate("return root.querySelector('.work-timeline > .step:last-child .step-heading').getAttribute('aria-label').includes('1 failed');"));
  await click('.work-timeline > .step:last-child .step-heading');
  await screenshot('05-individual-command-calls');
  await click('.tool-heading');await until('tool output',()=>evaluate("return root.querySelector('.tool-output pre')?.textContent.includes('Tool output loads');"));
  assert.equal(await requestCount('/payload/'),1);
  await evaluate("root.querySelector('.work-timeline > .step:last-child').scrollIntoView({block:'start'});");
  await screenshot('05-tool-output');
  assert.equal(await evaluate("return root.querySelector('.work-timeline > .step:last-child .tool-status.is-failed').textContent;"), 'Failed');
  await cdp.send('Emulation.setDeviceMetricsOverride', {width:520,height:850,deviceScaleFactor:1,mobile:false}, shell);
  await evaluate("root.querySelector('.step').scrollIntoView({block:'start'});");
  await screenshot('05-narrow-tools');
  assert.equal(await evaluate("return [...root.querySelectorAll('.step')].every(e=>e.scrollWidth<=e.clientWidth);"), true);
  await cdp.send('Emulation.clearDeviceMetricsOverride', {}, shell);
  await evaluate("root.querySelector('.work-timeline > .step:last-child .step-heading').focus();");
  for (const type of ['keyDown','keyUp']) await cdp.send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='keyDown'?{text:'\r'}:{})},shell);
  assert.equal(await evaluate("return root.querySelector('.work-timeline > .step:last-child .step-heading').getAttribute('aria-expanded');"),'false');
  await click('.work-timeline > .step:last-child .step-heading');
  await screenshot('05-individual-command-calls');
  await click('.tool-heading');
  if (!process.argv.includes('--tool-activity')) await checkResponses({cdp, shell, evaluate, screenshot, click});
  await click('[aria-label="Message agent"]');await cdp.send('Input.insertText',{text:'Check another thing'},shell);await click('.agent-app .primary');
  await until('follow-up started',async()=>await readFile(path.join(artifacts,'count'),'utf8')==='2');
  await screenshot('06-follow-up');
  // Leave a live provider process running: Browser.close must shut down its owner.
  const sdkPid=Number(await readFile(path.join(artifacts,'sdk-pid'),'utf8'));
  await cdp.send('Browser.close');await exited;
  await until('Provider exits with browser',async()=> {try {process.kill(sdkPid,0);return false;} catch {return true;}},15000);
  console.log('PASS: native tab has no URL bar or web page; worker starts on demand; live tab reopen, summary-only loading, tool laziness, and browser shutdown');
  await writeFile(path.join(artifacts,'results.json'),JSON.stringify({passed:true,screenshots},null,2));console.log(screenshots.join('\n'));
  }
  }
} finally {
  const kill=setTimeout(()=>child.kill('SIGKILL'),5000);
  try {if(child.exitCode===null && child.signalCode===null) {await cdp?.send('Browser.close').catch(()=>{});await exited;}} finally {clearTimeout(kill);cdp?.socket.close();events.end();browserLog.end();}
}
