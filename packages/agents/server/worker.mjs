import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {createAppTools} from '../../app-kit/server/agent-tools.mjs';
import {createWriteStream} from 'node:fs';
import {createAppService} from '../../app-kit/server/service.ts';
import {createModuleRegistry} from '../../app-kit/server/modules.mjs';
import {isRemote} from '../../app-kit/server/remote-url.mjs';
import {openBoardStore} from '../../whiteboard/server/store.ts';
import {createBoardBridge} from '../../whiteboard/server/bridge.ts';
import readline from 'node:readline';
import {openStore, sessions} from './store.mjs';
import {NewerStorageError} from '../../app-kit/server/storage.ts';
import {openCdpSocket} from './browser-cdp.mjs';
import {createBrowserControl} from './browser-control.mjs';
import {imagePreview} from './image-preview.mjs';
import {createService} from './service.mjs';
import {createRequests} from './requests.mjs';
import {createModelSettings} from './model-settings.mjs';
import {configuredTitles} from './titles.mjs';
import {configuredDescriptions, createLinkPreview, tabScript} from './link-preview.mjs';
import {createModelClient} from './model-client.mjs';
import {createConnectors} from './connectors/service.mjs';
import {adapters} from '../adapters/index.mjs';
import {createLayoutHost, createTabLayout} from './tab-layout.mjs';
import {createAgentPage} from './agent-page.mjs';
import {openAgentEpubLibrary} from '../../epub/server/library.mjs';

// Only the browser owns stdin/stdout. There is no listening socket, port or daemon.
process.umask(0o077);
console.log = (...args) => console.error(...args);
const directory = process.argv[2];
if (!directory) throw new Error('Browser must supply the profile agent directory.');
// Data from a newer Hydra (docs/migrations.md in packages/browser) stays unreadable
// however often this restarts, so answer every request with the reason instead.
async function explain(error) {
  if (!(error instanceof NewerStorageError)) throw error;
  console.error(error);
  for await (const _ of readline.createInterface({input: process.stdin})) process.stdout.write(JSON.stringify({error: error.message}) + '\n');
  process.exit(0);
}
const store = await openStore(directory).catch(explain);
let service;
const boardStore = await openBoardStore(path.join(directory, 'whiteboards'), (copies, commit) => service.duplicate(copies, commit)).catch(explain);
const boardRequest = createBoardBridge(value => boardStore.request(value));
// A separate inherited pipe carries subscription notifications without blocking
// the existing serialized request/response socket. No network listener is used.
const appEvents = process.env.HYDRA_APP_EVENTS_FD ? createWriteStream('', {fd: Number(process.env.HYDRA_APP_EVENTS_FD)}) : undefined;
appEvents?.on('error', () => {void close();});
const modelSettings = createModelSettings(store.directory);
let hostBootstrap;
// Apps reach the user's configured models through an OpenAI-compatible fetch.
const apps = await createAppService(path.join(directory, 'apps'), event => {
  if (!appEvents) throw new Error('This browser needs the app subscription event bridge. Rebuild Hydra.');
  appEvents.write(JSON.stringify(event) + '\n');
}, {ai: {fetch: createModelClient(modelSettings).fetch},
  // Installed apps run Hydra's current bootstrap, built with this worker (app-kit/src/contract.ts).
  bootstrap: () => hostBootstrap ||= readFile(new URL('./app-kit/bootstrap.js', import.meta.url), 'utf8').catch(error => {hostBootstrap = undefined; throw error;})});
const appRequest = createBoardBridge(value => apps.request(value), '/apps');
// Installable modules (apps that contribute launcher and whiteboard entries) come
// from a registry folder. By default it is the `modules` folder of the Hydra
// checkout this worker was built from, or of Hydra's public Git repository in a
// release build; Settings › Modules can point elsewhere.
/* global HYDRA_MODULE_REPO */
const moduleRepo = typeof HYDRA_MODULE_REPO === 'string' ? HYDRA_MODULE_REPO : fileURLToPath(new URL('../../../', import.meta.url));
const modules = createModuleRegistry({directory: path.join(directory, 'apps'), kitDirectory: fileURLToPath(new URL('./app-kit', import.meta.url)), apps,
  defaultRegistry: isRemote(moduleRepo) ? {repo: moduleRepo, path: 'modules', branch: 'main'} : {repo: path.resolve(moduleRepo), path: 'modules'}, notify: event => appEvents?.write(JSON.stringify(event) + '\n')});
// Tab conversations change panes through the shell, woken over the same event pipe.
const layoutHost = createLayoutHost(event => {
  if (!appEvents) throw new Error('This browser needs the app subscription event bridge. Rebuild Hydra.');
  appEvents.write(JSON.stringify(event) + '\n');
});
// Conversation pages reach the shell through the worker (agent-page.mjs).
const agentPage = createAgentPage(layoutHost, event => {
  if (!appEvents) throw new Error('This browser needs the app subscription event bridge. Rebuild Hydra.');
  appEvents.write(JSON.stringify(event) + '\n');
});
// Conversation pages read new session events when told, instead of polling.
store.onEvents(sessionId => appEvents?.write(JSON.stringify({agentPageEvents: {sessionId}}) + '\n'));
// Agents operate web tabs over Hydra's private DevTools socket, scoped per conversation.
let cdp;
const browserControl = await createBrowserControl({
  connect: () => process.env.HYDRA_CDP_FD ? (cdp ||= openCdpSocket(Number(process.env.HYDRA_CDP_FD))) : undefined,
  host: layoutHost, title: async id => (await store.get(sessions, id))?.title || 'An agent', viewImage: imagePreview, apps,
  outputDirectory: path.join(directory, 'browser'),
  notify: event => {if (!appEvents) throw new Error('This browser needs the app subscription event bridge. Rebuild Hydra.'); appEvents.write(JSON.stringify(event) + '\n');},
});
const connectors = await createConnectors(store);
const epubLibrary = await openAgentEpubLibrary(path.join(directory, 'epubs'));
const appTools = createAppTools({directory: path.join(directory, 'apps'), kitDirectory: fileURLToPath(new URL('./app-kit', import.meta.url)), apps, readBoard: boardStore.readBoard, mutateCard: boardStore.mutateCard, viewImage: imagePreview});
service = await createService(store, adapters, boardStore.readBoard, boardStore.mutateCard, boardStore, connectors, [epubLibrary, appTools, createTabLayout(layoutHost), browserControl], process.env.HYDRA_AGENT_TITLES === 'off' ? undefined : configuredTitles(modelSettings), browserControl.readText);
const request = createRequests(store, service, epubLibrary, modelSettings);
// Whiteboard web link cards: page details, thumbnail and a brief AI description.
const linkPreview = createLinkPreview({inspect: (tabId, viewport) => browserControl.inspectTab(tabId, tabScript, viewport), describe: configuredDescriptions(modelSettings)});
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  const force = setTimeout(() => process.exit(0), 5000); force.unref();
  // Finish any accepted import/save before closing its durable storage.
  await tail; modules.close(); await service.close(); await browserControl.close(); await connectors.close(); await apps.close(); await boardStore.close(); await store.close(); process.exit(0);
}
process.on('SIGTERM', close); process.on('SIGINT', close);
process.stdout.on('error', close);
const input = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
let tail = Promise.resolve();
input.on('line', line => {
  tail = tail.then(async () => {
    try {
      if (line.length > 512 * 1024) throw new Error('Request too large.');
      const message = JSON.parse(line);
      const result = await (typeof message.path === 'string' && message.path.startsWith('/whiteboards/') ? boardRequest(message) : typeof message.path === 'string' && message.path.startsWith('/apps/') ? appRequest(message) : typeof message.path === 'string' && message.path.startsWith('/layout-host/') ? layoutHost.request(message) : typeof message.path === 'string' && message.path.startsWith('/agent-page/') ? agentPage.request(message) : typeof message.path === 'string' && message.path.startsWith('/browser-control/') ? browserControl.request(message) : typeof message.path === 'string' && (message.path === '/link-preview' || message.path.startsWith('/link-preview/')) ? linkPreview.request(message) : typeof message.path === 'string' && (message.path === '/modules' || message.path.startsWith('/modules/')) ? modules.request(message.path, message.body) : request(message));
      process.stdout.write(JSON.stringify({result}) + '\n');
    } catch (error) {process.stdout.write(JSON.stringify({error: error.message}) + '\n');}
  });
});
input.on('close', () => {void close();});
