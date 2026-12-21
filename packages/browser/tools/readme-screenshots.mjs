// Capture the screenshots in docs/images/ for the repository README.
//
//   npm run docs:screenshots            # write docs/images/*.png
//   npm run docs:screenshots -- --keep  # also keep the raw run under .logs/
//
// Runs this worktree's UI in an isolated headless Hydra with a seeded demo
// profile: local demo websites, a scripted agent (readme-demo-agent.mjs) and an
// isolated Factory database. Nothing touches the user's profile or live models.
import {execFileSync, spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {CDP, until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {displayArgs, spawnBrowser} from './test-browser.mjs';
import {demoPage} from './readme-demo-pages.mjs';
import './ui.mjs';

const WIDTH = 1440, HEIGHT = 900, SCALE = 2;
const output = path.join(repoRoot, 'docs/images');
await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/readme-screenshots-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
await mkdir(output, {recursive: true});

// Demo websites, reached through invented hostnames mapped to this server.
const sites = createServer((request, response) => {
  const page = demoPage(request.headers.host?.split(':')[0], new URL(request.url, 'http://x').pathname);
  response.writeHead(page ? 200 : 404, {'Content-Type': page?.type || 'text/plain'});
  response.end(page?.body || 'Not found');
});
await new Promise(resolve => sites.listen(0, '127.0.0.1', resolve));
const sitePort = sites.address().port;

// Isolated Factory with a few demo tasks.
const factoryData = path.join(artifacts, 'factory');
const factoryPort = await freePort();
execFileSync(process.execPath, [path.join(repoRoot, 'packages/factory/tools/dev.mjs'), '--build'], {cwd: repoRoot, stdio: 'inherit'});
await seedFactory(factoryData);
const factory = spawn(process.execPath, [path.join(repoRoot, 'packages/factory/server/start.mjs')],
  {cwd: repoRoot, env: {...process.env, FACTORY_DATA_DIR: factoryData, FACTORY_PORT: String(factoryPort)}, stdio: ['ignore', 'pipe', 'pipe']});
const factoryLog = createWriteStream(path.join(artifacts, 'factory.log'));
factory.stdout.pipe(factoryLog, {end: false}); factory.stderr.pipe(factoryLog, {end: false});

const agentBin = path.join(artifacts, 'codex');
await writeFile(agentBin, `#!${process.execPath}\nimport ${JSON.stringify(path.join(repoRoot, 'packages/browser/tools/readme-demo-agent.mjs'))};\n`);
await chmod(agentBin, 0o755);

const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`, '--no-first-run', '--no-default-browser-check',
  `--host-resolver-rules=MAP *.example 127.0.0.1:${sitePort}`, `--force-device-scale-factor=${SCALE}`,
  '--use-mock-keychain', '--enable-logging=stderr', `--window-size=${WIDTH},${HEIGHT}`, 'about:blank'],
{env: {...process.env, HYDRA_CODEX_BIN: agentBin}, stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(browserLog, {end: false}); child.stderr.pipe(browserLog, {end: false});
let launchError; child.on('error', error => {launchError = error;});
const exited = new Promise(resolve => child.once('close', resolve));

const root = "document.querySelector('webui-browser-app').shadowRoot";
let cdp, shell;
const evaluate = code => cdp.evaluate(shell, code);
const json = JSON.stringify;
const frames = () => evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const agent = (route, body) => evaluate(`import('chrome://resources/js/cr.js').then(({sendWithPromise}) => sendWithPromise('hydraAgentRequest', JSON.stringify({path:${json(route)},body:${json(body)}}))).then(JSON.parse)`);
const site = (host, pathname = '/') => `http://${host}.example${pathname}`;
const captured = [];

async function screenshot(name) {
  await frames(); await pause(400);
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, shell);
  const file = path.join(artifacts, name + '.png');
  await writeFile(file, Buffer.from(data, 'base64'));
  captured.push(file); console.log(file);
}
async function attach(predicate, label) {
  const target = await until(label, async () => (await cdp.send('Target.getTargets')).targetInfos.find(predicate), 30000);
  return cdp.attach(target.targetId);
}
async function pageLoaded(url) {
  const page = await attach(t => t.type === 'page' && t.url === url, url);
  await until(`${url} loaded`, () => cdp.evaluate(page, "document.readyState === 'complete'"));
  return page;
}
const board = changes => evaluate(`(async () => {for (const change of ${json(changes)}) await hydra.whiteboards.client.dispatch('change', change);})()`);
const hydraTab = url => `hydra.database.snapshot().tabs.find(t => t.url === ${json(url)})`;
const card = (boardId, fields) => ({type: 'putCard', id: boardId, card: {id: crypto.randomUUID(), ...fields}});

try {
  const portFile = await until('debugging port', () => {if (launchError) throw launchError; return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');}, 30000);
  const [port, endpoint] = portFile.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  shell = await attach(t => t.type !== 'tab' && t.url.startsWith('chrome://webui-browser'), 'Hydra shell');
  await until('shell ready', () => evaluate("document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);

  // Workspace with a tab tree: a board with subtabs, articles and a conversation.
  await evaluate(`hydra.workspaces.updateWorkspace(hydra.workspaces.state().workspaceId, {name: 'Weekend trip', emoji: '🧭', hue: 160})`);
  const boardId = crypto.randomUUID();
  await board([{type: 'create', id: boardId}, {type: 'rename', id: boardId, title: 'Island weekend'}]);
  const boardTab = await evaluate(`hydra.workspaces.createTab('hydra-whiteboard://${boardId}', 'Island weekend')`);
  await evaluate(`hydra.workspaces.createTab(${json(site('ferries', '/'))}, 'Ferry timetable', ${json(boardTab.id)})`);
  await evaluate(`hydra.workspaces.createTab(${json(site('trails', '/coastal'))}, 'Coastal trail guide', ${json(boardTab.id)})`);
  await evaluate(`hydra.workspaces.createTab(${json(site('weather', '/'))}, 'Weekend forecast')`);
  await evaluate(`hydra.workspaces.selectTab(${json(boardTab.id)})`);
  await evaluate(`Promise.all(hydra.database.snapshot().tabs.filter(t => t.url === 'about:blank').map(t => hydra.workspaces.closeTab(t.id)))`);
  await until('board', () => evaluate(`!!${root}.querySelector('.wb')`), 30000);

  const conversationCard = crypto.randomUUID(), sessionId = crypto.randomUUID();
  await board([
    card(boardId, {kind: 'markdown', x: 30, y: 40, width: 300, height: 230, content: '# Island weekend\n\n**Fri 14 – Sun 16 June**\n\n- Ferry booked ✓\n- Cabin reserved ✓\n- Pack rain jackets\n- Download the trail map'}),
    card(boardId, {kind: 'mindmap', x: 30, y: 320, width: 720, height: 380, content: json({nodes: [
      {id: 'root', label: 'Trip ideas', parent: null},
      ...['Coastal trail', 'Lighthouse loop', 'Tide pools', 'Farmers market', 'Oyster bar', 'Maritime museum']
        .map((label, index) => ({id: `idea-${index}`, label, parent: 'root'})),
    ]})}),
    card(boardId, {kind: 'browser', x: 360, y: 40, width: 390, height: 300, content: site('ferries', '/')}),
    {type: 'putCard', id: boardId, card: {id: conversationCard, kind: 'conversation', sessionId, x: 780, y: 40, width: 420, height: 720, content: 'Plan the trip'}},
  ]);
  const created = await agent('/sessions', {id: crypto.randomUUID(), sessionId, provider: 'codex', model: 'fixture-model', folders: [],
    prompt: 'Plan our trip using the notes on this board', whiteboard: {boardId, cardId: conversationCard}});
  if (created.error) throw new Error(created.error);
  const conversation = await attach(t => t.type === 'page' && t.url.startsWith(`chrome://hydra-agent/${sessionId}`), 'board conversation');
  await until('board conversation answered', () => cdp.evaluate(conversation, "!!document.querySelector('.final-response table')"), 30000);
  await pageLoaded(site('ferries', '/'));
  await screenshot('hero');

  // Subtabs and split panes: the trail guide beside the forecast.
  const trail = hydraTab(site('trails', '/coastal'));
  await evaluate(`hydra.workspaces.selectTab(${trail}.id)`);
  await evaluate(`hydra.workspaces.openInPane(${json(site('weather', '/'))}, 'Weekend forecast', ${trail}.id, 'right')`);
  await pageLoaded(site('trails', '/coastal'));
  await pageLoaded(site('weather', '/'));
  await screenshot('tabs');

  // A second workspace: a conversation tab reading the article beside it.
  const garden = await evaluate(`hydra.workspaces.createWorkspace('Garden club', {emoji: '🌱', hue: 120})`);
  await evaluate(`hydra.workspaces.selectWorkspace(${json(garden.id)})`).catch(() => {});
  const chatId = crypto.randomUUID();
  const chat = await evaluate(`hydra.workspaces.createTab('chrome://hydra-agent/${chatId}', 'Compare garden articles')`);
  await evaluate(`hydra.workspaces.openInPane(${json(site('gardens', '/'))}, 'Field notes: urban gardens', ${json(chat.id)}, 'right')`);
  const started = await agent('/sessions', {id: crypto.randomUUID(), sessionId: chatId, provider: 'codex', model: 'fixture-model', folders: [],
    prompt: 'Compare the article on the right with the Rooftop harvest piece I saved. Where do they disagree?'});
  if (started.error) throw new Error(started.error);
  const chatPage = await attach(t => t.type === 'page' && t.url.startsWith(`chrome://hydra-agent/${chatId}`), 'conversation tab');
  await until('conversation answered', () => cdp.evaluate(chatPage, "!!document.querySelector('.final-response ul')"), 30000);
  await pageLoaded(site('gardens', '/'));
  await screenshot('agents');

  // An app built with App Kit, running in its own tab with a few notes.
  const {buildApp} = await import('../../app-kit/tools/build.mjs');
  const {output: bundle} = await buildApp(path.join(repoRoot, 'packages/app-kit/starter'));
  const installed = await evaluate(`hydra.apps.request({type: 'install', consent: true, directory: ${json(bundle)}})`);
  await evaluate(`hydra.workspaces.createTab('hydra-app://${installed.id}', 'Notebook')`);
  const app = await attach(t => t.type === 'iframe' && t.url.startsWith('chrome-untrusted://hydra-app/'), 'app page');
  await until('app ready', () => cdp.evaluate(app, "!!document.querySelector('[name=title]')"), 60000);
  for (const [title, body] of [
    ['Seed swap', 'Saturday 10:00 at the community hall. Bring labelled envelopes; tomatoes and beans are always popular.'],
    ['Watering rota', 'Mon – Priya\nWed – Tom\nFri – Alex\nSun – whoever is around'],
    ['Plot 7 plan', 'Spring: peas and radishes along the fence.\nSummer: courgettes, two rows of beans and a strip of marigolds for the bees.\nAutumn: garlic in the raised bed.'],
  ]) {
    await cdp.evaluate(app, `(async () => {
      const set = (el, value) => {Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value); el.dispatchEvent(new Event('input', {bubbles: true}));};
      const title = document.querySelector('[name=title]'), body = document.querySelector('[name=body]');
      set(title, ${json(title)}); set(body, ${json(body)}); title.form.requestSubmit();
    })()`);
    await until(`note ${title} saved`, () => cdp.evaluate(app, `[...document.querySelectorAll('nav[aria-label=Notes] *')].some(e => e.textContent.trim() === ${json(title)})`), 15000);
    await cdp.evaluate(app, "[...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === 'New note')?.click()");
    await until('blank note', () => cdp.evaluate(app, "document.querySelector('[name=title]')?.value === ''"), 15000);
  }
  await cdp.evaluate(app, `[...document.querySelectorAll('nav[aria-label=Notes] a')].find(a => a.textContent.includes('Plot 7'))?.click()`);
  await screenshot('apps');

  // Factory: the task board for developing Hydra itself, in its own workspace.
  const dev = await evaluate(`hydra.workspaces.createWorkspace('Hydra', {emoji: '🛠️', hue: 260})`);
  await evaluate(`hydra.workspaces.selectWorkspace(${json(dev.id)})`).catch(() => {});
  const factoryUrl = `http://127.0.0.1:${factoryPort}/`;
  await until('Factory server', () => fetch(factoryUrl).then(response => response.ok, () => false), 30000);
  await evaluate(`hydra.workspaces.createTab(${json(factoryUrl)}, 'Factory')`);
  const factoryPage = await pageLoaded(factoryUrl);
  await until('Factory tasks', () => cdp.evaluate(factoryPage, "document.body.innerText.includes('Export a whiteboard as a PDF')"), 30000);
  await cdp.evaluate(factoryPage, "[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Board')?.click()");
  await until('Factory board view', () => cdp.evaluate(factoryPage, "[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Board')?.getAttribute('aria-pressed') !== 'false'"), 5000).catch(() => {});
  await screenshot('factory');
} finally {
  const kill = setTimeout(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');}, 5000);
  try {await cdp?.send('Browser.close').catch(() => {}); await exited;} finally {clearTimeout(kill); cdp?.socket.close();}
  factory.kill('SIGTERM'); sites.close(); browserLog.end(); events.end();
}

for (const file of captured) await copyFile(file, path.join(output, path.basename(file)));
console.log(`Wrote ${captured.length} screenshots to ${path.relative(repoRoot, output)}/ (run: ${artifacts})`);
if (!process.argv.includes('--keep')) await rm(artifacts, {recursive: true, force: true});

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function seedFactory(directory) {
  const {openStore} = await import('../../factory/server/store.mjs');
  const store = await openStore(directory);
  const tasks = [
    ['Show download progress in the sidebar', 'todo', ['browser']],
    ['Mindmap: collapse branches', 'todo', ['whiteboard']],
    ['Remember split-pane sizes per tab', 'planning', ['browser']],
    ['Let agents attach PDFs to replies', 'ready_to_build', ['agents']],
    ['Export a whiteboard as a PDF', 'in_review', ['whiteboard']],
    ['Search tabs across workspaces', 'done', ['browser']],
  ];
  try {
    for (const [title, status, labels] of tasks) await store.session.dispatch('createTask', {id: crypto.randomUUID(), title,
      description: '', criteria: '', verification: '', repository: repoRoot, status, priority: 'medium', labels});
  } finally {await store.close();}
}
