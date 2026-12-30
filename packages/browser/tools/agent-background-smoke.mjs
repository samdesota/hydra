// The user messages an agent whose subagent is still running, through the real
// conversation page and worker. Codex is a deterministic fixture.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile, chmod} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import './ui.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/agent-background-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const executable = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(executable, `#!${process.execPath}
import {existsSync} from 'node:fs';
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import(${JSON.stringify(path.join(repoRoot, 'packages/agents/tests/codex-fixture-server.mjs'))});
  await fixtureServer(); process.exit(0);
}
let prompt = ''; for await (const chunk of process.stdin) prompt += chunk;
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
const file = async name => {while (!existsSync(${JSON.stringify(artifacts)} + '/' + name)) await new Promise(resolve => setTimeout(resolve, 30));};
const sub = (method, params) => emit({method, params: {threadId: 'sub', turnId: 'sub-turn', ...params}});
if (prompt.includes('ChatGPT')) {
  emit({type: 'item.completed', item: {id: 'reply', type: 'agent_message', phase: 'final_answer', text: 'Yes. Open **Settings → Security** in ChatGPT, then turn on device code login. The server setup is still running.'}});
  emit({type: 'turn.completed'});
} else {
  emit({type: 'item.completed', item: {id: 'note', type: 'agent_message', phase: 'commentary', text: 'Starting an agent for the server setup.'}});
  await file('launch');
  emit({type: 'item.completed', item: {id: 'spawn', type: 'subAgentActivity', kind: 'started', agentThreadId: 'sub', agentPath: '/root/server'}});
  sub('turn/started', {turn: {id: 'sub-turn'}});
  sub('item/started', {item: {id: 'command', type: 'commandExecution', command: 'npm run setup-server', status: 'inProgress'}});
  emit({type: 'item.completed', item: {id: 'launched', type: 'agent_message', phase: 'final_answer', text: 'The server setup is running in the background. Meanwhile you can turn on device code login in ChatGPT.'}});
  emit({type: 'turn.completed'});
  await file('release');
  sub('item/completed', {item: {id: 'command', type: 'commandExecution', command: 'npm run setup-server', status: 'completed', exitCode: 0}});
  sub('turn/completed', {turn: {id: 'sub-turn', status: 'completed'}});
}
`);
await chmod(executable, 0o755);
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  '--use-mock-keychain', '--enable-logging=stderr', '--window-size=1100,800', 'about:blank'],
{env: {...process.env, HYDRA_CODEX_BIN: executable, HYDRA_AGENT_TITLES: 'off'}, stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log); child.stderr.pipe(log);
let launchError; child.on('error', error => {launchError = error;});
const exited = new Promise(resolve => child.once('close', resolve));
let cdp, shell, page;
const evaluate = code => cdp.evaluate(shell, code), inPage = code => cdp.evaluate(page, code);
const agent = (route, body) => evaluate(`import('chrome://resources/js/cr.js').then(({sendWithPromise}) => sendWithPromise('hydraAgentRequest', JSON.stringify({path:${JSON.stringify(route)},body:${JSON.stringify(body)}}))).then(JSON.parse)`);
async function screenshot(name) {
  await inPage('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, page);
  await writeFile(path.join(artifacts, `${name}.png`), Buffer.from(data, 'base64')); console.log(path.join(artifacts, `${name}.png`));
}
const composer = () => inPage(`({status: document.querySelector('.composer-status')?.textContent, stop: !!document.querySelector('[aria-label="Stop"]'),
  send: document.querySelector('.composer [aria-label="Send"]') ? !document.querySelector('.composer [aria-label="Send"]').disabled : null,
  model: document.querySelector('.composer [aria-label="Model"]')?.disabled ?? null})`);
const type = async text => {await inPage("document.querySelector('.composer textarea').focus()"); await cdp.send('Input.insertText', {text}, page);};
try {
  const portFile = await until('debugging port', () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = portFile.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true'"));
  const sessionId = crypto.randomUUID(), url = `chrome://hydra-agent/${sessionId}`;
  const created = await agent('/sessions', {id: crypto.randomUUID(), sessionId, provider: 'codex', model: 'fixture-model', folders: [], prompt: 'Set up the server with a subagent'});
  assert.ok(!created.error, created.error);
  await evaluate(`hydra.workspaces.createTab('${url}', 'Server setup')`);
  const pageTarget = await until('conversation page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === url));
  page = await cdp.attach(pageTarget.targetId);
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, page);

  // While the foreground itself works there is nothing to send to.
  await until('foreground working', async () => (await composer()).status === 'Agent is working');
  assert.deepEqual([(await composer()).stop, (await composer()).send], [true, null]);
  await screenshot('foreground-working');
  await writeFile(path.join(artifacts, 'launch'), '');
  await until('background state', async () => (await composer()).status === 'Background work running');
  await type('Can I do that from the ChatGPT app?');
  await until('send enabled', async () => (await composer()).send === true);
  assert.equal((await composer()).stop, true, 'Stop stays available');
  await screenshot('background-ready');

  // A reopened page shows the same state, with the draft.
  await cdp.send('Page.reload', {}, page);
  await until('state after reload', async () => {const state = await composer().catch(() => ({})); return state.status === 'Background work running' && state.send === true;}, 15000);
  await inPage("document.querySelector('.composer textarea').focus()");
  for (const kind of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', {type: kind, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 4}, page);
  await until('reply while the subagent runs', () => inPage("document.body.innerText.includes('Settings → Security')"), 15000);
  await until('background state again', async () => (await composer()).status === 'Background work running');
  assert.equal(await inPage("document.querySelectorAll('.turn').length"), 2);
  assert.equal(await inPage("document.querySelector('.composer textarea').value"), '');
  await screenshot('background-replied');
  // Narrow, like a small pane.
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 420, height: 700, deviceScaleFactor: 1, mobile: false}, page);
  await screenshot('background-narrow');
  await cdp.send('Emulation.clearDeviceMetricsOverride', {}, page);

  await writeFile(path.join(artifacts, 'release'), '');
  await until('finished', async () => (await composer()).status === '⌘ Enter to send', 15000);
  const {turns} = (await agent(`/sessions/${sessionId}`)).result;
  assert.deepEqual(turns.map(turn => turn.status), ['completed', 'completed']);
  assert.match(turns.find(turn => turn.number === 2).final, /Settings/, 'the reply survives the subagent finishing');
  assert.ok(await inPage("[...document.querySelectorAll('.final-response')].length === 2"));
  await screenshot('finished');

  // Stop ends the background work too.
  await until('fixture reset', async () => {const {rm} = await import('node:fs/promises'); await rm(path.join(artifacts, 'release')); return true;});
  await type('Set up another server'); await inPage("document.querySelector('.composer [aria-label=\"Send\"]').click()");
  await until('background again', async () => (await composer()).status === 'Background work running', 15000);
  await inPage("document.querySelector('[aria-label=\"Stop\"]').click()");
  await until('stopped', async () => (await agent(`/sessions/${sessionId}`)).result.turns.some(turn => turn.status === 'cancelled'), 15000);
  await until('composer idle', async () => (await composer()).status === '⌘ Enter to send');
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({passed: true}, null, 2));
  console.log('PASS: messages reach the foreground agent while its subagent runs; state survives reload; Stop ends both');
} catch (error) {if (page) await screenshot('failure').catch(() => {}); console.error('Artifacts:', artifacts); throw error;}
finally {
  const kill = setTimeout(() => {if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');}, 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); if (!cdp) child.kill(); await exited;} finally {clearTimeout(kill); cdp?.close?.(); log.end(); events.end();}
}
