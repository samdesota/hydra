import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {cardSchema} from '../../whiteboard/src/model.ts';
import {whiteboardTools, whiteboardContext} from '../server/whiteboard-context.mjs';
import {openWhiteboardMcp} from '../server/whiteboard-mcp.mjs';
import {openStore, turns} from '../server/store.mjs';
import {createService} from '../server/service.mjs';
import {codexAdapter} from '../adapters/codex.mjs';
import {anthropicAdapter} from '../adapters/anthropic.mjs';
import {openAdapter} from '../adapters/open.mjs';
function fixture() {
  const sessionId = randomUUID(), self = {id: randomUUID(), kind: 'conversation', sessionId, x: 0, y: 500, width: 500, height: 400, content: ''};
  const note = {id: randomUUID(), kind: 'markdown', x: 0, y: 0, width: 300, height: 200, content: 'Launch on Friday'};
  const asset = {id: randomUUID(), name: 'mockup.png', data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='};
  const image = {...note, id: randomUUID(), kind: 'image', x: 1000, y: 500, content: 'Mockup', assetId: asset.id};
  const board = {id: randomUUID(), title: 'Launch ideas', cards: [self, note, image], assets: [asset]};
  const binding = {boardId: board.id, cardId: self.id};
  const read = async id => id === board.id ? structuredClone(board) : undefined;
  return {sessionId, self, note, image, board, binding, read};
}
const parse = result => JSON.parse(result.content[0].text);
test('whiteboard tools read fresh scoped content, spatial references, pagination and actual images', async () => {
  const f = fixture(), context = await whiteboardContext(f.read, f.binding, f.sessionId);
  assert.match(context.overview, /Launch ideas/);
  // Tool guidance is stable system context; each message carries only the board snapshot.
  assert.doesNotMatch(context.overview, /create_whiteboard_card|load_toolset/);
  assert.match(context.guidance, /Do not create cards just to format a response/);
  assert.match(context.guidance, /load_toolset/);
  const index = parse(await context.call('read_whiteboard'));
  assert.equal(index.cards.find(c => c.id === f.note.id).relative, 'above');
  assert.equal(index.cards.find(c => c.id === f.image.id).relative, 'right');
  f.note.content = 'Updated ' + 'x'.repeat(13000);
  const first = parse(await context.call('read_whiteboard_card', {id: f.note.id}));
  assert.match(first.content, /^Updated/); assert.equal(first.nextOffset, 12000);
  assert.equal(parse(await context.call('read_whiteboard_card', {id: f.note.id, offset: first.nextOffset})).nextOffset, null);
  assert.equal((await context.call('view_whiteboard_image', {id: f.image.id})).content[1].data, 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=');
  for (let i = 0; i < 90; i++) f.board.cards.push({...f.note, id: randomUUID(), x: 5000 + i, content: `Far away ${i}`});
  const page = parse(await context.call('read_whiteboard', {query: 'Far away'}));
  assert.equal(page.total, 90); assert.equal(page.cards.length, 40); assert.equal(page.nextOffset, 40);
  assert.equal(parse(await context.call('read_whiteboard', {query: 'Far away', offset: 80})).cards.length, 10);
  await assert.rejects(context.call('read_whiteboard_card', {id: randomUUID()}), /not found/);
  await assert.rejects(context.call('read_whiteboard', {boardId: randomUUID()}), /Unrecognized/);
  await assert.rejects(context.call('write_whiteboard', {}), /Unknown/);
  f.board.cards = f.board.cards.filter(c => c.id !== f.self.id);
  await assert.rejects(context.call('read_whiteboard'), /no longer attached/);
});
test('stdio MCP exposes scoped text and image tools and loses access after turn cleanup', async t => {
  const f = fixture(), mutations = [];
  const context = await whiteboardContext(f.read, f.binding, f.sessionId, async (...args) => {mutations.push(args); return {id: f.note.id};}), bridge = await openWhiteboardMcp(context);
  const child = spawn(bridge.config.command, bridge.config.args, {stdio: ['pipe', 'pipe', 'inherit']});
  const lines = readline.createInterface({input: child.stdout}); let sequence = 0; const pending = new Map();
  lines.on('line', line => {const response = JSON.parse(line); pending.get(response.id)?.(response); pending.delete(response.id);});
  const request = (method, params) => new Promise(resolve => {const id = ++sequence; pending.set(id, resolve); child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');});
  t.after(() => {child.kill(); lines.close();});
  try {
    assert.ok((await request('initialize', {protocolVersion: '2024-11-05'})).result.capabilities.tools);
    assert.equal((await request('tools/list')).result.tools.length, 14);
    const result = await request('tools/call', {name: 'read_whiteboard_card', arguments: {id: f.note.id}});
    assert.equal(parse(result.result).content, 'Launch on Friday');
    assert.equal((await request('tools/call', {name: 'view_whiteboard_image', arguments: {id: f.image.id}})).result.content[1].type, 'image');
    const content = '<p>' + 'x'.repeat(100000) + '</p>';
    const created = await request('tools/call', {name: 'create_whiteboard_card', arguments: {kind: 'code', content, x: 0, y: 0, width: 400, height: 300}});
    assert.equal(parse(created.result).id, f.note.id);
    assert.equal(mutations[0][2].input.content, content);
    const browser = {kind: 'browser', content: 'https://example.com/research', x: 600, y: 0, width: 640, height: 480};
    const pane = await request('tools/call', {name: 'create_whiteboard_card', arguments: browser});
    assert.equal(pane.result.isError, undefined);
    assert.equal(parse(pane.result).id, f.note.id);
    assert.deepEqual(mutations[1], [f.binding, f.sessionId, {type: 'create', input: browser}]);
    bridge.deactivate();
    assert.equal((await request('tools/call', {name: 'read_whiteboard', arguments: {}})).result.isError, true);
    assert.equal((await request('tools/call', {name: 'create_whiteboard_card', arguments: browser})).result.isError, true);
    assert.equal(mutations.length, 2);
    const refreshed = await whiteboardContext(f.read, f.binding, f.sessionId);
    f.note.content = 'Fresh turn context';
    bridge.activate(refreshed);
    assert.equal(parse((await request('tools/call', {name: 'read_whiteboard_card', arguments: {id: f.note.id}})).result).content, 'Fresh turn context');
  } finally {await bridge.close();}
  assert.equal((await request('tools/call', {name: 'read_whiteboard', arguments: {}})).result.isError, true);
});
test('a tool call may outlast the idle limit while the user decides, and the server stays responsive', async t => {
  const answer = Promise.withResolvers(), order = [];
  const bridge = await openWhiteboardMcp({tools: [], call: async name => {order.push(name); return name === 'slow' ? answer.promise : name;}}, {idleMs: 300});
  const child = spawn(bridge.config.command, bridge.config.args, {stdio: ['pipe', 'pipe', 'inherit']});
  const lines = readline.createInterface({input: child.stdout}), replies = new Map(), waiting = new Map();
  lines.on('line', line => {const {id, result} = JSON.parse(line); replies.set(id, result); waiting.get(id)?.(result);});
  const send = (id, method, name) => {child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params: {name}}) + '\n'); return new Promise(resolve => waiting.set(id, resolve));};
  t.after(async () => {child.kill(); lines.close(); await bridge.close();});
  const slow = send(1, 'tools/call', 'slow'), next = send(2, 'tools/call', 'next');
  await send(3, 'ping');
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(replies.has(1), false); assert.deepEqual(order, ['slow'], 'calls stay in order');
  answer.resolve('approved');
  assert.equal(await slow, 'approved'); assert.equal(await next, 'next');
});
test('session binding survives restart, refreshes each turn, deduplicates and rejects reattachment', async t => {
  const f = fixture(), directory = await mkdtemp('/tmp/hydra-board-session-');
  let store = await openStore(directory), seen = [];
  const adapters = {open: {async *run({prompt, whiteboard}) {seen.push({prompt, overview: whiteboard.overview}); yield {type: 'final', text: parse(await whiteboard.call('read_whiteboard_card', {id: f.note.id})).content};}}};
  let service = await createService(store, adapters, f.read);
  t.after(async () => {await service.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  async function settled(id) {for (let i = 0; i < 200; i++) {const turn = await store.get(turns, id); if (turn?.status !== 'running') return turn; await new Promise(r => setTimeout(r, 10));} throw new Error('Timed out');}
  const input = {sessionId: f.sessionId, id: randomUUID(), provider: 'open', model: 'fixture', folders: [], prompt: 'Read the note above', whiteboard: f.binding};
  await service.create(input); assert.equal((await settled(input.id)).final, 'Launch on Friday');
  assert.equal((await store.get(turns, input.id)).prompt, input.prompt);
  await service.create(input); assert.equal(seen.length, 1);
  await service.close(); await store.close(); store = await openStore(directory); service = await createService(store, adapters, f.read);
  f.note.content = 'Launch on Monday'; const next = randomUUID();
  await service.send(f.sessionId, {id: next, prompt: 'What changed?'});
  assert.equal((await settled(next)).final, 'Launch on Monday'); assert.match(seen[1].overview, /Monday/);
  await assert.rejects(service.create({...input, id: randomUUID(), whiteboard: undefined}), /different context/);
  f.self.sessionId = randomUUID(); const invalid = randomUUID();
  await service.send(f.sessionId, {id: invalid, prompt: 'Read'});
  assert.equal((await settled(invalid)).status, 'failed'); assert.equal(seen.length, 2);
});
test('all adapters supply board context and mutation tools with no filesystem folder', async () => {
  const f = fixture(), mutations = [], whiteboard = await whiteboardContext(f.read, f.binding, f.sessionId, async (...args) => {mutations.push(args); return {id: f.note.id};});
  whiteboard.mcp = {command: '/node', args: ['/bridge', '/socket', 'token']};
  const input = {session: {model: 'test', folders: [], resumeId: ''}, prompt: 'The note above?', cwd: '/tmp', signal: new AbortController().signal, whiteboard};
  let config, codexPrompt, claude;
  await Array.fromAsync(codexAdapter(options => {config = options; return {
    request: async (method, params) => {if (method === 'turn/start') codexPrompt = params.input[0].text; return {thread: {id: 't'}, turn: {id: 'u'}};},
    notify() {}, close() {}, async *messages() {yield {method: 'turn/completed', params: {turn: {id: 'u', status: 'completed'}}};},
  };}).run(input));
  assert.equal(config.config['mcp_servers.hydra_whiteboard.command'], '/node'); assert.match(codexPrompt, /Launch ideas/);
  await Array.fromAsync(anthropicAdapter(options => {claude = options; return (async function* () {yield {type: 'result', subtype: 'success', result: 'Done'};})();}).run(input));
  assert.equal(claude.options.mcpServers.hydra_whiteboard.command, '/node'); assert.deepEqual(claude.options.tools, {type: 'preset', preset: 'claude_code'});
  assert.equal((await claude.options.canUseTool('mcp__hydra_whiteboard__read_whiteboard', {})).behavior, 'allow');
  assert.equal((await claude.options.canUseTool('mcp__hydra_whiteboard__create_whiteboard_card', {})).behavior, 'allow');
  assert.equal((await claude.options.canUseTool('mcp__hydra_whiteboard__unknown_tool', {})).behavior, 'deny');
  let count = 0;
  await Array.fromAsync(openAdapter('http://fixture', async (_url, options) => {
    const body = JSON.parse(options.body); assert.equal(body.tools.length, 14);
    if (++count === 1) {assert.match(body.messages.at(-1).content, /Launch ideas/); return new Response(JSON.stringify({message: {tool_calls: [{function: {name: 'view_whiteboard_image', arguments: {id: f.image.id}}}]}, done: true}) + '\n');}
    if (count === 2) {
      assert.deepEqual(body.messages.at(-1).images, ['iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=']);
      return new Response(JSON.stringify({message: {tool_calls: [{function: {name: 'update_whiteboard_card', arguments: {id: f.note.id, patch: {content: 'Updated'}}}}]}, done: true}) + '\n');
    }
    return new Response(JSON.stringify({message: {content: 'Seen'}, done: true}) + '\n');
  }).run({...input, checkpoint: async value => value || []}));
  assert.equal(count, 3); assert.equal(mutations[0][2].type, 'update');
});

test('mutation tools validate arguments, pass trusted binding, and expose own bounds', async () => {
  const f = fixture(), calls = [];
  const context = await whiteboardContext(f.read, f.binding, f.sessionId, async (...args) => {calls.push(args); return {id: f.note.id};});
  assert.deepEqual(parse(await context.call('read_whiteboard')).self,
    {id: f.self.id, x: f.self.x, y: f.self.y, width: f.self.width, height: f.self.height});
  const input = {kind: 'markdown', content: 'New note', x: 600, y: 0, width: 300, height: 200};
  await context.call('create_whiteboard_card', input);
  await context.call('update_whiteboard_card', {id: f.note.id, patch: {x: 800}});
  await context.call('delete_whiteboard_card', {id: f.note.id});
  assert.deepEqual(calls[0], [f.binding, f.sessionId, {type: 'create', input}]);
  assert.equal(calls.length, 3);
  await assert.rejects(context.call('create_whiteboard_card', {...input, boardId: randomUUID()}), /Unrecognized/);
  await assert.rejects(context.call('create_whiteboard_card', {...input, kind: 'conversation'}));
  await assert.rejects(context.call('update_whiteboard_card', {id: f.note.id, patch: {sessionId: randomUUID()}}));
  await assert.rejects(context.call('update_whiteboard_card', {id: f.note.id, patch: {}}));
  f.self.sessionId = randomUUID();
  await assert.rejects(context.call('delete_whiteboard_card', {id: f.note.id}), /no longer attached/);
  assert.equal(calls.length, 3);
});

test('published create schema covers exactly every non-conversation card kind', () => {
  const schema = whiteboardTools.find(tool => tool.name === 'create_whiteboard_card').inputSchema;
  assert.deepEqual([...schema.properties.kind.enum].sort(),
    cardSchema.shape.kind.options.filter(kind => kind !== 'conversation').sort());
});

test('direct card reads resolve only the target and conversation binding, and revoke immediately', async () => {
  const f = fixture(); let boardReads = 0, cardReads = 0;
  const context = await whiteboardContext(async id => {boardReads++; return f.read(id);}, f.binding, f.sessionId, undefined, {
    async readCards(ids) {cardReads++; return ids.map(id => f.board.cards.find(card => card.id === id));},
  });
  assert.equal(boardReads, 1, 'Overview reads the board once');
  f.note.content = 'Fresh content';
  assert.equal(parse(await context.call('read_whiteboard_card', {id: f.note.id})).content, 'Fresh content');
  assert.equal(boardReads, 1, 'Reading one card never fetches the full board');
  assert.equal(cardReads, 1);
  await assert.rejects(context.call('read_whiteboard_card', {id: randomUUID()}), /not found/);
  f.self.sessionId = randomUUID();
  await assert.rejects(context.call('read_whiteboard_card', {id: f.note.id}), /no longer attached/);
});

test('mindmap agent reads report automatic bounds and the editable tree', async () => {
  const f = fixture();
  f.note.kind = 'mindmap';
  f.note.content = JSON.stringify({nodes: [{id: 'root', label: 'Plan', parent: null}, {id: 'child', label: 'Research', parent: 'root'}]});
  const context = await whiteboardContext(f.read, f.binding, f.sessionId);
  const card = parse(await context.call('read_whiteboard_card', {id: f.note.id}));
  const index = parse(await context.call('read_whiteboard'));
  assert.equal(card.width, 700); assert.equal(card.height, 300);
  assert.equal(index.cards.find(c => c.id === f.note.id).width, 700);
  assert.equal(card.content, f.note.content);
});

test('agents read transcripts of other conversations on the same board only', async t => {
  const f = fixture(), directory = await mkdtemp('/tmp/hydra-board-transcript-');
  const store = await openStore(directory);
  const other = {...f.self, id: randomUUID(), sessionId: randomUUID(), x: 800, content: 'Brain harmonics'};
  const foreignBoard = {id: randomUUID(), title: 'Elsewhere', cards: [{...f.self, id: randomUUID(), sessionId: randomUUID()}], assets: []};
  // A card on this board that points at a session bound to another board.
  const forged = {...foreignBoard.cards[0], id: randomUUID(), x: 1600};
  const unstarted = {...f.self, id: randomUUID(), sessionId: undefined, x: 2400, content: 'Draft'};
  f.board.cards.push(other, forged, unstarted);
  const read = async id => id === f.board.id ? structuredClone(f.board) : id === foreignBoard.id ? structuredClone(foreignBoard) : undefined;
  const results = [];
  const adapters = {open: {async *run({prompt, whiteboard}) {
    if (prompt.startsWith('Read ')) {
      const id = prompt.slice(5);
      try {results.push(parse(await whiteboard.call('read_whiteboard_conversation', {id})));} catch (error) {results.push(error.message);}
      yield {type: 'final', text: 'done'}; return;
    }
    yield {type: 'final', text: 'Answer: ' + 'x'.repeat(13000)};
  }}};
  const service = await createService(store, adapters, read);
  t.after(async () => {await service.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  async function settled(id) {for (let i = 0; i < 200; i++) {const turn = await store.get(turns, id); if (turn?.status !== 'running') return turn; await new Promise(r => setTimeout(r, 10));} throw new Error('Timed out');}
  async function run(sessionId, cardId, boardId, prompt) {
    const id = randomUUID();
    await service.create({sessionId, id, provider: 'open', model: 'fixture', folders: [], prompt, whiteboard: {boardId, cardId}});
    assert.equal((await settled(id)).status, 'completed');
  }
  await run(other.sessionId, other.id, f.board.id, 'What is new in brain harmonics?');
  await run(foreignBoard.cards[0].sessionId, foreignBoard.cards[0].id, foreignBoard.id, 'Secret elsewhere');
  for (const id of [other.id, forged.id, unstarted.id, f.note.id, f.self.id]) await run(f.sessionId, f.self.id, f.board.id, 'Read ' + id);
  const [transcript, foreign, empty, note, own] = results;
  assert.equal(transcript.turnCount, 1);
  assert.match(transcript.content, /^## Turn 1\n\nUser:\nWhat is new in brain harmonics\?\n\nAssistant:\nAnswer: x/);
  assert.equal(transcript.nextOffset, 12000);
  assert.match(foreign, /not attached to this whiteboard/);
  assert.deepEqual([empty.turnCount, empty.content, empty.title], [0, '', 'Draft']);
  assert.match(note, /not a conversation/);
  assert.match(own, /your own conversation/);
  // Pages continue from nextOffset through the direct context API.
  const context = await whiteboardContext(read, {boardId: f.board.id, cardId: f.self.id}, f.sessionId, undefined, undefined,
    async id => id === other.sessionId ? {title: 'Brain harmonics', turns: await store.sessionTurns(id)} : undefined);
  const rest = parse(await context.call('read_whiteboard_conversation', {id: other.id, offset: 12000}));
  assert.equal(rest.nextOffset, null); assert.ok(rest.content.length > 0);
});

test('agents read the live page text of browser cards on their board', async () => {
  const f = fixture(), card = {...f.note, id: randomUUID(), kind: 'browser', content: 'https://example.com/paper', width: 640, height: 480};
  f.board.cards.push(card);
  let page = {url: 'https://example.com/paper#abstract', title: 'Paper', text: 'Abstract ' + 'x'.repeat(13000), truncated: false};
  const asked = [];
  const context = await whiteboardContext(f.read, f.binding, f.sessionId, undefined, undefined, undefined, async id => {asked.push(id); return page;});
  const read = async args => parse(await context.call('read_whiteboard_browser_page', args));
  const first = await read({id: card.id});
  assert.match(first.content, /^Abstract/);
  assert.deepEqual([first.url, first.title, first.loaded, first.nextOffset], [page.url, 'Paper', true, 12000]);
  const rest = await read({id: card.id, offset: 12000});
  assert.equal(first.content + rest.content, page.text); assert.equal(rest.nextOffset, null);
  assert.match(parse(await context.call('read_whiteboard_card', {id: card.id})).note, /read_whiteboard_browser_page/);
  page = {url: card.content, title: '', text: '', truncated: false};
  assert.match((await read({id: card.id})).note, /no readable text/);
  page = undefined;
  const unloaded = await read({id: card.id});
  assert.equal(unloaded.loaded, false); assert.equal(unloaded.url, card.content); assert.match(unloaded.note, /not loaded/);
  page = {url: 'chrome://settings/', unsupported: true};
  await assert.rejects(read({id: card.id}), /Only web pages/);
  const count = asked.length;
  await assert.rejects(read({id: f.note.id}), /not a browser pane/);
  await assert.rejects(read({id: randomUUID()}), /not found/);
  assert.equal(asked.length, count, 'pages outside this board are never read');
});
