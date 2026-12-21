// Deliberately dependency-free: packaged beside the browser worker.
import net from 'node:net';
import readline from 'node:readline';
const [socketPath, token, idleMs] = process.argv.slice(2);
function rpc(value) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath); let data = '';
    socket.setEncoding('utf8'); // Calls may wait for the user; Hydra ends them with the turn.
    if (value.method !== 'call') socket.setTimeout(Number(idleMs), () => socket.destroy(new Error('Whiteboard request timed out.')));
    socket.on('error', reject);
    socket.on('connect', () => socket.write(JSON.stringify({token, ...value}) + '\n'));
    socket.on('data', chunk => {data += chunk; if (data.length > 30_000_000) socket.destroy(new Error('Oversized whiteboard response.'));});
    socket.on('end', () => {try {const result = JSON.parse(data); if (result.error) reject(new Error(result.error)); else resolve(result.result);} catch (error) {reject(error);}});
  });
}
const send = value => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...value}) + '\n');
async function callTool({id, params}) {
  let result;
  try {result = await rpc({method: 'call', name: params?.name, arguments: params?.arguments});}
  catch (error) {result = {isError: true, content: [{type: 'text', text: error.message}]};}
  send({id, result});
}
// Tool calls run one at a time, in order. Everything else is answered at once,
// so a call waiting for the user does not make this server look dead.
let calls = Promise.resolve();
const input = readline.createInterface({input: process.stdin});
for await (const line of input) {
  let message;
  try {
    if (line.length > 9_000_000) throw new Error('Oversized request.');
    message = JSON.parse(line);
    if (message.id === undefined) continue;
    if (message.method === 'tools/call') {const request = message; calls = calls.then(() => callTool(request)); continue;}
    let result;
    if (message.method === 'initialize') result = {protocolVersion: '2024-11-05', capabilities: {tools: {}}, serverInfo: {name: 'hydra-whiteboard', version: '1.0.0'}};
    else if (message.method === 'ping') result = {};
    else if (message.method === 'tools/list') result = {tools: await rpc({method: 'list'})};
    else {send({id: message.id, error: {code: -32601, message: 'Unknown method.'}}); continue;}
    send({id: message.id, result});
  } catch (error) {send({id: message?.id ?? null, error: {code: -32600, message: error.message}});}
}
