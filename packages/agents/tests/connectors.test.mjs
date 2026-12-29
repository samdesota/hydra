import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {openStore, connections, sessionConnections, sessions} from '../server/store.mjs';
import {createConnectors} from '../server/connectors/service.mjs';
import {googleConnector, googleManifest} from '../server/connectors/google.mjs';
import {googleAuth} from '../server/connectors/google-auth.mjs';
import {createService} from '../server/service.mjs';
import {createRequests} from '../server/requests.mjs';
import {codexAdapter} from '../adapters/codex.mjs';
import {anthropicAdapter} from '../adapters/anthropic.mjs';
import {openAdapter} from '../adapters/open.mjs';

const parse = result => JSON.parse(result.content[0].text);
const method = (name, httpMethod = 'GET') => ({id: `gmail.users.messages.${name}`, path: 'gmail/v1/users/{userId}/messages', httpMethod,
  scopes: [googleManifest.scope], description: 'Search messages by query', parameters: {userId: {type: 'string', location: 'path', required: true}, q: {type: 'string', location: 'query'}, maxResults: {type: 'integer', location: 'query'}}});
const document = {methods: {list: method('list'), send: method('send', 'POST'), unsafe: {...method('bad'), path: 'https://evil.test/{userId}'}}};
async function fixture(t) {
  const directory = await mkdtemp('/tmp/hydra-connectors-'), store = await openStore(directory);
  const calls = [], credentials = new Map(); let refreshes = 0;
  const request = async (url, options) => {
    calls.push({url: String(url), options});
    return new Response(JSON.stringify(String(url).includes('discovery') ? document : {messages: [{id: 'abc'}]}));
  };
  const auth = {status: () => ({configured: true}), token: async () => {refreshes++; return 'private-token';}, revoke: async () => {}, close() {}};
  const manager = await createConnectors(store, {request, auth, vault: {remove: async id => credentials.delete(id)}});
  const sessionId = randomUUID(), connectionId = randomUUID();
  await store.transact(async tx => {
    await tx.insert(connections, {id: connectionId, connectorId: googleManifest.id, email: 'reader@example.com', state: 'connected'});
    await tx.insert(sessionConnections, {id: sessionId, connectionIds: [connectionId]});
  });
  t.after(async () => {await manager.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  return {directory, store, manager, sessionId, connectionId, calls, request, refreshes: () => refreshes};
}
test('lazy discovery, bounded read execution, strict schema and write rejection', async t => {
  const f = await fixture(t), context = f.manager.context(f.sessionId, new AbortController().signal);
  assert.deepEqual(context.tools.map(t => t.name), ['list_integrations', 'load_integration', 'call_integration_tool']);
  assert.equal(f.calls.length, 0);
  assert.equal(parse(await context.call('list_integrations', {}))[0].account, 'reader@example.com');
  assert.equal(f.calls.length, 0);
  const loaded = parse(await context.call('load_integration', {connectionId: f.connectionId}));
  assert.equal(loaded.tools.length, 1); assert.equal(loaded.tools[0].name, 'gmail.users.messages.list');
  assert.equal(f.calls.length, 1); assert.equal(f.refreshes(), 0);
  const result = await context.call('call_integration_tool', {handle: loaded.tools[0].handle, arguments: {q: 'receipts'}});
  assert.equal(parse(result).result.messages[0].id, 'abc');
  assert.match(f.calls.at(-1).url, /users\/me\/messages\?q=receipts&maxResults=20/);
  assert.equal(f.calls.at(-1).options.headers.Authorization, 'Bearer private-token');
  assert.ok(!JSON.stringify(result).includes('private-token'));
  await assert.rejects(context.call('call_integration_tool', {handle: loaded.tools[0].handle, arguments: {maxResults: 500}}));
  await assert.rejects(context.call('call_integration_tool', {handle: loaded.tools[0].handle, arguments: {userId: 'other@example.com'}}));
  await assert.rejects(context.call('call_integration_tool', {handle: 'gmail.users.messages.send', arguments: {}}));
});
test('handles cannot cross turns or sessions; disconnect and cancelled turns deny execution', async t => {
  const f = await fixture(t), abort = new AbortController(), context = f.manager.context(f.sessionId, abort.signal);
  const handle = parse(await context.call('load_integration', {connectionId: f.connectionId})).tools[0].handle;
  await assert.rejects(f.manager.context(randomUUID(), abort.signal).call('load_integration', {connectionId: f.connectionId}), /access changed/);
  await assert.rejects(f.manager.context(f.sessionId, abort.signal).call('call_integration_tool', {handle, arguments: {}}), /Unknown tool handle/);
  await f.manager.request([f.connectionId, 'disconnect'], {});
  await assert.rejects(context.call('call_integration_tool', {handle, arguments: {}}), /unavailable/);
  assert.equal(parse(await context.call('list_integrations', {})).length, 0);
  abort.abort(); await assert.rejects(context.call('list_integrations', {}));
});
test('second connector uses the same generic dispatcher without provider changes', async t => {
  const f = await fixture(t);
  const adapter = {manifest: {id: 'fixture.notes', name: 'Notes', capabilities: ['Read notes']},
    discover: async () => [{name: 'find_notes', description: 'Find notes', effect: 'read', inputSchema: {type: 'object'}}, {name: 'delete_notes', effect: 'write'}],
    execute: async () => ({note: 'Fixture'})};
  await f.store.transact(tx => tx.update(connections, [f.connectionId], {connectorId: adapter.manifest.id}));
  const manager = await createConnectors(f.store, {adapter, vault: {}, auth: {token: async () => 'fixture', close() {}}});
  const context = manager.context(f.sessionId, new AbortController().signal);
  const tools = parse(await context.call('load_integration', {connectionId: f.connectionId})).tools;
  assert.equal(tools.length, 1); assert.equal(tools[0].name, 'find_notes');
  assert.equal(parse(await context.call('call_integration_tool', {handle: tools[0].handle, arguments: {}})).result.note, 'Fixture');
});
test('grants persist with session creation and can be removed through request boundary', async t => {
  const f = await fixture(t); let seen; const finished = Promise.withResolvers();
  const service = await createService(f.store, {open: {run: async function* ({integrations}) {seen = parse(await integrations.call('list_integrations', {})); finished.resolve(); yield {type: 'final', text: 'Done'};}}}, undefined, undefined, undefined, f.manager);
  t.after(() => service.close());
  const sessionId = randomUUID();
  await service.create({sessionId, id: randomUUID(), provider: 'open', model: 'fixture', prompt: 'Search', folders: [], connectionIds: [f.connectionId]});
  await finished.promise; await service.close(); assert.equal(seen[0].connectionId, f.connectionId);
  assert.deepEqual(await f.manager.getGrants(sessionId), [f.connectionId]);
  const context = f.manager.context(sessionId, new AbortController().signal);
  const handle = parse(await context.call('load_integration', {connectionId: f.connectionId})).tools[0].handle;
  const request = createRequests(f.store, service);
  await request({path: `/sessions/${sessionId}/accounts`, body: {connectionIds: []}});
  await assert.rejects(context.call('call_integration_tool', {handle, arguments: {}}), /access changed/);
  assert.deepEqual(await request({path: `/sessions/${sessionId}/accounts`}), []);
  await assert.rejects(request({path: `/sessions/${randomUUID()}/accounts`, body: {connectionIds: [f.connectionId]}}), /not found/);
});
test('all model adapters expose generic integration tools without read approval, except gated ones', async () => {
  const integrations = {tools: [{name: 'list_integrations', description: 'List accounts', inputSchema: {type: 'object'}}, {name: 'browser_request_tab', description: 'Ask', inputSchema: {type: 'object'}, requiresApproval: true}], mcp: {command: '/node', args: ['/bridge']}, call: async () => ({content: [{type: 'text', text: '[]'}]})};
  const input = {session: {model: 'fixture', folders: [], resumeId: ''}, prompt: 'Find accounts', cwd: '/tmp', signal: new AbortController().signal, integrations};
  let config, claude;
  await Array.fromAsync(codexAdapter(options => {config = options.config; return {request: async () => ({thread: {id: 't'}, turn: {id: 'u'}}), notify() {}, close() {}, async *messages() {yield {method: 'turn/completed', params: {turn: {id: 'u', status: 'completed'}}};}};}).run(input));
  assert.equal(config['mcp_servers.hydra_integrations.tools.list_integrations.approval_mode'], 'approve');
  assert.deepEqual(config['mcp_servers.hydra_integrations.enabled_tools'], ['list_integrations', 'browser_request_tab']);
  assert.equal(config['mcp_servers.hydra_integrations.tools.browser_request_tab.approval_mode'], 'prompt');
  await Array.fromAsync(anthropicAdapter(options => {claude = options; return (async function* () {yield {type: 'result', subtype: 'success', result: 'Done'};})();}).run(input));
  assert.equal((await claude.options.canUseTool('mcp__hydra_integrations__list_integrations', {})).behavior, 'allow');
  assert.equal((await claude.options.canUseTool('mcp__hydra_integrations__send', {})).behavior, 'deny');
  let count = 0;
  const events = await Array.fromAsync(openAdapter('http://fixture', async (_url, options) => {
    const body = JSON.parse(options.body); assert.deepEqual(body.tools.map(t => t.function.name), ['list_integrations', 'browser_request_tab']);
    return new Response(JSON.stringify({message: ++count === 1 ? {tool_calls: [{function: {name: 'list_integrations', arguments: {}}}]} : {content: 'Done'}, done: true}) + '\n');
  }).run({...input, checkpoint: async value => value || []}));
  assert.equal(events.some(event => event.type === 'approval'), false); assert.equal(count, 2);
});
test('Google OAuth validates state, uses PKCE, keeps tokens out of UI, and refreshes from vault', async t => {
  if (process.platform !== 'darwin') return t.skip('Desktop OAuth MVP is macOS only');
  const directory = await mkdtemp('/tmp/hydra-oauth-');
  const clientFile = directory + '/client.json'; await writeFile(clientFile, JSON.stringify({installed: {client_id: 'fixture.apps.googleusercontent.com', client_secret: 'public-client-secret'}}));
  const saved = new Map(), vault = {get: async id => saved.get(id), set: async (id, value) => saved.set(id, value)};
  const calls = []; let account;
  const auth = await googleAuth(directory, vault, async (email, token) => {account = email; await vault.set('account', token);}, async (url, options) => {
    calls.push({url, options});
    return new Response(JSON.stringify(url.includes('/profile') ? {emailAddress: 'sam@example.com'} : {access_token: 'secret-access', refresh_token: 'secret-refresh', scope: googleManifest.scope, expires_in: 3600}));
  });
  t.after(async () => {auth.close(); await rm(directory, {recursive: true, force: true});});
  await auth.configure(clientFile);
  const {url} = await auth.begin(), authorization = new URL(url), redirect = authorization.searchParams.get('redirect_uri');
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorization.searchParams.get('scope'), googleManifest.scope);
  assert.equal((await fetch(redirect + '?state=invalid&code=abc')).status, 400); assert.equal(calls.length, 0);
  const response = await fetch(redirect + '?state=' + authorization.searchParams.get('state') + '&code=abc');
  assert.equal(response.status, 200); assert.equal(account, 'sam@example.com');
  assert.ok(!JSON.stringify(auth.status()).includes('secret')); assert.ok(!url.includes('secret'));
  assert.equal(calls[0].options.body.get('code_verifier').length, 43);
  assert.equal(await auth.token('account'), 'secret-access'); assert.equal(calls.length, 2);
  saved.get('account').expiresAt = 0;
  assert.equal(await auth.token('account'), 'secret-access'); assert.equal(calls[2].options.body.get('grant_type'), 'refresh_token');
});
test('Google errors and oversized results are bounded and do not expose token response bodies', async () => {
  const bad = googleConnector(async () => new Response('private-token', {status: 403}));
  await assert.rejects(bad.discover(), error => !error.message.includes('private-token') && /denied/.test(error.message));
  const large = googleConnector(async () => new Response('x'.repeat(2_000_001)));
  await assert.rejects(large.discover(), /too large/);
});

test('connection metadata and grants survive restart without persisting credentials', async t => {
  const directory = await mkdtemp('/tmp/hydra-connectors-restart-'); let store = await openStore(directory);
  t.after(async () => {await store.close(); await rm(directory, {recursive: true, force: true});});
  const id = randomUUID(), sessionId = randomUUID();
  await store.transact(async tx => {
    await tx.insert(connections, {id, connectorId: googleManifest.id, email: 'persist@example.com', state: 'connected'});
    await tx.insert(sessionConnections, {id: sessionId, connectionIds: [id]});
  });
  await store.close(); store = await openStore(directory);
  const manager = await createConnectors(store, {vault: {}, auth: {status: () => ({}), close() {}}});
  assert.deepEqual(await manager.getGrants(sessionId), [id]);
  const context = manager.context(sessionId, new AbortController().signal);
  assert.equal(parse(await context.call('list_integrations', {}))[0].account, 'persist@example.com');
  assert.deepEqual(Object.keys(await store.get(connections, id)).sort(), ['connectorId', 'email', 'id', 'state']);
  await assert.rejects(context.call('call_integration_tool', {handle: randomUUID(), arguments: {}}), /Load the integration/);
});
test('disconnect during credential refresh prevents dispatch and reports remote revocation failure', async t => {
  const f = await fixture(t), entered = Promise.withResolvers(), release = Promise.withResolvers(); let dispatched = false;
  const manager = await createConnectors(f.store, {
    vault: {remove: async () => {}},
    adapter: {manifest: googleManifest, discover: async () => [{name: 'read', effect: 'read', inputSchema: {type: 'object'}}], execute: async () => {dispatched = true;}},
    auth: {token: async () => {entered.resolve(); await release.promise; return 'private';}, revoke: async () => {throw Error('offline');}, status: () => ({}), close() {}},
  });
  const context = manager.context(f.sessionId, new AbortController().signal);
  const handle = parse(await context.call('load_integration', {connectionId: f.connectionId})).tools[0].handle;
  const call = context.call('call_integration_tool', {handle, arguments: {}});
  const denied = assert.rejects(call, /unavailable/);
  await entered.promise;
  const disconnect = manager.request([f.connectionId, 'disconnect'], {});
  release.resolve(); await denied;
  assert.match((await disconnect).warning, /revocation failed/); assert.equal(dispatched, false);
  assert.equal((await storeAccount(f)).state, 'disconnected');
  assert.equal(parse(await context.call('list_integrations', {})).length, 0);
  await manager.close();
});
async function storeAccount(f) {return f.store.get(connections, f.connectionId);}

test('OAuth refuses broader scopes, handles cancellation and expires callback listeners', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS pilot');
  const directory = await mkdtemp('/tmp/hydra-oauth-denied-');
  const clientFile = directory + '/client.json'; await writeFile(clientFile, JSON.stringify({installed: {client_id: 'fixture.apps.googleusercontent.com', client_secret: 'public'}}));
  let connected = false;
  const auth = await googleAuth(directory, {}, async () => {connected = true;}, async () => new Response(JSON.stringify({refresh_token: 'fake', access_token: 'fake', scope: googleManifest.scope + ' https://www.googleapis.com/auth/gmail.send'})));
  t.after(async () => {await auth.close(); await rm(directory, {recursive: true, force: true});});
  await auth.configure(clientFile);
  const first = new URL((await auth.begin()).url), callback = first.searchParams.get('redirect_uri');
  assert.equal((await fetch(callback + '?state=' + first.searchParams.get('state') + '&code=abc')).status, 400);
  assert.equal(connected, false); assert.match(auth.status().error, /broader/);
  assert.equal(auth.status().connecting, false);
  const second = new URL((await auth.begin()).url);
  await fetch(second.searchParams.get('redirect_uri') + '?state=' + second.searchParams.get('state') + '&error=access_denied');
  assert.match(auth.status().error, /cancelled/); assert.equal(connected, false);
  const third = new URL((await auth.begin()).url); auth.cancel();
  await assert.rejects(fetch(third.searchParams.get('redirect_uri')));
});
test('Gmail message payloads include decoded text and account-specific source links', async () => {
  let count = 0;
  const connector = googleConnector(async () => new Response(JSON.stringify(count++ === 0 ? document : {
    threadId: 'abcd', payload: {mimeType: 'text/plain', body: {data: Buffer.from('Receipt total: $12').toString('base64url')}}} )));
  const tool = (await connector.discover())[0];
  const result = await connector.execute(tool, {}, 'fake-token', new AbortController().signal, {email: 'sam@example.com'});
  assert.equal(result.payload.body.decodedText, 'Receipt total: $12');
  assert.equal(result.webUrl, 'https://mail.google.com/mail/?authuser=sam%40example.com#all/abcd');
});

test('local OAuth client fallback handles missing/invalid files and preserves profile override', async t => {
  const directory = await mkdtemp('/tmp/hydra-local-oauth-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  const localFile = directory + '/local.json';
  const load = () => googleAuth(directory, {}, async () => {}, fetch, localFile);
  let auth = await load();
  assert.equal(auth.status().configured, false);
  assert.equal(auth.status().error, '');
  await writeFile(localFile, JSON.stringify({installed: {client_id: 'local.apps.googleusercontent.com', client_secret: 'local-secret'}}));
  auth = await load();
  assert.equal(auth.status().configured, true);
  assert.ok(!JSON.stringify(auth.status()).includes('local-secret'));
  await writeFile(localFile, '{invalid');
  auth = await load();
  assert.equal(auth.status().configured, false);
  assert.match(auth.status().error, /Local Google OAuth/);
  const manualFile = directory + '/manual.json';
  await writeFile(manualFile, JSON.stringify({installed: {client_id: 'manual.apps.googleusercontent.com', client_secret: 'manual-secret'}}));
  await auth.configure(manualFile);
  auth = await load();
  assert.equal(auth.status().configured, true);
  assert.equal(auth.status().error, '');
});

test('local integrations join account tools through the existing service provider boundary', async t => {
  const f = await fixture(t), finished = Promise.withResolvers(); let seen;
  const local = {manifest: {id: 'test.local-reader', version: '1.0.0', apiVersion: 1, name: 'Local reader', capabilities: ['Read local documents']},
    context(sessionId, signal, runtime) {return {tools: [{name: 'test_read_document', description: 'Read a local fixture', inputSchema: {type: 'object'}}],
      async call(name) {signal.throwIfAborted(); assert.equal(name, 'test_read_document'); return {content: [{type: 'text', text: JSON.stringify({sessionId, folders: runtime.folders})}]};}};}};
  const service = await createService(f.store, {open: {run: async function* ({integrations}) {
    seen = {names: integrations.tools.map(tool => tool.name), local: parse(await integrations.call('test_read_document', {})),
      accounts: parse(await integrations.call('list_integrations', {}))};
    finished.resolve(); yield {type: 'final', text: 'Done'};
  }}}, undefined, undefined, undefined, f.manager, [local]);
  t.after(() => service.close()); const sessionId = randomUUID();
  await service.create({sessionId, id: randomUUID(), provider: 'open', model: 'fixture', prompt: 'Read', folders: [], connectionIds: []});
  await finished.promise; await service.close();
  assert.ok(seen.names.includes('test_read_document')); assert.ok(seen.names.includes('load_integration'));
  assert.equal(seen.local.sessionId, sessionId); assert.equal(seen.local.folders.length, 1); assert.deepEqual(seen.accounts, []);
});
test('integrations are unavailable without a built-in Google client until the user sets one up', async t => {
  const directory = await mkdtemp('/tmp/hydra-release-oauth-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  // Release workers define an empty local client file; undefined is a development build.
  assert.equal((await googleAuth(directory, {}, async () => {}, fetch, '')).status().available, false);
  assert.equal((await googleAuth(directory, {}, async () => {}, fetch, directory + '/missing.json')).status().available, true);
});
