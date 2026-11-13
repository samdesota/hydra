// Run after building Factory and Hydra UI. Uses an isolated store and fake agent
// output, with the real Factory UI, gateway, terminal sockets, and xterm renderer.
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {openStore} from '../server/store.mjs';
import {createFactoryServer} from '../server/http.mjs';
import {sessions, sessionQuery} from '../src/model.ts';
import {outputChunk} from '../server/terminal-stream.mjs';
import {CDP, until} from '../../browser/tools/cdp.mjs';
import {repoRoot} from '../../browser/tools/paths.mjs';
import {displayArgs, spawnBrowser} from '../../browser/tools/test-browser.mjs';

await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/terminal-cache-'));
const store = await openStore(path.join(artifacts, 'db'));
const taskIds = [crypto.randomUUID(), crypto.randomUUID()];
const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
for (const [index, id] of taskIds.entries()) await store.session.dispatch('createTask', {id, title: ['Warm terminal switching', 'Another task'][index], description: 'Terminal cache regression fixture', criteria: '', verification: '', repository: repoRoot, status: 'planning', priority: 'medium', labels: []});
await store.transact(async tx => {
  for (const [index, id] of ids.entries()) await tx.insert(sessions, {id, taskId: taskIds[index === 2 ? 1 : 0], kind: 'plan', state: 'running', activity: 'idle', snapshot: {title: 'Warm terminal', description: '', revision: 1, provider: 'codex'}, createdAt: new Date(Date.now() + index).toISOString(), updatedAt: '', endedAt: '', exitCode: 0, error: '', completedTurn: '', readTurn: ''});
});
const logs = new Map(ids.map((id, i) => [id, Array.from({length: 150}, (_, n) => `Session ${i + 1} · retained history ${n + 1}\r\n`).join('') + 'Ready for your next instruction.\r\n']));
const opened = [], closed = [], resizes = [], inputs = [], listeners = new Map();
const server = createFactoryServer(store, {sessionService: {
  async openTerminal(id, notify) {
    opened.push(id); listeners.set(id, notify);
    return {state: () => ({length: logs.get(id).length, cols: 80, rows: 24, finished: false}), read: offset => outputChunk(logs.get(id), offset), close: () => {closed.push(id); listeners.delete(id);}};
  }, resize: (id, cols, rows) => resizes.push({id, cols, rows}), input: (id, data) => inputs.push({id, data}),
}});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}`;
const profile = path.join(artifacts, 'profile'); await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log')), events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl', '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2', `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--window-size=1400,950', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(browserLog); child.stderr.pipe(browserLog);
const exited = new Promise(resolve => child.once('close', resolve));
let cdp;
try {
  const active = await until('debugging port', () => readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'), 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const shellTarget = await until('shell', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.url.startsWith('chrome://webui-browser') && t.type !== 'tab'));
  const shell = await cdp.attach(shellTarget.targetId);
  await until('shell ready', () => cdp.evaluate(shell, "document.documentElement.dataset.hydraReady === 'true'"));
  await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(url)})`);
  const target = await until('Factory page', async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.startsWith(url)));
  const page = await cdp.attach(target.targetId);
  const evaluate = code => cdp.evaluate(page, code);
  const click = async selector => {
    const point = await evaluate(`(() => {const e = ${selector}; const r = e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1}, page);
  };
  const tab = text => `Array.from(document.querySelectorAll('[role=tab]')).find(e => e.textContent.includes(${JSON.stringify(text)}))`;
  const task = text => `Array.from(document.querySelectorAll('.task-row')).find(e => e.textContent.includes(${JSON.stringify(text)}))`;
  const ready = id => until('terminal ready', () => evaluate(`!!document.querySelector('.terminal-slot [data-session-id="${id}"] .terminal-host:not(.loading) .xterm-screen')`));
  const screenshot = async name => {const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, page); const file = path.join(artifacts, name + '.png'); await writeFile(file, Buffer.from(data, 'base64')); console.log(file);};
  await until('task rows', () => evaluate("document.querySelectorAll('.task-row').length === 2"));
  await click(task('Warm terminal')); await click(tab('Codex 1')); await ready(ids[0]);
  await evaluate(`window.originalTerminal = document.querySelector('[data-session-id="${ids[0]}"] .xterm');`);
  // Preserve scroll position through tab switches.
  await evaluate(`document.querySelector('.terminal-slot .xterm-viewport').scrollTop = 200`);
  const scroll = await evaluate("document.querySelector('.terminal-slot .xterm-viewport').scrollTop");
  await click(tab('Codex 2')); await ready(ids[1]);
  const hiddenResizes = resizes.filter(r => r.id === ids[0]).length;
  logs.set(ids[0], logs.get(ids[0]) + 'BACKGROUND RESPONSE READY\r\n'); listeners.get(ids[0])();
  await store.transact(tx => tx.update(sessions, [ids[0]], {completedTurn: 'background-turn'}));
  await until('background unread indicator', () => evaluate(`${tab('Codex 1')}.querySelector('.unread-dot') !== null`));
  await screenshot('background-session-unread');
  assert.equal(resizes.filter(r => r.id === ids[0]).length, hiddenResizes);
  assert.equal((await store.session.fetch(sessionQuery)).find(r => r.id === ids[0]).readTurn, '');
  await click(tab('Codex 1')); await ready(ids[0]);
  assert.equal(await evaluate(`document.querySelector('.terminal-slot .xterm') === window.originalTerminal`), true);
  assert.equal(await evaluate("document.querySelector('.terminal-slot .xterm-viewport').scrollTop"), scroll);
  // Read the background completion only after activating and scrolling down.
  await evaluate("document.querySelector('.terminal-slot .xterm-viewport').scrollTop = 1e9");
  await cdp.send('Emulation.setFocusEmulationEnabled', {enabled: true}, page);
  await evaluate("window.dispatchEvent(new Event('focus'))");
  await until('active terminal read', async () => (await store.session.fetch(sessionQuery)).find(r => r.id === ids[0]).readTurn === 'background-turn');
  await screenshot('warm-session-restored');
  // Session 2 is at the bottom: inactivity alone must prevent marking it read.
  logs.set(ids[1], logs.get(ids[1]) + 'SECOND BACKGROUND RESPONSE\r\n'); listeners.get(ids[1])();
  await store.transact(tx => tx.update(sessions, [ids[1]], {completedTurn: 'hidden-at-bottom'}));
  await until('hidden bottom session unread', () => evaluate(`${tab('Codex 2')}.querySelector('.unread-dot') !== null`));
  await evaluate("window.dispatchEvent(new Event('focus')); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal((await store.session.fetch(sessionQuery)).find(r => r.id === ids[1]).readTurn, '');
  await click("document.querySelector('.terminal-slot .xterm-helper-textarea')");
  await cdp.send('Input.insertText', {text: 'hello'}, page);
  await until('active terminal input', () => inputs.some(row => row.id === ids[0] && row.data === 'hello'));
  assert.ok(inputs.every(row => row.id === ids[0]));
  await click(tab('Details')); await click(tab('Codex 1')); await ready(ids[0]);
  await click(task('Another task')); await click(tab('Codex 1')); await ready(ids[2]);
  await click(task('Warm terminal')); await ready(ids[0]);
  await click("document.querySelector('[aria-label=\"Close task\"]')");
  await click(task('Warm terminal')); await ready(ids[0]);
  assert.equal(await evaluate("document.querySelector('.terminal-slot .xterm') === window.originalTerminal"), true);
  assert.deepEqual(opened, ids); assert.deepEqual(closed, []);
  // Row updates must not recreate terminals; removal must dispose only that ID.
  await store.transact(tx => tx.delete(sessions, [ids[1]]));
  await until('removed terminal disposed', () => closed.includes(ids[1]));
  assert.equal(await evaluate(`document.querySelector('[data-session-id="${ids[1]}"]') === null`), true);
  await cdp.send('Page.navigate', {url: 'about:blank'}, page);
  await until('workspace cleanup', () => closed.length === 3);
  console.log('PASS: tab/task/panel reuse, scrollback, background output/unread, hidden resize, removal and workspace cleanup');
} finally {
  const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
  await cdp?.send('Browser.close').catch(() => {}); await exited; clearTimeout(kill); cdp?.socket.close();
  server.disconnectTerminals(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await store.close(); events.end(); browserLog.end();
}
