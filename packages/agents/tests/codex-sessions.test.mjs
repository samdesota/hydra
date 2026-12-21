import test from 'node:test';
import net from 'node:net';
import {codexSessions} from '../adapters/codex-sessions.mjs';
import assert from 'node:assert/strict';
import {codexAdapter} from '../adapters/codex.mjs';
import {openStore} from '../server/store.mjs';
import {mkdtemp, rm} from 'node:fs/promises';

function runtime(config = {}, scenario = () => []) {
  const clients = [];
  const connect = () => {
    const calls = []; let turnId, closed = false, number = 0;
    const client = {calls, get healthy() {return !closed;}, close() {closed = true;}, notify() {}, respond() {},
      async request(method, params) {
        calls.push({method, params});
        if (method === 'initialize') return {userAgent: 'codex_cli_rs/0.160.1'};
        if (method === 'config/read') return {config};
        if (method.startsWith('thread/')) return {thread: {id: 'thread'}};
        if (method === 'turn/start') {turnId = `turn-${++number}`; return {turn: {id: turnId}};}
        return {};
      },
      async *messages() {
        for (const event of scenario(client)) yield {...event, params: {threadId: 'thread', turnId, ...event.params}};
        yield {method: 'turn/completed', params: {threadId: 'thread', turn: {id: turnId, status: 'completed'}}};
      },
    };
    clients.push(client); return client;
  };
  return {clients, connect};
}
const input = (id = 'session') => ({session: {id, model: '', resumeId: '', folders: []}, cwd: '/tmp', prompt: 'Hello', signal: new AbortController().signal});
const run = (adapter, ctx) => Array.fromAsync(adapter.run(ctx));
const websocketError = {method: 'error', params: {willRetry: true, error: {message: 'Reconnecting…', additionalDetails: 'websocket closed by server before response.completed'}}};

test('successful turns reuse one initialized process and loaded thread, with separate sessions isolated', async t => {
  const f = runtime(), adapter = codexAdapter(f.connect); t.after(() => adapter.close());
  const ctx = input(); await run(adapter, ctx); ctx.session.resumeId = 'thread'; await run(adapter, ctx);
  assert.equal(f.clients.length, 1); assert(f.clients[0].healthy);
  assert.equal(f.clients[0].calls.filter(x => x.method === 'initialize').length, 1);
  assert.equal(f.clients[0].calls.filter(x => x.method.startsWith('thread/')).length, 1);
  assert.equal(f.clients[0].calls.filter(x => x.method === 'turn/start').length, 2);
  await run(adapter, input('other')); assert.equal(f.clients.length, 2);
  await adapter.close(); assert(f.clients.every(c => !c.healthy));
});
test('explicit WebSocket failure persists HTTP preference across store and adapter restart without replay', async t => {
  const directory = await mkdtemp('/tmp/hydra-transport-state-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  let store = await openStore(directory);
  const first = runtime({}, () => [websocketError]), a = codexAdapter(first.connect), ctx = input();
  ctx.checkpoint = value => store.checkpoint('session', value);
  const events = await run(a, ctx);
  assert(events.some(e => e.id === 'transport-recovery'));
  assert.equal(first.clients[0].calls.filter(x => x.method === 'turn/start').length, 1);
  const saved = await store.checkpoint('session'); assert.equal(saved.transport, 'http'); assert(!JSON.stringify(saved).includes('token'));
  await a.close(); await store.close(); store = await openStore(directory);
  const second = runtime(), b = codexAdapter(second.connect); ctx.session.resumeId = 'thread';
  try {
    await run(b, ctx);
    const resume = second.clients[0].calls.find(x => x.method === 'thread/resume');
    assert.equal(resume.params.threadId, 'thread'); assert.equal(resume.params.modelProvider, 'hydra_http_openai');
    assert.equal(resume.params.config['model_providers.hydra_http_openai'].supports_websockets, false);
  } finally {await b.close(); await store.close();}
});
test('generic retries do not select HTTP; provider changes invalidate remembered preference', async t => {
  let saved;
  const f = runtime({}, () => [{method: 'error', params: {willRetry: true, error: {message: 'Rate limit exceeded'}}}]);
  const a = codexAdapter(f.connect); t.after(() => a.close());
  const ctx = {...input(), checkpoint: async value => {if (value) saved = value; return saved;}};
  await run(a, ctx); assert.equal(saved, undefined); await a.close();
  const failed = codexAdapter(runtime({}, () => [websocketError]).connect); await run(failed, ctx); await failed.close();
  const other = runtime({model_provider: 'custom', model_providers: {custom: {base_url: 'https://example.com/v1'}}});
  const b = codexAdapter(other.connect); t.after(() => b.close()); await run(b, ctx);
  assert.equal(other.clients[0].calls.find(x => x.method === 'thread/start').params.config, undefined);
});
test('dead processes and configuration changes recreate only at the next turn; idle pool is bounded', async t => {
  const f = runtime(), adapter = codexAdapter(f.connect, {maxIdle: 1}); t.after(() => adapter.close());
  const ctx = input(); await run(adapter, ctx); f.clients[0].close(); ctx.session.resumeId = 'thread';
  await run(adapter, ctx); assert.equal(f.clients.length, 2);
  assert(f.clients[1].calls.some(x => x.method === 'thread/resume'));
  ctx.session.folders = ['/tmp']; await run(adapter, ctx); assert.equal(f.clients.length, 3); assert(!f.clients[1].healthy);
  await run(adapter, input('other')); assert(!f.clients[2].healthy);
});
test('aborted turns discard their process and never issue a second turn/start', async () => {
  const abort = new AbortController();
  const f = runtime({}, () => {abort.abort(new Error('Stopped')); return [];});
  const adapter = codexAdapter(f.connect);
  await assert.rejects(run(adapter, {...input(), signal: abort.signal}), /Stopped/);
  assert(!f.clients[0].healthy); assert.equal(f.clients[0].calls.filter(x => x.method === 'turn/start').length, 1);
  await adapter.close();
});

test('changing approval mode replaces the pooled runtime and resumes with the new reviewer', async t => {
  const f = runtime(), adapter = codexAdapter(f.connect); t.after(() => adapter.close());
  const ctx = input(); await run(adapter, ctx);
  ctx.session.resumeId = 'thread'; ctx.session.approvalsReviewer = 'auto_review'; await run(adapter, ctx);
  assert.equal(f.clients.length, 2); assert.equal(f.clients[0].healthy, false);
  assert.equal(f.clients[1].calls.find(c => c.method === 'thread/resume').params.approvalsReviewer, 'auto_review');
  await run(adapter, ctx); assert.equal(f.clients.length, 2);
});
test('disabled guardian feature preserves manual review and surfaces the fallback', async t => {
  const f = runtime({features: {guardian_approval: false}}), adapter = codexAdapter(f.connect); t.after(() => adapter.close());
  const ctx = input(); ctx.session.approvalsReviewer = 'auto_review'; const events = await run(adapter, ctx);
  assert.equal(f.clients[0].calls.find(c => c.method === 'thread/start').params.approvalsReviewer, 'user');
  assert(events.some(e => e.id === 'auto-review-unavailable'));
});

test('pooled connector bridge rejects idle calls and activates fresh turn context', async t => {
  const f = runtime(); let config;
  const pool = codexSessions(options => {config = options.config; return f.connect();});
  t.after(() => pool.close());
  const tools = [{name: 'list_integrations', inputSchema: {type: 'object'}}];
  const ctx = {...input(), integrations: {tools, call: async () => 'first-turn'}};
  let lease = await pool.acquire(ctx);
  assert.ok(config['mcp_servers.hydra_integrations.tool_timeout_sec'] >= 3600, 'calls may wait for the user');
  const args = config['mcp_servers.hydra_integrations.args'];
  const call = () => new Promise((resolve, reject) => {
    const socket = net.createConnection(args[1]); let result = '';
    socket.setEncoding('utf8'); socket.on('error', reject);
    socket.on('connect', () => socket.write(JSON.stringify({token: args[2], method: 'call', name: 'list_integrations', arguments: {}}) + '\n'));
    socket.on('data', chunk => {result += chunk;}); socket.on('end', () => resolve(JSON.parse(result)));
  });
  assert.deepEqual(await call(), {result: 'first-turn'});
  await lease.release(true);
  assert.match((await call()).error, /No active/);
  lease = await pool.acquire({...ctx, integrations: {tools, call: async () => 'second-turn'}});
  assert.equal(f.clients.length, 1);
  assert.deepEqual(await call(), {result: 'second-turn'});
  await lease.release(true);
  await pool.close();
  await assert.rejects(call());
});

test('managed workspaces disable ancestor project instructions, attached projects retain defaults', async t => {
  const configs = [], f = runtime();
  const pool = codexSessions(options => {configs.push(options.config); return f.connect(options);});
  t.after(() => pool.close());
  const ctx = input(); ctx.session.managedWorkspace = true;
  const first = await pool.acquire(ctx); await first.release();
  assert.equal(configs[0].project_doc_max_bytes, 0);
  ctx.session.managedWorkspace = false;
  const second = await pool.acquire(ctx); await second.release();
  assert.equal(configs.length, 2);
  assert.equal(Object.hasOwn(configs[1], 'project_doc_max_bytes'), false);
  assert.ok(configs.every(config => !Object.hasOwn(config, 'web_search')), 'native web search setting applies');
});
test('Hydra system prompt is sent as developer instructions and a change starts a fresh thread', async t => {
  const f = runtime(), adapter = codexAdapter(f.connect); t.after(() => adapter.close());
  const ctx = {...input(), system: 'HYDRA ONE'}; await run(adapter, ctx);
  ctx.session.resumeId = 'thread'; ctx.system = 'HYDRA TWO'; await run(adapter, ctx);
  const starts = f.clients.flatMap(client => client.calls).filter(call => call.method.startsWith('thread/'));
  assert.deepEqual(starts.map(call => [call.method, call.params.developerInstructions]), [['thread/start', 'HYDRA ONE'], ['thread/resume', 'HYDRA TWO']]);
});
test('Codex reviews marked Hydra tools only with automatic review', async t => {
  const f = runtime(); let config;
  const pool = codexSessions(options => {config = options.config; return f.connect();}); t.after(() => pool.close());
  const tools = [{name: 'apps_list'}, {name: 'apps_apply', _meta: {'hydra/review': 'Runs code.'}}];
  for (const [approvalsReviewer, expected] of [['auto_review', 'prompt'], ['user', 'approve']]) {
    const ctx = {...input(), integrations: {tools, call: async () => ''}}; ctx.session.approvalsReviewer = approvalsReviewer;
    const lease = await pool.acquire(ctx);
    assert.equal(config['mcp_servers.hydra_integrations.tools.apps_list.approval_mode'], 'approve');
    assert.equal(config['mcp_servers.hydra_integrations.tools.apps_apply.approval_mode'], expected);
    await lease.release(false);
  }
});
