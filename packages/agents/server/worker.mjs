import path from 'node:path';
import {openBoardStore} from '../../whiteboard/server/store.ts';
import {createBoardBridge} from '../../whiteboard/server/bridge.ts';
import readline from 'node:readline';
import {openStore} from './store.mjs';
import {createService} from './service.mjs';
import {createRequests} from './requests.mjs';
import {createConnectors} from './connectors/service.mjs';
import {adapters} from '../adapters/index.mjs';
import {openAgentEpubLibrary} from '../../epub/server/library.mjs';

// Only the browser owns stdin/stdout. There is no listening socket, port or daemon.
process.umask(0o077);
console.log = (...args) => console.error(...args);
const directory = process.argv[2];
if (!directory) throw new Error('Browser must supply the profile agent directory.');
const store = await openStore(directory);
const boardStore = await openBoardStore(path.join(directory, 'whiteboards'));
const boardRequest = createBoardBridge(value => boardStore.request(value));
const connectors = await createConnectors(store);
const epubLibrary = await openAgentEpubLibrary(path.join(directory, 'epubs'));
const service = await createService(store, adapters, boardStore.readBoard, boardStore.mutateCard, boardStore, connectors, [epubLibrary]);
const request = createRequests(store, service, epubLibrary);
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  const force = setTimeout(() => process.exit(0), 5000); force.unref();
  // Finish any accepted import/save before closing its durable storage.
  await tail; await service.close(); await connectors.close(); await boardStore.close(); await store.close(); process.exit(0);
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
      const result = await (typeof message.path === 'string' && message.path.startsWith('/whiteboards/') ? boardRequest(message) : request(message));
      process.stdout.write(JSON.stringify({result}) + '\n');
    } catch (error) {process.stdout.write(JSON.stringify({error: error.message}) + '\n');}
  });
});
input.on('close', () => {void close();});
