// Deliberately dependency-free: packaged beside the browser worker.
import net from 'node:net';
import readline from 'node:readline';
const [socketPath, token] = process.argv.slice(2);
function rpc(value) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath); let data = '';
    socket.setEncoding('utf8'); socket.setTimeout(60000, () => socket.destroy(new Error('Whiteboard request timed out.')));
    socket.on('error', reject);
    socket.on('connect', () => socket.write(JSON.stringify({token, ...value}) + '\n'));
    socket.on('data', chunk => {data += chunk; if (data.length > 30_000_000) socket.destroy(new Error('Oversized whiteboard response.'));});
    socket.on('end', () => {try {const result = JSON.parse(data); if (result.error) reject(new Error(result.error)); else resolve(result.result);} catch (error) {reject(error);}});
  });
}
const input = readline.createInterface({input: process.stdin});
for await (const line of input) {
  let message;
  try {
    if (line.length > 9_000_000) throw new Error('Oversized request.');
    message = JSON.parse(line);
    if (message.id === undefined) continue;
    let result;
    if (message.method === 'initialize') result = {protocolVersion: '2024-11-05', capabilities: {tools: {}}, serverInfo: {name: 'hydra-whiteboard', version: '1.0.0'}};
    else if (message.method === 'ping') result = {};
    else if (message.method === 'tools/list') result = {tools: await rpc({method: 'list'})};
    else if (message.method === 'tools/call') {
      try {result = await rpc({method: 'call', name: message.params?.name, arguments: message.params?.arguments});}
      catch (error) {result = {isError: true, content: [{type: 'text', text: error.message}]};}
    } else {process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: message.id, error: {code: -32601, message: 'Unknown method.'}}) + '\n'); continue;}
    process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: message.id, result}) + '\n');
  } catch (error) {process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: message?.id ?? null, error: {code: -32600, message: error.message}}) + '\n');}
}
