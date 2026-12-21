// An agent builds, validates and publishes an app; the user approves its code.
// Codex is a deterministic fixture driving the real worker, MCP bridge and
// approval UI. Checks that code runs only after the first approval, that a
// declined publish installs nothing, and that every publish asks again.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, chmod} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/app-consent-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const stateFile = path.join(artifacts, 'fixture-state'), resultFile = path.join(artifacts, 'agent.json');
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {readFileSync, existsSync, writeFileSync} from 'node:fs';
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import(${JSON.stringify(path.join(repoRoot, 'packages/agents/tests/codex-fixture-server.mjs'))});
  await fixtureServer(); process.exit(0);
}
for await (const chunk of process.stdin) {}
const setting = name => JSON.parse(process.argv.find(arg => arg.startsWith('mcp_servers.hydra_integrations.' + name + '=')).split('=').slice(1).join('='));
const child = spawn(setting('command'), setting('args'), {stdio: ['pipe', 'pipe', 'inherit']});
const pending = new Map(); let sequence = 0;
createInterface({input: child.stdout}).on('line', line => {const message = JSON.parse(line); pending.get(message.id)?.(message.result); pending.delete(message.id);});
const request = (method, params) => new Promise(resolve => {const id = ++sequence; pending.set(id, resolve); child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\\n');});
const call = async (name, args = {}) => JSON.parse((await request('tools/call', {name, arguments: args})).content[0].text);
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
const finish = text => {emit({type: 'item.completed', item: {id: 'answer', type: 'agent_message', text}}); emit({type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}}); child.kill();};
const state = ${JSON.stringify(stateFile)}, saved = existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')) : {stage: 'load'};
const next = value => writeFileSync(state, JSON.stringify(value));
await request('initialize', {protocolVersion: '2024-11-05'});
emit({type: 'thread.started', thread_id: 'fixture-thread'});
if (saved.stage === 'load') {
  next({stage: 'create'}); await call('load_toolset', {name: 'apps'}); finish('Loading app tools.');
} else if (saved.stage === 'create') {
  const {workspaceId} = await call('apps_create', {app: 'reading-list', name: 'Reading list'});
  next({stage: 'publish', workspaceId}); finish('Created the working copy.');
} else {
  const {workspaceId} = saved, results = {};
  results.valid = await call('apps_validate', {workspaceId});
  const candidate = {workspaceId, validationId: results.valid.validationId};
  results.declined = await call('apps_apply', candidate);
  results.applied = await call('apps_apply', candidate);
  writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify(results)); finish('Published Reading list.');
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
async function screenshot(name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  await writeFile(path.join(artifacts, `${name}.png`), Buffer.from(data, 'base64'));
  console.log(path.join(artifacts, `${name}.png`));
}
try {
  const portFile = await until('debugging port', () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = portFile.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true'"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);
  sessionId = crypto.randomUUID();
  await evaluate(`hydra.workspaces.createTab('chrome://hydra-agent/${sessionId}', 'Agent session')`);
  const created = await agent('/sessions', {id: crypto.randomUUID(), sessionId, provider: 'codex', model: 'fixture', folders: [], prompt: 'Build me a reading list app'});
  assert.ok(!created.error, created.error);
  // Conversations are their own pages, composited into the shell.
  const pageTarget = await until('conversation page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.includes(sessionId)));
  const page = await cdp.attach(pageTarget.targetId);
  const inPage = code => cdp.evaluate(page, code), prompt = "document.querySelector('.approval-request')";
  const press = async expression => {
    const point = await inPage(`(() => {const r = ${expression}.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};})()`);
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point}, page);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, button: 'left', clickCount: 1, ...point}, page);
  };
  let answered = '';
  const answer = async (matches, name, option) => {
    const id = await until(name, () => inPage(`(() => {const input = ${prompt}?.querySelector('input'); return input && ${matches}.test(${prompt}.textContent) && input.name !== ${JSON.stringify(answered)} && input.name;})()`), 90000);
    const text = await inPage(`${prompt}.innerText`);
    assert.match(text, /with your user permissions/); assert.match(text, /not sandboxed/);
    assert.equal(await inPage("!!document.querySelector('.approval-group')"), false, 'never part of a bulk approval');
    // The shell composites the page; give it the frame that shows the prompt.
    await new Promise(resolve => setTimeout(resolve, 500));
    await screenshot(name);
    await press(`${prompt}.querySelectorAll('input')[${option}]`);
    await press(`${prompt}.querySelector('.primary')`);
    answered = id;
  };
  const installed = () => evaluate("hydra.apps.request({type: 'list'})");
  await answer('/Let this agent run code/', 'agent-run-code', 0);
  await answer('/Install “Reading list”/', 'agent-publish', 1);
  await until('declined publish answered', () => inPage(`${prompt}?.querySelector('input')?.name !== ${JSON.stringify(answered)}`));
  assert.deepEqual(await installed(), [], 'declining installs nothing');
  await answer('/Install “Reading list”/', 'agent-publish-again', 0);
  await until('turn finished', async () => (await agent(`/sessions/${sessionId}`)).result.turns.at(-1)?.status === 'completed', 60000);
  const result = JSON.parse(await readFile(resultFile, 'utf8'));
  assert.ok(result.valid.validationId, JSON.stringify(result.valid));
  assert.match(result.declined.error, /user declined/); assert.equal(result.applied.applied, true, JSON.stringify(result.applied));
  assert.deepEqual((await installed()).map(app => app.manifest.id), ['reading-list']);
  await screenshot('agent-published');
  console.log('PASS app code consent'); console.log('Artifacts:', artifacts);
} catch (error) {
  console.error(error);
  if (cdp && shell) {
    if (sessionId) console.error(JSON.stringify((await agent(`/sessions/${sessionId}`).catch(String))?.result?.turns, null, 1)?.slice(0, 3000));
    await screenshot('failure').catch(() => {});
  }
  process.exitCode = 1;
} finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;}
  finally {clearTimeout(kill); cdp?.socket.close(); log.end(); events.end();}
}
