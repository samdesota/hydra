// Files made by Hydra's agents and terminals must not carry
// com.apple.quarantine; files a web page downloads must. macOS applies the
// attribute to everything a process with LSFileQuarantineEnabled (and its
// children) writes, so this needs a real Hydra. Run it from an ordinary
// terminal: a quarantined parent would pass its state on to the browser.
//   --pip        also install fonttools and load its compiled module (network)
//   --gatekeeper with --pip, also download that module through a tab and check
//                macOS refuses to load it (this shows its warning on screen)
//   --packaged   use the UI and worker inside the app bundle (release builds)
//   --observe    print the results without asserting (to compare builds)
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {chmod, mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {parseWire, stringifyWire} from '@438d/hyapp/wire';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';

if (process.platform !== 'darwin') throw new Error('Quarantine is a macOS attribute.');
const packaged = process.argv.includes('--packaged'), pip = process.argv.includes('--pip'), observe = process.argv.includes('--observe'), gatekeeper = process.argv.includes('--gatekeeper');
if (gatekeeper && !pip) throw new Error('--gatekeeper needs --pip.');
if (!packaged) await import('./ui.mjs');
await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/quarantine-'));
const profile = path.join(artifacts, 'profile'), downloads = path.join(artifacts, 'downloads');
await mkdir(path.join(profile, 'Default'), {recursive: true}); await mkdir(downloads);
await writeFile(path.join(profile, 'Default/Preferences'), JSON.stringify({download: {default_directory: downloads, prompt_for_download: false}}));
const attribute = (file, name) => {
  try {return execFileSync('/usr/bin/xattr', ['-p', name, file], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();}
  catch {return '';}
};
const mark = file => attribute(file, 'com.apple.quarantine');
// The app macOS names when it asks whether to open the file. The attribute may
// hold only a reference to it, so ask the system.
const agentName = file => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('Foundation');
  function run([file]) {const value = Ref(); $.NSURL.fileURLWithPath(file).getResourceValueForKeyError(value, 'NSURLQuarantinePropertiesKey', null);
    const properties = ObjC.deepUnwrap(value[0]) || {}; return [properties.LSQuarantineAgentName, properties.LSQuarantineAgentBundleIdentifier].join(' ');}`, file], {encoding: 'utf8'}).trim();
const control = path.join(artifacts, 'control'); await writeFile(control, '');
assert.equal(mark(control), '', 'This test is itself quarantined; run it from an ordinary terminal.');

// What an agent or a shell does: write a file, and optionally build a venv
// whose compiled module Gatekeeper refuses to load when it is quarantined.
const script = path.join(artifacts, 'work.sh');
await writeFile(script, `#!/bin/sh
set -e
mkdir -p "$1"; cd "$1"
echo made > file
${pip ? `/usr/bin/env python3 -m venv venv
venv/bin/pip install --quiet --disable-pip-version-check --only-binary :all: fonttools
venv/bin/python -c 'import fontTools.misc.bezierTools as b; assert b.__file__.endswith(".so"), b.__file__; print(b.__file__)' > imported` : ''}
echo ok > done
`);
await chmod(script, 0o755);
const codex = path.join(artifacts, 'codex-fixture.mjs');
await writeFile(codex, `#!${process.execPath}
import {execFileSync} from 'node:child_process';
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import(${JSON.stringify(path.join(repoRoot, 'packages/agents/tests/codex-fixture-server.mjs'))});
  await fixtureServer(); process.exit(0);
}
for await (const chunk of process.stdin);
let text = 'Done.';
try {execFileSync(${JSON.stringify(script)}, [${JSON.stringify(path.join(artifacts, 'agent'))}], {stdio: 'pipe'});} catch (error) {text = String(error.stderr || error);}
for (const event of [{type: 'thread.started', thread_id: 'fixture-thread'}, {type: 'item.completed', item: {id: 'answer', type: 'agent_message', text}}, {type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}}]) console.log(JSON.stringify(event));
`);
await chmod(codex, 0o755);

const server = http.createServer((request, response) => {
  if (request.url === '/file.command') response.writeHead(200, {'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment'}).end('#!/bin/sh\necho downloaded\n');
  else if (request.url === '/module.so') readFile(results.agent.imported).then(data => response.writeHead(200, {'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment'}).end(data));
  else response.writeHead(200, {'Content-Type': 'text/html'}).end('<!doctype html><title>Downloads</title><a id=http href="/file.command" download>http</a><a id=blob download="blob.command">blob</a><script>document.getElementById("blob").href=URL.createObjectURL(new Blob(["#!/bin/sh\\n"]))</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const log = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  ...(packaged ? [] : ['--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
    `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, `--hydra-agent-runtime=${path.join(repoRoot, '.local/agents-worker')}`]),
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--enable-logging=stderr', 'about:blank'],
{env: {...process.env, HYDRA_CODEX_BIN: codex}, stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
const exited = new Promise(resolve => child.once('exit', resolve));
const results = {};
let cdp, shell, terminalApp;
const evaluate = code => cdp.evaluate(shell, code);
const agent = async (route, body) => {
  const reply = await evaluate(`import('chrome://resources/js/cr.js').then(({sendWithPromise}) => sendWithPromise('hydraAgentRequest', JSON.stringify({path:${JSON.stringify(route)},body:${JSON.stringify(body)}}))).then(JSON.parse)`);
  if (reply.error) throw new Error(`${route}: ${JSON.stringify(reply.error)}`);
  return reply.result;
};
const apps = input => evaluate(`hydra.apps.request(${JSON.stringify(input)})`);
const worked = async directory => {
  await until(`${directory} finished`, () => readFile(path.join(directory, 'done')), pip ? 120000 : 20000);
  return {file: mark(path.join(directory, 'file')), ...(pip ? {imported: (await readFile(path.join(directory, 'imported'), 'utf8')).trim()} : {})};
};
async function checkAgent() {
  const sessionId = randomUUID();
  await agent('/sessions', {id: randomUUID(), sessionId, provider: 'codex', model: 'fixture', folders: [], prompt: 'Write a file'});
  const turn = await until('agent turn', async () => {const last = (await agent(`/sessions/${sessionId}`)).turns.at(-1); return ['completed', 'failed'].includes(last?.status) && last;}, pip ? 120000 : 30000);
  results.agent = await worked(path.join(artifacts, 'agent')).catch(error => {throw new Error(`${error.message}: ${JSON.stringify(turn)}`);});
}
async function checkTerminal() {
  // The real module: worker → detached terminal host → PTY → login shell.
  // Release builds default to the public repository; test this checkout instead.
  if (packaged) await agent('/modules/registry', {repo: repoRoot, path: 'modules'});
  await agent('/modules/install', {id: 'terminal', consent: true});
  const entry = await until('terminal module', async () => {
    const found = (await agent('/modules')).modules.find(module => module.id === 'terminal');
    if (found.job?.error) throw new Error(found.job.error);
    return found.installed && found;
  }, 120000);
  terminalApp = entry.installed.installationId;
  const {capability} = await apps({type: 'open', id: terminalApp});
  const call = (name, input) => apps({type: 'call', capability, operation: 'call', input: stringifyWire({name, input})}).then(parseWire);
  const id = randomUUID();
  await call('open', {id, cols: 100, rows: 30});
  await call('input', {id, data: `${JSON.stringify(script)} ${JSON.stringify(path.join(artifacts, 'terminal'))}\n`});
  results.terminal = await worked(path.join(artifacts, 'terminal'));
}
// The same ad-hoc signed module loads where pip put it, but not as a download.
async function checkGatekeeper() {
  await evaluate(`hydra.tabs.create(${JSON.stringify(origin + '/module.so')})`);
  const file = await until('module downloaded', () => {const file = path.join(artifacts, 'redirected/module.so'); return mark(file) && file;});
  const unmarked = path.join(artifacts, 'unmarked.so'); await writeFile(unmarked, await readFile(file));
  // macOS holds the load while its warning is open, then refuses it.
  const load = target => {
    try {return execFileSync(path.join(artifacts, 'agent/venv/bin/python'), ['-c', 'import ctypes, sys; ctypes.CDLL(sys.argv[1]); print("loaded")', target], {encoding: 'utf8', stdio: 'pipe', timeout: 20000}).trim();}
    catch (error) {
      if (error.code === 'ETIMEDOUT') return 'held by macOS';
      if (/library load disallowed by system policy/.test(error.stderr)) return 'refused by macOS';
      throw error;
    }
  };
  results.gatekeeper = {unmarked: load(unmarked), download: load(file)};
  if (observe) return;
  assert.equal(results.gatekeeper.unmarked, 'loaded', 'the module itself loads');
  assert.notEqual(results.gatekeeper.download, 'loaded', 'Gatekeeper must stop an unnotarized download');
}
async function checkDownloads() {
  const redirected = path.join(artifacts, 'redirected');
  for (const [id, name, folder] of [['http', 'file.command', downloads], ['blob', 'blob.command', downloads], ['http', 'file.command', redirected]]) {
    // A DevTools client that sets a download folder replaces Chromium's download delegate.
    if (folder === redirected) await cdp.send('Browser.setDownloadBehavior', {behavior: 'allow', downloadPath: redirected});
    // A page's second automatic download needs permission, so use a page for each.
    const url = `${origin}/${path.basename(folder)}-${id}`;
    await evaluate(`hydra.tabs.create(${JSON.stringify(url)})`);
    const target = await until('page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url === url));
    const page = await cdp.attach(target.targetId);
    await until('page loaded', () => cdp.evaluate(page, `document.readyState === 'complete' && !!document.getElementById('${id}')?.href`));
    await cdp.evaluate(page, `document.getElementById('${id}').click()`, true);
    const file = path.join(folder, name);
    await until(`${name} downloaded`, () => readFile(file));
    await until(`${name} annotated`, () => attribute(file, 'com.apple.metadata:kMDItemWhereFroms') && mark(file), 5000).catch(() => {});
    results[`${path.basename(folder)}-${id}`] = {file: mark(file), agent: agentName(file), source: !!attribute(file, 'com.apple.metadata:kMDItemWhereFroms')};
  }
}
try {
  const active = await until('debugging port', () => readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'), 60000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const target = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
  shell = await cdp.attach(target.targetId);
  await until('shell ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  const checks = await Promise.allSettled([checkAgent(), checkTerminal(), checkDownloads()]);
  if (gatekeeper) checks.push(...await Promise.allSettled([checkGatekeeper()]));
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  const failures = checks.filter(check => check.status === 'rejected').map(check => check.reason);
  if (failures.length) throw new AggregateError(failures, failures.map(error => error.message).join('\n'));
  if (!observe) {
    for (const name of ['agent', 'terminal']) assert.equal(results[name].file, '', `${name} files must not be quarantined`);
    for (const name of ['downloads-http', 'downloads-blob', 'redirected-http']) {
      assert.notEqual(results[name].file, '', `${name} must be quarantined`);
      assert.equal(results[name].agent, 'Hydra dev.hydra.Hydra', `${name} names Hydra as the app that saved it`);
      assert.ok(results[name].source, `${name} records where it came from`);
    }
    console.log('PASS quarantine');
  }
} finally {
  if (terminalApp) await apps({type: 'remove', id: terminalApp}).catch(error => console.error('Could not stop the terminal host:', error.message));
  const kill = setTimeout(() => child.kill('SIGKILL'), 8000);
  if (cdp) await cdp.send('Browser.close').catch(() => {}); else child.kill('SIGTERM');
  await exited; clearTimeout(kill); cdp?.socket.close(); server.close(); log.end(); events.end();
  console.log('Artifacts:', artifacts);
}
