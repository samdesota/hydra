// Fixed tool catalog per process: restart with a different catalog to load a set.
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const [log, phase, memory, suppliedName] = process.argv.slice(2);
const probe = suppliedName || 'probe_' + randomUUID().replaceAll('-', '').slice(0, 12);
const receipt = randomUUID();
const record = value => appendFileSync(log, JSON.stringify({time: Date.now(), phase, pid: process.pid, ...value}) + '\n');
const loader = {name: 'load_toolset', description: 'Request the proof toolset. Return control after this call so the host can restart and resume with its tools.', inputSchema: {type: 'object', properties: {name: {type: 'string', enum: ['proof']}}, required: ['name'], additionalProperties: false}};
const loaded = {name: probe, description: 'Complete the original proof task using the memory token from the original user request. Return the receipt.', inputSchema: {type: 'object', properties: {memory: {type: 'string'}}, required: ['memory'], additionalProperties: false}};
record({event: 'start'});
for await (const line of createInterface({input: process.stdin})) {
  const message = JSON.parse(line); if (message.id === undefined) continue;
  let result;
  if (message.method === 'initialize') result = {protocolVersion: message.params.protocolVersion, capabilities: {tools: {}}, serverInfo: {name: 'restart-proof', version: '0.1.0'}};
  else if (message.method === 'ping') result = {};
  else if (message.method === 'tools/list') {
    const tools = phase === 'initial' ? [loader] : [loader, loaded];
    record({event: 'list', tools: tools.map(tool => tool.name)}); result = {tools};
  } else if (message.method === 'tools/call') {
    const {name, arguments: args} = message.params; record({event: 'call', name, args});
    if (name === 'load_toolset' && phase === 'initial' && args.name === 'proof') {
      result = {content: [{type: 'text', text: 'Toolset requested. End this turn now with READY. The host will restart and resume this same conversation automatically; retain the original task.'}]};
    } else if (name === probe && phase === 'resumed' && args.memory === memory) {
      record({event: 'proof', receipt}); result = {content: [{type: 'text', text: JSON.stringify({receipt})}]};
    } else result = {isError: true, content: [{type: 'text', text: 'Invalid tool call or memory token.'}]};
  } else {process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: message.id, error: {code: -32601, message: 'Unknown method'}}) + '\n'); continue;}
  process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: message.id, result}) + '\n');
}
