// A tab conversation operates Hydra app tabs and queries the running app's
// server. Codex is a deterministic fixture driving the real worker, shell and
// app service: it loads the browser and apps toolsets, controls the app tab
// beside it (snapshot, navigate, type, click, screenshot, console), reads the
// saved note back from the app's database with apps_eval, then controls an app
// tab that has never been shown (the user allows it), which starts off screen.
// The app is installed as a legacy package, as Hydra published apps before
// bootstraps were versioned: its own pre-versioning bootstrap and no
// runtime.json. Every action working proves it is upgraded on launch.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile, chmod} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import {buildApp, buildBootstrap} from '../../app-kit/tools/build.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/agent-app-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const {output: bundle} = await buildApp(path.join(repoRoot, 'packages/app-kit/starter'));
// The last bootstrap before versioning, compiled from its commit's app kit.
const LEGACY_COMMIT = '23ad820';
const legacyKit = path.join(artifacts, 'legacy-kit');
await mkdir(legacyKit);
execFileSync('sh', ['-c', `git archive ${LEGACY_COMMIT} packages/app-kit/src packages/app-kit/ui | tar -x -C ${JSON.stringify(legacyKit)} --strip-components=2`], {cwd: repoRoot});
await buildBootstrap(legacyKit, path.join(bundle, 'bootstrap.js'));
await rm(path.join(bundle, 'runtime.json'));
assert.doesNotMatch(await readFile(path.join(bundle, 'bootstrap.js'), 'utf8'), /data-hydra-ref/, 'the package carries the old bootstrap');
const resultFile = path.join(artifacts, 'agent.json'), stateFile = path.join(artifacts, 'fixture-state'), imageDirectory = path.join(artifacts, 'agent-images');
await mkdir(imageDirectory);
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {readFileSync, existsSync} from 'node:fs';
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
let images = 0;
const call = async (name, args = {}) => {
  await appendFile(${JSON.stringify(resultFile + '.progress')}, name + ' ' + JSON.stringify(args).slice(0, 200) + '\\n');
  const result = await request('tools/call', {name, arguments: args});
  await appendFile(${JSON.stringify(resultFile + '.progress')}, '  ' + JSON.stringify(result).slice(0, 400) + '\\n');
  const parts = result.content || [];
  for (const part of parts.filter(p => p.type === 'image')) await writeFile(${JSON.stringify(imageDirectory)} + '/' + (++images) + '-' + name + '.' + (part.mimeType.split('/')[1] || 'png'), Buffer.from(part.data, 'base64'));
  return {text: parts.filter(p => p.type === 'text').map(p => p.text).join('\\n'), images: parts.filter(p => p.type === 'image').length, error: !!result.isError};
};
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
const finish = text => {emit({type: 'item.completed', item: {id: 'answer', type: 'agent_message', text}}); emit({type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}}); child.kill();};
await request('initialize', {protocolVersion: '2024-11-05'});
emit({type: 'thread.started', thread_id: 'fixture-thread'});
const stage = existsSync(${JSON.stringify(stateFile)}) ? readFileSync(${JSON.stringify(stateFile)}, 'utf8') : '';
if (stage === '') {
  await writeFile(${JSON.stringify(stateFile)}, 'browser');
  await call('load_toolset', {name: 'browser'});
  finish('Loading browser tools.');
} else if (stage === 'browser') {
  await writeFile(${JSON.stringify(stateFile)}, 'apps');
  await call('load_toolset', {name: 'apps'});
  finish('Loading app tools.');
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

  const ref = (text, label) => text.split('\\n').find(line => line.includes(label))?.match(/\\[ref=([^\\]]+)\\]/)?.[1];
  const layout = JSON.parse((await call('read_tab_layout')).text);
  const app = layout.panes.flatMap(p => p.tabs).find(t => t.url.startsWith('hydra-app://'));
  steps.control = await call('browser_control_tab', {tabId: app.id});
  const installationId = JSON.parse(steps.control.text).installationId;
  steps.first = (await call('browser_snapshot', {tabId: app.id})).text;
  steps.navigate = await call('browser_navigate', {tabId: app.id, url: '/new'});
  steps.type = await call('browser_type', {tabId: app.id, element: 'Title', target: ref(steps.navigate.text, 'textbox "Title"'), text: 'Agent wrote this'});
  steps.body = await call('browser_type', {tabId: app.id, element: 'Note', target: ref(steps.navigate.text, 'textbox "Note"'), text: 'Saved through the app UI'});
  steps.click = await call('browser_click', {tabId: app.id, element: 'Save', target: ref(steps.navigate.text, 'button "Save"')});
  steps.wait = await call('browser_wait_for', {tabId: app.id, text: 'Saved', time: 10});
  steps.after = (await call('browser_snapshot', {tabId: app.id})).text;
  steps.screenshot = await call('browser_take_screenshot', {tabId: app.id, type: 'png'});
  steps.console = await call('browser_console_messages', {tabId: app.id, level: 'info'});
  steps.eval = await call('apps_eval', {installationId, code: "const notes = await db.fetch(hydb.query(tables.notes).many());\\nconsole.log('notes', notes.length);\\nreturn notes.map(note => ({title: note.title, body: note.body}));"});
  steps.stats = await call('apps_eval', {installationId, code: "call('noteStats', {})"});
  const tabs = JSON.parse((await call('browser_list_tabs')).text).tabs;
  steps.tabs = tabs;
  const hidden = tabs.find(t => t.kind === 'app' && t.id !== app.id);
  steps.hiddenControl = await requestTab({tabId: hidden.id, title: hidden.title, url: hidden.url});
  steps.hiddenSnapshot = (await call('browser_snapshot', {tabId: hidden.id})).text;
  steps.hiddenScreenshot = await call('browser_take_screenshot', {tabId: hidden.id, type: 'png'});
  await writeFile(${JSON.stringify(resultFile)}, JSON.stringify(steps));
  finish('Saved a note in the app and read it back from its database.');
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
  const installed = await evaluate(`hydra.apps.request({type: 'install', consent: true, directory: ${JSON.stringify(bundle)}})`);
  const appLink = `hydra-app://${installed.id}`;
  // A conversation with the app open beside it, and a second app tab saved in
  // the sidebar that has never been shown (so its app has never started).
  sessionId = crypto.randomUUID(); const turnId = crypto.randomUUID();
  const tab = await evaluate(`hydra.workspaces.createTab('chrome://hydra-agent/${sessionId}', 'Agent session')`);
  await evaluate(`hydra.workspaces.openInPane(${JSON.stringify(appLink)}, 'Notebook', ${JSON.stringify(tab.id)}, 'right')`);
  await evaluate(`(async () => {const state = hydra.database.snapshot(); await hydra.database.client.dispatch('putTabs', [{id: crypto.randomUUID(), workspaceId: state.tabs[0].workspaceId, url: ${JSON.stringify(appLink + '/files')}, title: 'Notebook files', parentTabId: null, temporary: 0, position: state.tabs.map(row => row.position).sort().at(-1) + 'z'}]);})()`);
  await until('app beside the conversation', () => evaluate(`!!${root}.querySelector('.app-host .app-view iframe')`), 30000);
  const created = await agent('/sessions', {id: turnId, sessionId, provider: 'codex', model: 'fixture', folders: [], prompt: 'Add a note in the notebook app, then check it was saved'});
  assert.ok(!created.error, created.error);

  await until('agent is operating the app tab', async () => (await controlled()).some(row => row.acting), 90000);
  await until('app toolbar shows control', () => evaluate(`!!${root}.querySelector('.app-agent-control .agent-control-pill')`), 30000);
  await screenshot('agent-acting-in-app');
  // Scripting the app's server runs code as the user, so Hydra asks once first.
  const conversationTarget = await until('conversation page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.startsWith(`chrome://hydra-agent/${sessionId}`)));
  const conversation = await cdp.attach(conversationTarget.targetId);
  await cdp.send('Page.reload', {}, conversation);
  await until('app code approval', () => cdp.evaluate(conversation, "!!document.querySelector('.approval-request input')"), 60000);
  await cdp.evaluate(conversation, "document.querySelector('.approval-request input').click()");
  await until('decision chosen', () => cdp.evaluate(conversation, "!document.querySelector('.approval-request .primary').disabled"));
  await cdp.evaluate(conversation, "document.querySelector('.approval-request .primary').click()");
  const approval = await approvalCard();
  assert.match(approval.text, /Notebook files/);
  await screenshot('app-tab-approval');
  await approval.decide('approve');
  await until('turn finished', async () => (await agent(`/sessions/${sessionId}`)).result.turns.at(-1)?.status === 'completed', 60000);

  const result = JSON.parse(await readFile(resultFile, 'utf8'));
  assert.ok(!result.control.error, result.control.text);
  assert.match(result.prompt, /browser/); assert.match(result.prompt, /apps_eval/, 'the apps toolset tells agents to query live data');
  assert.match(result.first, /### Page/); assert.match(result.first, /\[ref=e\d+\]/);
  // One outline, each control once: the notebook's screens stay small.
  for (const text of [result.first, result.navigate.text, result.after]) assert.ok(text.length < 1500, text);
  assert.equal(result.after.match(/Agent wrote this/g)?.length, 1, 'the note title appears once, as the title field');
  assert.doesNotMatch(result.type.text, /### Page/, 'actions return a short result');
  for (const step of ['navigate', 'type', 'body', 'click', 'wait']) assert.ok(!result[step].error, `${step}: ${result[step].text}`);
  assert.match(result.navigate.text, /Route: \/new/);
  assert.match(result.after, /textbox "Title" \[ref=e\d+\] value="Agent wrote this"/);
  assert.match(result.after, /Route: \/notes\/[0-9a-f-]{36}/, 'snapshots report the app’s current route, not the host’s debounced copy');
  assert.equal(result.screenshot.images, 1, 'screenshots return an image'); assert.doesNotMatch(result.screenshot.text, /not on screen/);
  assert.ok(!result.console.error, result.console.text);
  assert.ok(!result.eval.error, result.eval.text);
  const evaluated = JSON.parse(result.eval.text);
  assert.deepEqual(JSON.parse(evaluated.result), [{title: 'Agent wrote this', body: 'Saved through the app UI'}]);
  assert.deepEqual(evaluated.console, ['notes 1']);
  assert.deepEqual(JSON.parse(JSON.parse(result.stats.text).result), {notes: 1, words: 8});
  assert.ok(result.tabs.some(row => row.kind === 'app' && row.inStack), JSON.stringify(result.tabs));
  assert.ok(!result.hiddenControl.error, result.hiddenControl.text);
  assert.match(result.hiddenSnapshot, /Route: \/files/); assert.match(result.hiddenSnapshot, /Add a file/);
  console.log('Snapshot sizes (chars):', {list: result.first.length, editor: result.navigate.text.length, saved: result.after.length, files: result.hiddenSnapshot.length});
  assert.equal(result.hiddenScreenshot.images, 1); assert.match(result.hiddenScreenshot.text, /not on screen/);
  const state = await controlled();
  assert.equal(state.length, 2);
  // The legacy package was stamped on launch and the app's log says so.
  const packages = path.join(profile, 'Default/Agents/apps/packages');
  const stamped = await Promise.all((await readdir(packages)).map(revision => readFile(path.join(packages, revision, 'runtime.json'), 'utf8').then(JSON.parse, () => undefined)));
  assert.deepEqual(stamped.filter(Boolean).map(runtime => runtime.contract), [1], JSON.stringify(stamped));
  assert.match(result.console.text, /published before Hydra versioned its app bootstrap/, 'the upgrade is noted in the app’s frontend log');

  // Stop in the app toolbar returns control to the user.
  await until('idle', async () => !(await controlled()).some(row => row.acting));
  await screenshot('app-controlled-idle');
  await click(`${root}.querySelector('.app-agent-control .agent-control-stop')`);
  await until('stop released the app tab', async () => (await controlled()).length === 1);
  await until('toolbar cleared', () => evaluate(`!${root}.querySelector('.app-agent-control .agent-control-pill')`));
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({status: 'passed', checks: ['app tab controlled from the conversation stack',
    'snapshot refs, in-app navigate, type and click save a note', 'visible app tab screenshot', 'frontend console', 'apps_eval reads the saved note and calls a server function',
    'unopened app tab starts off screen after permission', 'off-screen screenshot from the hidden renderer', 'app toolbar control pill and Stop', 'legacy package upgraded to the current bootstrap on launch']}, null, 2));
  console.log('PASS agent app control'); console.log('Artifacts:', artifacts);
} catch (error) {
  console.error(error);
  if (cdp && shell) {
    console.error(await agent('/browser-control/state', {}).catch(String));
    if (sessionId) console.error(JSON.stringify((await agent(`/sessions/${sessionId}`).catch(String))?.result?.turns, null, 1)?.slice(0, 3000));
    await readFile(resultFile + '.progress', 'utf8').then(text => console.error(text.slice(-6000)), () => {});
    await screenshot('failure').catch(() => {});
  }
  process.exitCode = 1;
} finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); log.end(); events.end();}
}
