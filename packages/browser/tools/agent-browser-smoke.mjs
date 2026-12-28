// A tab conversation controls web tabs through the real worker, DevTools
// bridge, scoping relay, Playwright MCP and shell. Codex is a deterministic
// fixture: it loads the browser toolset, controls a tab beside it by the ID
// from read_tab_layout, fills a form, then asks for a tab outside its stack,
// which the user approves in the conversation. Every other web tab tool then runs on a
// page with a cross-site frame and a worker, and the relay must not have refused
// any DevTools method those tools need. Popups from uncontrolled pages must keep
// running meanwhile. Requires a native build with the agent
// DevTools socket (agent_devtools.h).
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
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/agent-browser-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const page = (title, body) => `<!doctype html><title>${title}</title><style>body{margin:36px;background:#f6f3ea;color:#2b2a26;font:16px system-ui}label,button{display:block;margin:12px 0}input{font:inherit;padding:6px}</style>${body}`;
const fixtureServer = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  const route = new URL(request.url, 'http://fixture').pathname;
  if (route === '/signup') response.end(page('Waitlist signup', `<h1>Join the waitlist</h1><form onsubmit="event.preventDefault();document.querySelector('#status').textContent='Thanks, '+this.name.value+'!'"><label>Name <input name="name"></label><button>Join</button></form><p id="status" role="status">Not joined yet</p>`));
  else if (route === '/tools') response.end(page('Tool page', `<h1>Tool page</h1><label>City <input name="city"></label><label><input type="checkbox" name="agree"> Agree</label>
<label>Color <select><option>Red</option><option>Blue</option></select></label><button id="hover">Hover me</button><button id="ask">Ask</button>
<div id="source" role="button" aria-label="Card" draggable="true" style="width:120px;padding:12px;background:#ddd">Card</div><div id="target" role="button" aria-label="Bin" style="width:120px;padding:12px;margin:12px 0;background:#bbb">Bin</div>
<ul id="events"></ul><iframe title="Other site" src="http://localhost:${fixtureServer.address().port}/frame" width="400" height="120"></iframe>
<script>const note = text => {document.querySelector('#events').append(Object.assign(document.createElement('li'), {textContent: text}));};
document.querySelector('#hover').onmouseenter = () => note('hovered');
document.querySelector('#ask').onclick = () => note('confirmed ' + confirm('Really?'));
document.querySelector('[name=city]').onkeydown = event => note('key ' + event.key);
document.querySelector('#source').ondragstart = event => event.dataTransfer.setData('text/plain', 'card');
document.querySelector('#target').ondragover = event => event.preventDefault();
document.querySelector('#target').ondrop = event => {event.preventDefault(); note('dropped ' + event.dataTransfer.getData('text/plain'));};
console.log('tool page console'); fetch('/api/data').then(() => note('fetched'));
new Worker(URL.createObjectURL(new Blob(['postMessage("worker ran")']))).onmessage = event => note(event.data);</script>`));
  else if (route === '/frame') response.end(page('Frame', `<button onclick="this.textContent='Frame clicked'">Frame button</button>`));
  else if (route === '/notes') response.end(page('Release notes', '<h1>Release notes</h1><p>Version 2.4 adds offline mode.</p>'));
  else response.end(page('Private inbox', '<h1>Private inbox</h1><p>Not for agents.</p>'));
});
await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${fixtureServer.address().port}`;
const signupUrl = `${origin}/signup`, notesUrl = `${origin}/notes`, privateUrl = `${origin}/private`, toolsUrl = `${origin}/tools`;
const resultFile = path.join(artifacts, 'agent.json'), stateFile = path.join(artifacts, 'fixture-state');
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';
import {writeFile, appendFile, readFile} from 'node:fs/promises';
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
const call = async (name, args = {}) => {await appendFile(${JSON.stringify(resultFile + '.progress')}, name + '\\n'); const result = await request('tools/call', {name, arguments: args}); await appendFile(${JSON.stringify(resultFile + '.progress')}, '  ' + JSON.stringify(result).slice(0, 300) + '\\n'); return {text: (result.content || []).filter(p => p.type === 'text').map(p => p.text).join('\\n'), images: (result.content || []).filter(p => p.type === 'image').length, error: !!result.isError};};
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
const finish = text => {emit({type: 'item.completed', item: {id: 'answer', type: 'agent_message', text}}); emit({type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}}); child.kill();};
await request('initialize', {protocolVersion: '2024-11-05'});
emit({type: 'thread.started', thread_id: 'fixture-thread'});
if (!existsSync(${JSON.stringify(stateFile)})) {
  await writeFile(${JSON.stringify(stateFile)}, 'loaded');
  await call('load_toolset', {name: 'browser'});
  finish('Loading browser tools.');
} else {
  const steps = {prompt};
  // The provider runtime asks before a gated tool reaches Hydra; emulate that here.
  const requestTab = async args => {
    const file = ${JSON.stringify(resultFile)} + '.' + args.tabId + '.decision';
    emit({approval: {id: 'request-' + args.tabId, server: 'hydra_integrations', tool: 'browser_request_tab', args, file}});
    while (!existsSync(file)) await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => setTimeout(resolve, 50));
    return await readFile(file, 'utf8') === 'accept' ? call('browser_request_tab', args) : {declined: true};
  };

  const layout = JSON.parse((await call('read_tab_layout')).text);
  const signup = layout.panes.flatMap(p => p.tabs).find(t => t.url === ${JSON.stringify(signupUrl)});
  steps.control = await call('browser_control_tab', {tabId: signup.id});
  const snapshot = await call('browser_snapshot', {tabId: signup.id});
  steps.snapshot = snapshot.text;
  const ref = label => snapshot.text.split('\\n').find(line => line.includes(label)).match(/\\[ref=([^\\]]+)\\]/)[1];
  steps.type = await call('browser_type', {tabId: signup.id, element: 'Name textbox', target: ref('textbox'), text: 'Ada'});
  steps.click = await call('browser_click', {tabId: signup.id, element: 'Join button', target: ref('button "Join"')});
  steps.after = (await call('browser_snapshot', {tabId: signup.id})).text;
  steps.screenshot = await call('browser_take_screenshot', {tabId: signup.id});
  steps.wait = await call('browser_wait_for', {tabId: signup.id, time: 4});
  const tabs = JSON.parse((await call('browser_list_tabs')).text).tabs;
  steps.tabs = tabs;
  const notes = tabs.find(t => t.url === ${JSON.stringify(notesUrl)}), secret = tabs.find(t => t.url === ${JSON.stringify(privateUrl)});
  steps.uncontrolled = await call('browser_snapshot', {tabId: secret.id});
  steps.notesDirect = await call('browser_control_tab', {tabId: notes.id});
  steps.notesControl = await requestTab({tabId: notes.id, title: notes.title, url: notes.url});
  steps.notes = (await call('browser_snapshot', {tabId: notes.id})).text;
  // The remaining web tab tools, on a page with a cross-site frame and a worker.
  const tools = steps.tools = {}, tabId = signup.id;
  const find = (text, label) => {const line = text.split('\\n').find(line => line.includes(label)); if (!line) throw new Error('No ' + label + ' in ' + text); return line.match(/\\[ref=([^\\]]+)\\]/)[1];};
  tools.chrome = await call('browser_navigate', {tabId, url: 'chrome://settings/'});
  tools.navigate = await call('browser_navigate', {tabId, url: ${JSON.stringify(toolsUrl)}});
  tools.wait = await call('browser_wait_for', {tabId, text: 'worker ran'});
  const view = (await call('browser_snapshot', {tabId})).text;
  tools.fill = await call('browser_fill_form', {tabId, fields: [{target: find(view, 'textbox "City"'), name: 'City', type: 'textbox', value: 'Paris'}, {target: find(view, 'checkbox "Agree"'), name: 'Agree', type: 'checkbox', value: 'true'}]});
  tools.slowly = await call('browser_type', {tabId, target: find(view, 'textbox "City"'), text: 'Rome', slowly: true});
  tools.key = await call('browser_press_key', {tabId, key: 'ArrowLeft'});
  tools.select = await call('browser_select_option', {tabId, target: find(view, 'combobox "Color"'), values: ['Blue']});
  tools.hover = await call('browser_hover', {tabId, target: find(view, 'button "Hover me"')});
  tools.drag = await call('browser_drag', {tabId, startTarget: find(view, 'button "Card"'), endTarget: find(view, 'button "Bin"')});
  tools.frame = await call('browser_click', {tabId, target: find(view, 'button "Frame button"')});
  tools.ask = await call('browser_click', {tabId, target: find(view, 'button "Ask"')});
  tools.dialog = await call('browser_handle_dialog', {tabId, accept: true});
  tools.find = await call('browser_find', {tabId, text: 'confirmed'});
  tools.console = await call('browser_console_messages', {tabId, level: 'info'});
  tools.network = await call('browser_network_requests', {tabId, static: true});
  tools.element = await call('browser_take_screenshot', {tabId, target: find(view, 'button "Card"'), scale: 'css'});
  tools.fullPage = await call('browser_take_screenshot', {tabId, fullPage: true, scale: 'device'});
  tools.final = await call('browser_snapshot', {tabId});
  tools.back = await call('browser_navigate_back', {tabId});
  tools.returned = await call('browser_snapshot', {tabId});
  await writeFile(${JSON.stringify(resultFile)}, JSON.stringify(steps));
  emit({type: 'item.completed', item: {id: 'tool', type: 'mcp_tool_call', server: 'hydra_integrations', tool: 'browser_click', arguments: {tabId: signup.id}, result: steps.click, status: 'completed'}});
  finish('Joined the waitlist as Ada and read the release notes.');
}
`);
await chmod(executable, 0o755);
const log = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1400,860', 'about:blank'], {env: {...process.env, HYDRA_CODEX_BIN: executable}, stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log); child.stderr.pipe(log);
let launchError; child.on('error', error => {launchError = error;});
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, shell, sessionId;
const root = "document.querySelector('webui-browser-app').shadowRoot";
const evaluate = code => cdp.evaluate(shell, code);
const agent = (route, body) => evaluate(`import('chrome://resources/js/cr.js').then(({sendWithPromise}) => sendWithPromise('hydraAgentRequest', JSON.stringify({path:${JSON.stringify(route)},body:${JSON.stringify(body)}}))).then(JSON.parse)`);
const controlled = async () => (await agent('/browser-control/state', {})).result.tabs;
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  await writeFile(path.join(artifacts, `${name}.png`), Buffer.from(data, 'base64'));
  console.log(path.join(artifacts, `${name}.png`));
}
async function click(expression) {
  const point = await evaluate(`(() => {const element = ${expression}; if (!element) throw new Error('Control not found'); const r = element.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};})()`);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point}, shell);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...point}, shell);
}
// The approval card lives in the conversation's own page, not the shell.
async function approvalCard() {
  const target = await until('conversation page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.startsWith(`chrome://hydra-agent/${sessionId}`)));
  const page = await cdp.attach(target.targetId);
  await cdp.send('Page.reload', {}, page); // It opened before this harness created the session.
  await until('approval in the conversation', () => cdp.evaluate(page, "!!document.querySelector('.approval-group [data-action=approve]:not(:disabled)')"), 60000);
  assert.equal(await evaluate(`!!${root}.querySelector('dialog.ds-dialog[open] .agent-permission')`), false, 'no separate dialog');
  return {text: await cdp.evaluate(page, "document.querySelector('.approval-group').innerText"),
    decide: action => cdp.evaluate(page, `document.querySelector('.approval-group [data-action=${action}]').click()`)};
}
try {
  const portFile = await until('debugging port', () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = portFile.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true'"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
  // Two ordinary sidebar tabs the agent may only use with permission, then a
  // conversation with the signup page beside it in its own stack.
  await evaluate(`hydra.workspaces.createTab(${JSON.stringify(privateUrl)}, 'Private inbox')`);
  await evaluate(`hydra.workspaces.createTab(${JSON.stringify(notesUrl)}, 'Release notes')`);
  sessionId = crypto.randomUUID(); const turnId = crypto.randomUUID();
  const tab = await evaluate(`hydra.workspaces.createTab('chrome://hydra-agent/${sessionId}', 'Agent session')`);
  const signup = await evaluate(`hydra.workspaces.openInPane(${JSON.stringify(signupUrl)}, 'Waitlist signup', ${JSON.stringify(tab.id)}, 'right')`);
  await until('signup loaded', () => evaluate(`hydra.workspaces.state().native.find(t => t.id === ${JSON.stringify(signup.id)})?.title === 'Waitlist signup'`), 30000);
  const created = await agent('/sessions', {id: turnId, sessionId, provider: 'codex', model: 'fixture', folders: [], prompt: 'Sign me up for the waitlist as Ada, then read the release notes tab'});
  assert.ok(!created.error, created.error);

  await until('agent is operating the signup tab', async () => (await controlled()).some(row => row.tabId === signup.id && row.acting), 60000);
  await until('toolbar shows control', () => evaluate(`!!${root}.querySelector('.navigation-bar.agent-controlled .agent-control-pill.acting')`));
  await screenshot('agent-acting-in-pane');
  const approval = await approvalCard();
  assert.match(approval.text, /Let the agent control this tab\?[\s\S]*Release notes/); assert.ok(approval.text.includes(notesUrl));
  await screenshot('tab-approval');
  await approval.decide('approve');
  await until('turn finished', async () => (await agent(`/sessions/${sessionId}`)).result.turns.at(-1)?.status === 'completed', 90000);

  const result = JSON.parse(await readFile(resultFile, 'utf8'));
  assert.ok(!result.control.error, result.control.text);
  assert.match(result.prompt, /browser/, 'the resumed turn has the browser toolset');
  assert.match(result.snapshot, /textbox "Name"/);
  assert.ok(!result.type.error && !result.click.error, result.type.text + result.click.text);
  assert.match(result.after, /Thanks, Ada!/);
  assert.equal(result.screenshot.images, 1, 'screenshots return an image');
  assert.doesNotMatch(result.snapshot, /### (Open tabs|Ran Playwright code)/);
  assert.ok(result.tabs.find(t => t.url === signupUrl).inStack && !result.tabs.find(t => t.url === notesUrl).inStack);
  assert.ok(result.uncontrolled.error && /do not control/.test(result.uncontrolled.text), 'tabs without a grant are refused');
  assert.ok(result.notesDirect.error && /browser_request_tab/.test(result.notesDirect.text), 'tabs elsewhere cannot skip approval');
  assert.ok(!result.notesControl.error, result.notesControl.text);
  assert.match(result.notes, /offline mode/);
  const {chrome, ...tools} = result.tools;
  assert.ok(chrome.error && /only navigate tabs to web pages/.test(chrome.text), 'chrome:// navigation is refused');
  for (const [name, step] of Object.entries(tools)) assert.ok(!step.error, `${name}: ${step.text}`);
  for (const event of ['key R', 'key ArrowLeft', 'hovered', 'dropped card', 'confirmed true', 'Frame clicked', 'worker ran', 'fetched']) assert.ok(tools.final.text.includes(event), `${event} in ${tools.final.text}`);
  assert.match(tools.final.text, /checkbox "Agree" \[checked\]/);
  assert.match(tools.final.text, /option "Blue" \[selected\]/);
  assert.match(tools.find.text, /confirmed true/);
  assert.match(tools.console.text, /tool page console/);
  assert.match(tools.network.text, /\/api\/data/);
  assert.equal(tools.element.images + tools.fullPage.images, 2);
  assert.match(tools.returned.text, /Join the waitlist/, 'back returns to the previous page');
  const refused = [...new Set((await readFile(path.join(artifacts, 'browser.log'), 'utf8')).split('\n').filter(line => line.includes('relay refused')))];
  assert.deepEqual(refused, [], 'the relay allows every DevTools method the browser tools need');
  const state = await controlled();
  assert.deepEqual(state.map(row => row.tabId).sort(), [signup.id, result.tabs.find(t => t.url === notesUrl).id].sort());

  // Idle control: the sidebar marks the notes tab, the pane toolbar the signup tab.
  await until('sidebar marks controlled tabs', () => evaluate(`${root}.querySelectorAll('.tab-agent-control').length >= 1`));
  await evaluate('new Promise(resolve => setTimeout(resolve, 500))');
  await screenshot('controlled-idle');
  await click(`${root}.querySelector('.agent-control-stop')`);
  await until('stop released the signup tab', async () => !(await controlled()).some(row => row.tabId === signup.id));
  await until('toolbar cleared', () => evaluate(`!${root}.querySelector('.navigation-bar.agent-controlled')`));
  await screenshot('after-stop');

  // The agent still controls the notes tab. Meanwhile, a page it does not control opens a
  // popup (as sign-in flows do). Chromium pauses that popup, and every page in
  // its renderer, until the relay resumes it. Timers stop while a page is paused.
  const pageAt = url => until(url, async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === url));
  const responsive = async (label, session) => {
    const ran = await Promise.race([cdp.evaluate(session, 'new Promise(resolve => setTimeout(() => resolve(true), 50))').catch(() => false), new Promise(resolve => setTimeout(resolve, 5000, false))]);
    assert.ok(ran, `${label} is not paused`);
  };
  const before = await controlled();
  assert.equal(before.length, 1);
  const opener = await cdp.attach((await pageAt(privateUrl)).targetId);
  const popupUrl = `${privateUrl}?popup`, siblingUrl = `${privateUrl}?sibling`, popups = new Set();
  // Several popups, since resuming races with the renderer pausing.
  for (let index = 0; index < 5; index++) {
    const url = popupUrl + index;
    await cdp.evaluate(opener, `void setTimeout(() => window.open(${JSON.stringify(url)}, 'signin${index}', 'width=480,height=640'))`, true);
    const popup = await until('popup', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.openerId && !popups.has(t.targetId)));
    popups.add(popup.targetId);
    await responsive('the page that opened a popup', opener);
    assert.equal((await pageAt(url)).targetId, popup.targetId);
    await responsive('the popup', await cdp.attach(popup.targetId));
  }
  await evaluate(`hydra.workspaces.createTab(${JSON.stringify(siblingUrl)}, 'Same site')`);
  await responsive('a new tab on the same site', await cdp.attach((await pageAt(siblingUrl)).targetId));
  assert.deepEqual((await controlled()).map(row => row.tabId).sort(), before.map(row => row.tabId).sort(), 'the agent gains no control of the popup');
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({status: 'passed', checks: ['browser toolset loads', 'stack tab controlled by layout ID without a prompt',
    'snapshot/type/click/screenshot on a Hydra tab', 'other tabs need the user’s permission', 'uncontrolled tabs refused', 'every other web tab tool works, including in cross-site frames', 'no DevTools method the tools need is refused', 'popups from uncontrolled pages are not paused', 'toolbar and sidebar indicators', 'Stop revokes control']}, null, 2));
  console.log('PASS agent browser'); console.log('Artifacts:', artifacts);
} catch (error) {
  console.error(error);
  if (cdp && shell) {
    console.error(await agent('/browser-control/state', {}).catch(String));
    if (sessionId) console.error(JSON.stringify((await agent(`/sessions/${sessionId}`).catch(String))?.result?.turns, null, 1)?.slice(0, 3000));
    await readFile(resultFile, 'utf8').then(text => console.error(text.slice(0, 4000)), () => {});
    await screenshot('failure').catch(() => {});
  }
  process.exitCode = 1;
} finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); log.end(); events.end(); fixtureServer.close();}
}
