import readline from 'node:readline';
import {openStore} from './store.mjs';
import {createService} from './service.mjs';
import {createRequests} from './requests.mjs';
import {adapters} from '../adapters/index.mjs';

// Only the browser owns stdin/stdout. There is no listening socket, port or daemon.
process.umask(0o077);
console.log = (...args) => console.error(...args);
const directory = process.argv[2];
if (!directory) throw new Error('Browser must supply the profile agent directory.');
const store = await openStore(directory);
const service = await createService(store, adapters);
const request = createRequests(store, service);
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  const force = setTimeout(() => process.exit(0), 5000); force.unref();
  await service.close(); await store.close(); process.exit(0);
}
process.on('SIGTERM', close); process.on('SIGINT', close);
process.stdout.on('error', close);
const input = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
let tail = Promise.resolve();
input.on('line', line => {
  tail = tail.then(async () => {
    try {
      if (line.length > 512 * 1024) throw new Error('Request too large.');
      process.stdout.write(JSON.stringify({result: await request(JSON.parse(line))}) + '\n');
    } catch (error) {process.stdout.write(JSON.stringify({error: error.message}) + '\n');}
  });
});
input.on('close', () => {void close();});
