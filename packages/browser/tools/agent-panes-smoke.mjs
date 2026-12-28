// A tab conversation reads its split-pane layout and opens a page to its right
// through the real worker, MCP bridge and shell. Codex is a deterministic fixture.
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
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/agent-panes-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const fixtureServer = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>Launch checklist</title><style>body{margin:36px;background:#f6f3ea;color:#2b2a26;font:16px system-ui}h1{font-size:28px;font-weight:600}li{margin:8px 0}</style><h1>Launch checklist</h1><ul><li>Draft announcement</li><li>Review pricing page</li><li>Schedule demo</li></ul>`);
});
await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
const fixtureUrl = `http://127.0.0.1:${fixtureServer.address().port}/checklist`;
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {writeFile} from 'node:fs/promises';
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import(${JSON.stringify(path.join(repoRoot, 'packages/agents/tests/codex-fixture-server.mjs'))});
  await fixtureServer(); process.exit(0);
}
let prompt = ''; for await (const chunk of process.stdin) prompt += chunk;
const setting = name => JSON.parse(process.argv.find(arg => arg.startsWith('mcp_servers.hydra_integrations.' + name + '=')).split('=').slice(1).join('='));
const child = spawn(setting('command'), setting('args'), {stdio: ['pipe', 'pipe', 'inherit']});
const pending = new Map(); let sequence = 0;
createInterface({input: child.stdout}).on('line', line => {const message = JSON.parse(line); pending.get(message.id)?.(message.result); pending.delete(message.id);});
const request = (method, params) => new Promise(resolve => {const id = ++sequence; pending.set(id, resolve); child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\\n');});
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
await request('initialize', {protocolVersion: '2024-11-05'});
const read = await request('tools/call', {name: 'read_tab_layout', arguments: {}});
const opened = await request('tools/call', {name: 'open_in_pane', arguments: {url: ${JSON.stringify(fixtureUrl)}, title: 'Launch checklist'}});
await writeFile(${JSON.stringify(path.join(artifacts, 'agent.json'))}, JSON.stringify({prompt, read: read.content[0].text, opened: opened.content[0].text, error: opened.isError}));
emit({type: 'thread.started', thread_id: 'fixture-thread'});
emit({type: 'item.completed', item: {id: 'tool', type: 'mcp_tool_call', server: 'hydra_integrations', tool: 'open_in_pane', arguments: {url: ${JSON.stringify(fixtureUrl)}}, result: opened, status: 'completed'}});
emit({type: 'item.completed', item: {id: 'answer', type: 'agent_message', text: 'Opened the launch checklist to the right.'}});
emit({type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}});
child.kill();
`);
await chmod(executable, 0o755);
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1300,850', 'about:blank'], {env: {...process.env, HYDRA_CODEX_BIN: executable}, stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log); child.stderr.pipe(log);
let launchError; child.on('error', error => {launchError = error;});
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, shell;
const root = "document.querySelector('webui-browser-app').shadowRoot";
const bars = `${root}.querySelectorAll('.subtab-bar')`;
const evaluate = code => cdp.evaluate(shell, code);
const agent = (route, body) => evaluate(`import('chrome://resources/js/cr.js').then(({sendWithPromise}) => sendWithPromise('hydraAgentRequest', JSON.stringify({path:${JSON.stringify(route)},body:${JSON.stringify(body)}}))).then(JSON.parse)`);
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  await writeFile(path.join(artifacts, `${name}.png`), Buffer.from(data, 'base64'));
}
try {
  const portFile = await until('debugging port', () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = portFile.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true'"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
  const sessionId = crypto.randomUUID(), turnId = crypto.randomUUID();
  const tab = await evaluate(`hydra.workspaces.createTab('chrome://hydra-agent/${sessionId}', 'Agent session')`);
  const created = await agent('/sessions', {id: turnId, sessionId, provider: 'codex', model: 'fixture', folders: [], prompt: 'Open the launch checklist next to us'});
  assert.ok(!created.error, created.error);
  const opened = await until('agent opened a pane to the right', () => evaluate(`hydra.database.snapshot().tabs.find(t => t.url === ${JSON.stringify(fixtureUrl)})`), 30000);
  const result = JSON.parse(await readFile(path.join(artifacts, 'agent.json'), 'utf8'));
  assert.ok(!result.error, result.opened);
  assert.match(result.prompt, /Split panes:[\s\S]*"conversationTabId":"[^"]+"/, 'the turn starts with the layout');
  assert.equal(JSON.parse(result.read).conversationTabId, tab.id);
  assert.equal(opened.parentTabId, tab.id);
  assert.equal(opened.pane, 1);
  assert.equal(JSON.parse(result.opened).pane, 1);
  await until('two panes rendered', () => evaluate(`${bars}.length === 2 && hydra.layout.state().panes.filter(Boolean).length >= 1`));
  assert.equal(await evaluate('hydra.workspaces.state().selectedId'), tab.id, 'the conversation keeps focus');
  await until('page loaded', () => evaluate(`hydra.workspaces.state().native.find(t => t.id === ${JSON.stringify(opened.id)})?.title === 'Launch checklist'`));
  await until('turn finished', async () => (await agent(`/sessions/${sessionId}`)).result.turns.at(-1)?.status === 'completed', 15000);
  // The conversation is a native page (chrome://hydra-agent), not shell DOM.
  const pageUrl = `chrome://hydra-agent/${sessionId}`;
  const pageTarget = await until('conversation page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === pageUrl));
  let page = await cdp.attach(pageTarget.targetId);
  // The tab opened before its session existed; reload the shell so the split
  // restores, and the page so it shows the transcript.
  await cdp.send('Page.reload', {}, shell);
  await until('split restored', () => evaluate(`document.documentElement.dataset.hydraReady === 'true' && ${bars}.length === 2`), 30000);
  await cdp.send('Page.reload', {}, page);
  await until('transcript shown', () => cdp.evaluate(page, "document.documentElement.dataset.hydraReady === 'true' && document.body.innerText.includes('Opened the launch checklist to the right.')"), 30000);
  assert.equal(await evaluate('hydra.workspaces.state().selectedId'), tab.id);
  assert.equal(await evaluate(`!!${root}.querySelector('.agent-app')`), false, 'the shell no longer draws conversations');
  const pageTitle = await cdp.evaluate(page, 'document.title');
  // Only the web pane keeps a navigation bar; the conversation fills its pane up to the tab strip.
  await until('only the web pane has a navigation bar', () => evaluate(`(() => {const columns = [...${root}.querySelectorAll('.pane-bar-column')]; return columns.length === 2 && !columns[0].querySelector('.navigation-bar') && !!columns[1].querySelector('.navigation-bar');})()`));
  const tabStripBottom = await evaluate(`${bars}[0].getBoundingClientRect().bottom`);
  await until('the conversation starts right below the tab strip', async () => Math.abs(await cdp.evaluate(page, 'innerHeight') - (await evaluate('innerHeight') - tabStripBottom)) <= 1);
  await until('the sidebar row follows the page title', () => evaluate(`hydra.database.snapshot().tabs.find(t => t.id === ${JSON.stringify(tab.id)}).title === ${JSON.stringify(pageTitle)}`));

  // Switching away and back keeps the page's document: its scroll position,
  // unsent draft and in-memory state survive.
  await cdp.evaluate(page, `(() => {
    const spacer = document.createElement('div'); spacer.style.height = '3000px'; spacer.id = 'scroll-spacer';
    document.querySelector('.transcript-content').prepend(spacer);
    window.keptMarker = 'still here';
  })()`);
  // Let the conversation finish following its new height before the reader scrolls up.
  await cdp.evaluate(page, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 100))))');
  await until('scrolled', () => cdp.evaluate(page, "(document.querySelector('.agent-host').scrollTop = 1234, document.querySelector('.agent-host').scrollTop === 1234)"));
  await cdp.evaluate(page, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const paneWidth = await cdp.evaluate(page, 'innerWidth');
  await cdp.evaluate(page, "document.querySelector('.composer textarea').focus()");
  await cdp.send('Input.insertText', {text: 'Unsent draft'}, page);
  const other = await evaluate(`hydra.database.snapshot().tabs.find(t => t.url === 'about:blank')?.id || hydra.workspaces.createTab('about:blank', 'Elsewhere').then(row => row.id)`);
  await evaluate(`hydra.workspaces.selectStack(${JSON.stringify(other)})`);
  await until('switched away', () => evaluate(`hydra.workspaces.state().selectedId === ${JSON.stringify(other)}`));
  await evaluate('new Promise(resolve => setTimeout(resolve, 500))');
  await evaluate(`hydra.workspaces.selectStack(${JSON.stringify(tab.id)})`);
  await until('switched back', () => evaluate(`hydra.workspaces.state().selectedId === ${JSON.stringify(tab.id)}`));
  await until('split restored with the conversation', async () => await evaluate(`${bars}.length === 2`) && await cdp.evaluate(page, `innerWidth === ${paneWidth}`));
  const kept = await cdp.evaluate(page, "({marker: window.keptMarker, scroll: document.querySelector('.agent-host').scrollTop, draft: document.querySelector('.composer textarea').value})");
  assert.deepEqual(kept, {marker: 'still here', scroll: 1234, draft: 'Unsent draft'}, 'the conversation page kept its document across tab switches');
  await cdp.evaluate(page, "(document.getElementById('scroll-spacer').remove(), document.querySelector('.agent-host').scrollTop = 0)");

  // The page has its own origin; it follows the window's theme and workspace hue through the worker.
  const pageTheme = () => cdp.evaluate(page, "({theme: document.documentElement.dataset.theme, hue: document.documentElement.style.getPropertyValue('--ds-hue')})");
  const startTheme = (await pageTheme()).theme, nextTheme = startTheme === 'dark' ? 'light' : 'dark';
  await evaluate(`localStorage.setItem('hydra.design.theme', ${JSON.stringify(nextTheme)}); window.dispatchEvent(new StorageEvent('storage', {key: 'hydra.design.theme', storageArea: localStorage}))`);
  await until('page follows theme', async () => (await pageTheme()).theme === nextTheme);
  await evaluate("(() => {const w = hydra.database.snapshot().workspaces.find(w => w.id === hydra.workspaces.state().workspaceId); return hydra.workspaces.updateWorkspace(w.id, {name: w.name, emoji: w.emoji, hue: 315});})()");
  await until('page follows workspace hue', async () => (await pageTheme()).hue === '315');
  await screenshot('agent-page-theme-followed');

  // A second window on a workspace with another hue leaves this page alone.
  const shellTargets = async () => (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser'));
  const firstShells = new Set((await shellTargets()).map(t => t.targetId));
  await cdp.send('Target.createTarget', {url: 'about:blank', newWindow: true});
  const otherShell = await cdp.attach((await until('second window', async () => (await shellTargets()).find(t => !firstShells.has(t.targetId)), 20000)).targetId);
  await until('second window ready', () => cdp.evaluate(otherShell, "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"), 30000);
  await cdp.evaluate(page, `(() => {
    window.seenHues = [];
    new MutationObserver(() => window.seenHues.push(document.documentElement.style.getPropertyValue('--ds-hue'))).observe(document.documentElement, {attributes: true, attributeFilter: ['style']});
  })()`);
  await cdp.evaluate(otherShell, "hydra.workspaces.createWorkspace('Other window')");
  await until('second window uses the default hue', () => cdp.evaluate(otherShell, "document.querySelector('webui-browser-app').style.getPropertyValue('--ds-hue') === '250'"));
  await new Promise(resolve => setTimeout(resolve, 6000));
  assert.deepEqual((await cdp.evaluate(page, 'window.seenHues')).filter(hue => hue !== '315'), [], 'another window recolored the page');
  assert.equal((await pageTheme()).hue, '315');
  await writeFile(path.join(artifacts, 'agent-page-two-windows.png'), Buffer.from((await cdp.send('Page.captureScreenshot', {format: 'png'}, page)).data, 'base64'));
  // Its own window still recolors it, with the other window open.
  const setHue = hue => evaluate(`(() => {const w = hydra.database.snapshot().workspaces.find(w => w.id === hydra.workspaces.state().workspaceId); return hydra.workspaces.updateWorkspace(w.id, {name: w.name, emoji: w.emoji, hue: ${hue}});})()`);
  await setHue(145);
  await until('page follows its own window', async () => (await pageTheme()).hue === '145');
  await screenshot('agent-page-own-window-hue');
  await cdp.evaluate(otherShell, "import('/browser.mojom-webui.js').then(({browserProxyFactory}) => {setTimeout(() => browserProxyFactory.getInstance().handler.close(), 0);})");
  await until('second window closed', async () => (await shellTargets()).length === firstShells.size, 20000);

  // Tabs saved by earlier builds (hydra-agent://, drawn by the shell) reopen as native pages.
  const legacyId = crypto.randomUUID(), legacySession = crypto.randomUUID();
  await evaluate(`hydra.database.client.dispatch('putTabs', [{id: '${legacyId}', workspaceId: hydra.workspaces.state().workspaceId, url: 'hydra-agent://${legacySession}', title: 'Earlier conversation', parentTabId: null, temporary: 1, position: '0000000000099999'}])`);
  await cdp.send('Page.reload', {}, shell);
  await until('legacy tab migrated', () => evaluate(`document.documentElement.dataset.hydraReady === 'true' && hydra.database.snapshot().tabs.find(t => t.id === '${legacyId}')?.url === 'chrome://hydra-agent/${legacySession}'`), 30000);
  await until('split restored after migration', () => evaluate(`${bars}.length === 2`), 30000);
  await evaluate('new Promise(resolve => setTimeout(resolve, 800))');
  await screenshot('agent-opened-right-pane');

  // A lone conversation has no tab strip or navigation bar, so its page fills the window's height.
  await evaluate(`hydra.workspaces.selectStack('${legacyId}')`);
  const loneTarget = await until('lone conversation page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === `chrome://hydra-agent/${legacySession}`), 30000);
  const lone = await cdp.attach(loneTarget.targetId);
  await until('lone conversation fills the window height', async () => !(await evaluate(`!!${root}.querySelector('.navigation-bar, .subtab-bar')`)) && await cdp.evaluate(lone, 'innerHeight') === await evaluate('innerHeight'), 15000);
  await screenshot('agent-tab-alone');
  await evaluate(`${root}.querySelector('.sidebar-toggle').click()`);
  await until('sidebar collapsed', () => evaluate(`document.querySelector('webui-browser-app').hasAttribute('hydra-sidebar-collapsed')`));
  await evaluate('new Promise(resolve => setTimeout(resolve, 400))');
  await screenshot('agent-tab-sidebar-collapsed');
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({status: 'passed', checks: ['turn briefing includes layout', 'read_tab_layout', 'open_in_pane defaults right', 'conversation keeps focus', 'conversation is a native page', 'scroll, draft and document survive tab switches', 'saved hydra-agent:// tabs migrate', 'conversations fill their pane without a navigation bar', 'page follows theme and workspace hue', 'another window does not recolor the page']}, null, 2));
  console.log('PASS agent panes'); console.log('Artifacts:', artifacts);
} catch (error) {
  console.error(error);
  if (cdp && shell) {
    console.error(await evaluate(`({tabs:hydra.database.snapshot().tabs,state:hydra.workspaces.state()})`).catch(String));
    await screenshot('failure').catch(() => {});
  }
  throw error;
} finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); log.end(); events.end(); fixtureServer.close();}
}
