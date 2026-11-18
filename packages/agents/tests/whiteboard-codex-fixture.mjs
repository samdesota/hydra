// Deterministic model substitute; the production adapter, worker, MCP and storage run.
import {readFile, writeFile, access} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {markdownTable} from './conversation-browser.mjs';
if (process.argv.includes('app-server')) {
  const {fixtureServer} = await import('./codex-fixture-server.mjs');
  await fixtureServer();
  process.exit(0);
}
const root = process.env.HYDRA_AGENT_FIXTURE;
let prompt = ''; for await (const chunk of process.stdin) prompt += chunk;
assert.match(prompt, /You are having a conversation embedded in a Hydra whiteboard/);
const number = Number(await readFile(root + '/count', 'utf8').catch(() => '0')) + 1;
await writeFile(root + '/count', String(number));
const setting = name => JSON.parse(process.argv.find(arg => arg.startsWith(`mcp_servers.hydra_whiteboard.${name}=`)).split('=').slice(1).join('='));
const child = spawn(setting('command'), setting('args'), {stdio: ['pipe', 'pipe', 'inherit']});
const lines = createInterface({input: child.stdout}), pending = new Map(); let sequence = 0;
lines.on('line', line => {const message = JSON.parse(line); pending.get(message.id)?.(message.result); pending.delete(message.id);});
const request = (method, params) => new Promise(resolve => {const id = ++sequence; pending.set(id, resolve); child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');});
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
try {
  await request('initialize', {protocolVersion: '2024-11-05'});
  const tools = (await request('tools/list')).tools.map(tool => tool.name);
  for (const name of ['read_whiteboard', 'read_whiteboard_card', 'view_whiteboard_image', 'create_whiteboard_card', 'update_whiteboard_card', 'delete_whiteboard_card']) assert.ok(tools.includes(name), name);
  const index = JSON.parse((await request('tools/call', {name: 'read_whiteboard', arguments: {}})).content[0].text);
  const note = index.cards.find(card => card.kind === 'markdown');
  const result = await request('tools/call', {name: 'read_whiteboard_card', arguments: {id: note.id}});
  const content = JSON.parse(result.content[0].text).content;
  const image = index.cards.find(card => card.kind === 'image');
  if (image) assert.equal((await request('tools/call', {name: 'view_whiteboard_image', arguments: {id: image.id}})).content[1].type, 'image');
  assert.ok(index.self.width > 0 && index.self.height > 0);
  const call = async (name, args) => {
    const response = await request('tools/call', {name, arguments: args});
    assert.ok(!response.isError, JSON.stringify(response));
    return JSON.parse(response.content[0].text);
  };
  if (number === 1) {
    const note = await call('create_whiteboard_card', {kind: 'markdown', content: 'Temporary note', x: 100, y: 650, width: 340, height: 160});
    await call('update_whiteboard_card', {id: note.id, patch: {content: 'Updated by agent', x: 120}});
    assert.equal((await call('read_whiteboard_card', {id: note.id})).content, 'Updated by agent');
    await call('delete_whiteboard_card', {id: note.id});
    const html = await call('create_whiteboard_card', {kind: 'code', content: '<style>body{font:20px system-ui;background:#e9e3fb;padding:20px}</style><h2>Agent-created card</h2><p>Ready for launch.</p>', x: 100, y: 630, width: 340, height: 200});
    await writeFile(root + '/created-card.json', JSON.stringify(html.card));
  }
  await writeFile(root + `/context-${number}.json`, JSON.stringify({prompt, index, content}));
  emit({type: 'thread.started', thread_id: 'whiteboard-fixture'});
  emit({type: 'item.completed', item: {id: 'comment', type: 'agent_message', text: 'Reading the note next to this conversation and inspecting the mockup.'}});
  emit({type: 'item.completed', item: {id: 'tool', type: 'mcp_tool_call', server: 'hydra_whiteboard', tool: 'read_whiteboard_card', arguments: {id: note.id}, result, status: 'completed'}});
  emit({type: 'item.completed', item: {id: 'summary', type: 'reasoning', text: 'Checking the nearby note and mockup.'}});
  while (number === 1 && !await access(root + '/release').then(() => true, () => false)) await new Promise(resolve => setTimeout(resolve, 30));
  emit({type: 'item.completed', item: {id: 'answer', type: 'agent_message', text: `**The nearby note says:**\n\n${markdownTable}\n\n${content}\n\n` + 'The launch page should make the next step clear. Keep the headline short, show the product early, and give the primary action room to stand out.\n\n'.repeat(12)}});
  emit({type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}});
} finally {child.stdin.end(); lines.close(); child.kill();}
