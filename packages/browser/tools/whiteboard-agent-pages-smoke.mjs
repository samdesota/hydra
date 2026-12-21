// A whiteboard conversation reads the live page in a browser card, then controls
// the card (its ID is the tab ID) without approval, through the real worker,
// DevTools bridge, Playwright MCP and shell. A card on another board needs the
// user's permission. Codex is a deterministic fixture. Requires a native build
// with the agent DevTools socket (agent_devtools.h).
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
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/whiteboard-agent-pages-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const page = (title, body) => `<!doctype html><title>${title}</title><style>body{margin:36px;background:#f6f3ea;color:#2b2a26;font:16px system-ui}label,button{display:block;margin:12px 0}input{font:inherit;padding:6px}</style>${body}`;
const fixtureServer = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  const route = new URL(request.url, 'http://fixture').pathname;
  if (route === '/signup') response.end(page('Waitlist signup', `<h1>Join the waitlist</h1><form onsubmit="event.preventDefault();document.querySelector('#status').textContent='Thanks, '+this.name.value+'!'"><label>Name <input name="name"></label><button>Join</button></form><p id="status" role="status">Not joined yet</p>`));
  else if (route === '/notes') response.end(page('Release notes', '<h1>Release notes</h1><p>Version 2.4 adds offline mode.</p>'));
  else response.end(page('Private inbox', '<h1>Private inbox</h1><p>Not for agents.</p>'));
});
await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${fixtureServer.address().port}`;
const signupUrl = `${origin}/signup`, notesUrl = `${origin}/notes`, privateUrl = `${origin}/private`;
const boardId = crypto.randomUUID(), otherBoardId = crypto.randomUUID(), conversationId = crypto.randomUUID();
const signupId = crypto.randomUUID(), notesId = crypto.randomUUID(), privateId = crypto.randomUUID();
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
const start = server => {
  const setting = name => JSON.parse(process.argv.find(arg => arg.startsWith('mcp_servers.' + server + '.' + name + '=')).split('=').slice(1).join('='));
  const child = spawn(setting('command'), setting('args'), {stdio: ['pipe', 'pipe', 'inherit']});
  const pending = new Map(); let sequence = 0;
  createInterface({input: child.stdout}).on('line', line => {const message = JSON.parse(line); pending.get(message.id)?.(message.result); pending.delete(message.id);});
  return {child, request: (method, params) => new Promise(resolve => {const id = ++sequence; pending.set(id, resolve); child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\\n');})};
};
const board = start('hydra_whiteboard'), integrations = start('hydra_integrations');
const call = async (name, args = {}) => {await appendFile(${JSON.stringify(resultFile + '.progress')}, name + '\\n'); const result = await (name.includes('whiteboard') ? board : integrations).request('tools/call', {name, arguments: args}); await appendFile(${JSON.stringify(resultFile + '.progress')}, '  ' + JSON.stringify(result).slice(0, 300) + '\\n'); return {text: (result.content || []).filter(p => p.type === 'text').map(p => p.text).join('\\n'), images: (result.content || []).filter(p => p.type === 'image').length, error: !!result.isError};};
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
const finish = text => {emit({type: 'item.completed', item: {id: 'answer', type: 'agent_message', text}}); emit({type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}}); board.child.kill(); integrations.child.kill();};
for (const server of [board, integrations]) await server.request('initialize', {protocolVersion: '2024-11-05'});
emit({type: 'thread.started', thread_id: 'fixture-thread'});
if (!existsSync(${JSON.stringify(stateFile)})) {
  await writeFile(${JSON.stringify(stateFile)}, 'loaded');
  await call('load_toolset', {name: 'browser'});
  finish('Loading browser tools.');
} else {
  const steps = {prompt}, signup = ${JSON.stringify(signupId)};
  // The provider runtime asks before a gated tool reaches Hydra; emulate that here.
  const requestTab = async args => {
    const file = ${JSON.stringify(resultFile)} + '.' + args.tabId + '.decision';
    emit({approval: {id: 'request-' + args.tabId, server: 'hydra_integrations', tool: 'browser_request_tab', args, file}});
    while (!existsSync(file)) await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => setTimeout(resolve, 50));
    return await readFile(file, 'utf8') === 'accept' ? call('browser_request_tab', args) : {declined: true};
  };

  steps.unloaded = await call('read_whiteboard_browser_page', {id: ${JSON.stringify(notesId)}});
  steps.notesControl = await call('browser_control_tab', {tabId: ${JSON.stringify(notesId)}});
  steps.notes = await call('read_whiteboard_browser_page', {id: ${JSON.stringify(notesId)}});
  steps.notesScreenshot = await call('browser_take_screenshot', {tabId: ${JSON.stringify(notesId)}});
  await call('browser_wait_for', {tabId: ${JSON.stringify(notesId)}, time: 3});
  steps.read = await call('read_whiteboard_browser_page', {id: signup});
  steps.foreignRead = await call('read_whiteboard_browser_page', {id: ${JSON.stringify(privateId)}});
  steps.tabs = JSON.parse((await call('browser_list_tabs')).text).tabs;
  steps.control = await call('browser_control_tab', {tabId: signup});
  const snapshot = await call('browser_snapshot', {tabId: signup});
  steps.snapshot = snapshot.text;
  const ref = label => snapshot.text.split('\\n').find(line => line.includes(label)).match(/\\[ref=([^\\]]+)\\]/)[1];
  steps.type = await call('browser_type', {tabId: signup, element: 'Name textbox', target: ref('textbox'), text: 'Ada'});
  steps.click = await call('browser_click', {tabId: signup, element: 'Join button', target: ref('button "Join"')});
  steps.after = await call('read_whiteboard_browser_page', {id: signup});
  steps.screenshot = await call('browser_take_screenshot', {tabId: signup});
  steps.wait = await call('browser_wait_for', {tabId: signup, time: 4});
  steps.foreignDirect = await call('browser_control_tab', {tabId: ${JSON.stringify(privateId)}});
  steps.foreignControl = await requestTab({tabId: ${JSON.stringify(privateId)}, title: '127.0.0.1', url: ${JSON.stringify(privateUrl)}});
  await writeFile(${JSON.stringify(resultFile)}, JSON.stringify(steps));
  emit({type: 'item.completed', item: {id: 'tool', type: 'mcp_tool_call', server: 'hydra_integrations', tool: 'browser_click', arguments: {tabId: signup}, result: steps.click, status: 'completed'}});
  finish('Joined the waitlist as Ada from the browser card.');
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
  // One board holds the conversation and two browser cards; another holds a card
  // the agent may only control with permission.
  sessionId = crypto.randomUUID(); const turnId = crypto.randomUUID();
  const card = (id, kind, x, width, content, extra = {}) => ({id, kind, x, y: 60, width, height: 560, content, ...extra});
  const boards = [[otherBoardId, 'Elsewhere', [card(privateId, 'browser', 40, 480, privateUrl)]],
    [boardId, 'Launch', [card(conversationId, 'conversation', 20, 380, 'Waitlist', {sessionId}), card(signupId, 'browser', 420, 380, signupUrl)]]];
  await evaluate(`(async () => {for (const [id, title, cards] of ${JSON.stringify(boards)}) {
    await hydra.whiteboards.client.dispatch('change', {type: 'create', id});
    await hydra.whiteboards.client.dispatch('change', {type: 'rename', id, title});
    for (const card of cards) await hydra.whiteboards.client.dispatch('change', {type: 'putCard', id, card});
    await hydra.workspaces.createTab('hydra-whiteboard://' + id, title);
  }})()`);
  const select = id => evaluate(`hydra.workspaces.selectTab(hydra.database.snapshot().tabs.find(t => t.url === 'hydra-whiteboard://${id}').id)`);
  const pageAt = async url => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === url);
  await until('card loaded', async () => (await pageAt(signupUrl))?.title === 'Waitlist signup', 30000);
  // Add a card while its board is not shown: its page stays unloaded until the agent controls it.
  await select(otherBoardId);
  await until('board hidden', () => evaluate(`!${root}.querySelector('[data-card-id="${signupId}"]')`));
  await evaluate(`hydra.whiteboards.client.dispatch('change', {type: 'putCard', id: ${JSON.stringify(boardId)}, card: ${JSON.stringify(card(notesId, 'browser', 820, 240, notesUrl))}})`);
  assert.equal(await pageAt(notesUrl), undefined);
  const created = await agent('/sessions', {id: turnId, sessionId, provider: 'codex', model: 'fixture', folders: [], prompt: 'Sign me up for the waitlist as Ada using the page beside you', whiteboard: {boardId, cardId: conversationId}});
  assert.ok(!created.error, created.error);

  await until('unloaded card controlled', async () => (await controlled()).some(row => row.tabId === notesId), 60000);
  await select(boardId);
  await until('agent is operating the card', async () => (await controlled()).some(row => row.tabId === signupId && row.acting), 60000);
  const pill = `[data-card-id="${signupId}"] .agent-control-pill`;
  await until('card toolbar shows control', () => evaluate(`!!${root}.querySelector(${JSON.stringify(pill + '.acting')})`));
  assert.equal(await evaluate(`!!${root}.querySelector('dialog.ds-dialog[open] .agent-permission')`), false, 'cards on the same board need no prompt');
  await screenshot('agent-acting-in-card');
  const approval = await approvalCard();
  assert.ok(approval.text.includes(privateUrl), approval.text);
  await screenshot('tab-approval');
  await approval.decide('decline');
  await until('turn finished', async () => (await agent(`/sessions/${sessionId}`)).result.turns.at(-1)?.status === 'completed', 30000);

  const result = JSON.parse(await readFile(resultFile, 'utf8')), json = step => {assert.ok(!step.error, step.text); return JSON.parse(step.text);};
  const read = json(result.read);
  assert.deepEqual([read.url, read.title, read.loaded, read.nextOffset], [signupUrl, 'Waitlist signup', true, null]);
  assert.match(read.content, /Join the waitlist[\s\S]*Not joined yet/);
  assert.deepEqual([json(result.unloaded).loaded, json(result.unloaded).url], [false, notesUrl]);
  assert.ok(result.foreignRead.error && /not found/i.test(result.foreignRead.text), 'pages on other boards cannot be read');
  assert.deepEqual(result.tabs.filter(t => t.kind === 'whiteboard-card').map(t => [t.id, t.inStack]).sort(), [[signupId, true], [notesId, true]].sort());
  json(result.control);
  assert.match(result.snapshot, /textbox "Name"/);
  assert.ok(!result.type.error && !result.click.error, result.type.text + result.click.text);
  assert.match(json(result.after).content, /Thanks, Ada!/);
  assert.ok(!result.screenshot.error, result.screenshot.text); assert.equal(result.screenshot.images, 1, 'screenshots return an image');
  json(result.notesControl);
  assert.match(json(result.notes).content, /offline mode/);
  assert.ok(!result.notesScreenshot.error, result.notesScreenshot.text); assert.equal(result.notesScreenshot.images, 1, 'a page loaded off screen can be captured');
  assert.ok(result.foreignDirect.error && /browser_request_tab/.test(result.foreignDirect.text), 'cards on other boards cannot skip approval');
  assert.deepEqual(result.foreignControl, {declined: true});
  assert.deepEqual((await controlled()).map(row => row.tabId).sort(), [signupId, notesId].sort());

  await evaluate('new Promise(resolve => setTimeout(resolve, 500))');
  await screenshot('controlled-idle');
  await click(`${root}.querySelector(${JSON.stringify(pill + ' .agent-control-stop')})`);
  await until('Stop released the card', async () => !(await controlled()).some(row => row.tabId === signupId));
  await until('card toolbar cleared', () => evaluate(`!${root}.querySelector(${JSON.stringify(pill)})`));
  await screenshot('after-stop');
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({status: 'passed', checks: ['page text read without control', 'unloaded page reported',
    'other boards’ pages cannot be read', 'same-board card controlled without a prompt', 'type/click/screenshot in a card', 'unloaded card loads when controlled',
    'other boards’ cards need permission', 'card toolbar shows control and Stop revokes it']}, null, 2));
  console.log('PASS whiteboard agent pages'); console.log('Artifacts:', artifacts);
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
