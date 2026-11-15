import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {spawnSync} from 'node:child_process';
import {cdpConnection} from '../server/browser-cdp.mjs';
import {createRelay} from '../server/browser-relay.mjs';
import {cleanToolText, parseTabList} from '../server/browser-control.mjs';

test('tool text drops index-based tabs, generated code and private file links', () => {
  const text = '### Result\n- [Screenshot of viewport](profile/Agents/browser/x/page.png)\n### Ran Playwright code\n```js\nawait page.click()\n```\n### Open tabs\n- 0: (current) [A](http://a)\n### Page\n- Page URL: http://a/\n### Snapshot\n- [Snapshot](profile/page.yml)\n';
  const cleaned = cleanToolText(text);
  assert.doesNotMatch(cleaned, /Ran Playwright code|Open tabs|profile\//);
  assert.match(cleaned, /- Screenshot of viewport/);
  assert.match(cleaned, /call browser_snapshot/);
  assert.match(cleaned, /Page URL: http:\/\/a\//);
  assert.match(cleanToolText('### Snapshot\n```yaml\n- link "x" [ref=e1]:\n  - /url: https://example.com/a.png\n```'), /\/url: https:\/\/example.com\/a.png/, 'inline snapshots stay');
});

test('tab lists parse indexes, current tab and URLs', () => {
  assert.deepEqual(parseTabList('### Result\n- 0: [Inbox [3]](https://mail.example/)\n- 1: (current) [Signup](http://127.0.0.1:9/signup)\n'),
    [{index: 0, current: false, url: 'https://mail.example/'}, {index: 1, current: true, url: 'http://127.0.0.1:9/signup'}]);
});

// A minimal Chromium: three existing pages (Hydra's shell among them), flat sessions.
function fakeChromium() {
  const calls = [];
  let connection, sessions = 0;
  const targets = new Map([['shell', {targetId: 'shell', type: 'page', url: 'chrome://webui-browser/', attached: true}],
    ['mine', {targetId: 'mine', type: 'page', url: 'https://mine.example/', attached: false}],
    ['private', {targetId: 'private', type: 'page', url: 'https://private.example/', attached: false}]]);
  const event = (method, params, sessionId) => queueMicrotask(() => connection.receive(JSON.stringify({method, params, sessionId})));
  const attach = (targetId, sessionId) => {
    const child = `s-${targetId}-${++sessions}`;
    event('Target.attachedToTarget', {sessionId: child, targetInfo: {...targets.get(targetId), browserContextId: 'default'}, waitingForDebugger: false}, sessionId);
    return child;
  };
  connection = cdpConnection(text => {
    const {id, method, params, sessionId} = JSON.parse(text);
    calls.push({method, params, sessionId});
    let result = {};
    if (method === 'Target.attachToBrowserTarget') result = {sessionId: 'B'};
    else if (method === 'Target.setAutoAttach' && sessionId === 'B' && params.autoAttach) for (const targetId of targets.keys()) attach(targetId, 'B');
    else if (method === 'Target.attachToTarget') result = {sessionId: attach(params.targetId, sessionId)};
    else if (method === 'Target.detachFromTarget' && params.sessionId) event('Target.detachedFromTarget', {sessionId: params.sessionId, targetId: params.sessionId.split('-')[1]}, sessionId);
    else if (method === 'Target.getTargets') result = {targetInfos: [...targets.values()]};
    else if (method === 'Runtime.evaluate') result = {result: {value: sessionId}};
    queueMicrotask(() => connection.receive(JSON.stringify({id, result})));
  });
  return {connection, calls, targets, attach, event};
}
async function playwright(url) {
  const socket = new WebSocket(url), messages = [];
  await new Promise((resolve, reject) => {socket.once('open', resolve); socket.once('error', reject);});
  let next = 0;
  socket.on('message', data => messages.push(JSON.parse(String(data))));
  const send = (method, params = {}, sessionId) => {
    const id = ++next;
    socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
    return new Promise(resolve => {const check = () => {const reply = messages.find(message => message.id === id); if (reply) resolve(reply); else setTimeout(check, 5);}; check();});
  };
  const until = async predicate => {for (let i = 0; i < 200; i++) {const found = messages.find(predicate); if (found) return found; await new Promise(resolve => setTimeout(resolve, 5));} throw new Error('Timed out');};
  return {socket, send, messages, until};
}

test('the relay shows Playwright only allowed pages and refuses profile-wide operations', async () => {
  const chromium = fakeChromium(), allowed = new Set(['mine']), popups = [];
  const created = [];
  const relay = await createRelay(chromium.connection, {
    allowed: targetId => allowed.has(targetId),
    popup: async info => {popups.push(info.targetId); allowed.add(info.targetId); return true;},
    create: async url => {
      created.push(url);
      chromium.targets.set('new', {targetId: 'new', type: 'page', url});
      chromium.attach('new', 'B');
      await new Promise(resolve => setTimeout(resolve, 20));
      allowed.add('new');
      return 'new';
    },
  });
  assert.match(relay.url, /^ws:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}$/);
  const client = await playwright(relay.url);
  try {
    assert.ok(!(await client.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: true, flatten: true})).error);
    assert.equal(chromium.calls.find(call => call.method === 'Target.setAutoAttach').params.waitForDebuggerOnStart, false, 'never pause the user’s new tabs');
    const attached = await client.until(message => message.method === 'Target.attachedToTarget');
    assert.equal(attached.params.targetInfo.targetId, 'mine');
    assert.equal(attached.sessionId, undefined, 'browser-session events look like root events');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(client.messages.filter(message => message.method === 'Target.attachedToTarget').map(message => message.params.targetInfo.targetId), ['mine']);
    const released = chromium.calls.filter(call => call.method === 'Target.detachFromTarget').map(call => call.params.sessionId.split('-')[1]).sort();
    assert.deepEqual(released, ['private', 'shell'], 'pages that are not allowed are released immediately');

    assert.deepEqual((await client.send('Target.getTargets')).result.targetInfos.map(info => info.targetId), ['mine']);
    const mine = attached.params.sessionId;
    assert.equal((await client.send('Runtime.evaluate', {expression: '1'}, mine)).result.result.value, mine);
    const privateSession = chromium.calls.find(call => call.method === 'Target.detachFromTarget' && call.params.sessionId.includes('private')).params.sessionId;
    assert.match((await client.send('Runtime.evaluate', {expression: '1'}, privateSession)).error.message, /not found/);
    assert.match((await client.send('Target.attachToTarget', {targetId: 'shell', flatten: true})).error.message, /No target/);
    for (const method of ['Browser.close', 'Target.createBrowserContext', 'Storage.getCookies']) assert.match((await client.send(method)).error.message, /not available/);
    assert.match((await client.send('Storage.getCookies', {}, mine)).error.message, /not available/);
    const before = chromium.calls.length;
    assert.deepEqual((await client.send('Browser.setDownloadBehavior', {behavior: 'allowAndName', downloadPath: '/tmp/x'})).result, {});
    assert.deepEqual((await client.send('Page.bringToFront', {}, mine)).result, {});
    assert.equal(chromium.calls.length, before, 'ignored calls never reach Chromium');
    assert.ok(!chromium.calls.some(call => call.method === 'Browser.close'));

    // A later grant attaches; revoking detaches and Playwright sees the page close.
    allowed.add('private');
    await relay.grant('private');
    await client.until(message => message.method === 'Target.attachedToTarget' && message.params.targetInfo.targetId === 'private');
    allowed.delete('private');
    await relay.revoke('private');
    await client.until(message => message.method === 'Target.detachedFromTarget' && message.params.targetId === 'private');

    // Popups from controlled pages follow; new tabs are opened through Hydra.
    chromium.targets.set('popup', {targetId: 'popup', type: 'page', url: 'https://mine.example/popup', openerId: 'mine'});
    chromium.attach('popup', 'B');
    await client.until(message => message.method === 'Target.attachedToTarget' && message.params.targetInfo.targetId === 'popup');
    assert.deepEqual(popups, ['popup']);
    const response = client.send('Target.createTarget', {url: 'about:blank'});
    await client.until(message => message.method === 'Target.attachedToTarget' && message.params.targetInfo.targetId === 'new');
    assert.equal((await response).result.targetId, 'new');
    assert.deepEqual(created, ['about:blank']);
    assert.ok(client.messages.findIndex(message => message.params?.targetInfo?.targetId === 'new') < client.messages.findIndex(message => message.result?.targetId === 'new'), 'the page is announced before createTarget answers');
  } finally {
    client.socket.close();
    await relay.close();
  }
  assert.ok(chromium.calls.some(call => call.method === 'Target.detachFromTarget' && call.params.sessionId === 'B'), 'closing releases the browser session');
});

test('the stored browser tool catalog matches the installed Playwright MCP', async () => {
  const {readBrowserToolCatalog} = await import('../tools/browser-tools.mjs');
  const {default: stored} = await import('../server/browser-tools.json', {with: {type: 'json'}});
  assert.deepEqual(stored, JSON.parse(JSON.stringify(await readBrowserToolCatalog())), 'Run node packages/agents/tools/browser-tools.mjs');
});

test('browser control starts without loading Playwright', () => {
  // A fresh process records every module resolution while the worker creates the integration.
  const script = `import {registerHooks} from 'node:module';
const seen = [];
registerHooks({resolve(specifier, context, next) {if (/playwright|modelcontextprotocol/.test(specifier)) seen.push(specifier); return next(specifier, context);}});
const {createBrowserControl} = await import(${JSON.stringify(new URL('../server/browser-control.mjs', import.meta.url).href)});
const control = await createBrowserControl({connect: () => undefined, host: {}, title: async () => '', notify() {}, outputDirectory: '/tmp/unused'});
console.log(JSON.stringify({seen, tools: control.context('session').tools.map(tool => tool.name)}));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  const {seen, tools} = JSON.parse(result.stdout);
  assert.deepEqual(seen, [], 'Playwright loads only when an agent first uses a tab');
  assert.ok(tools.includes('browser_control_tab') && tools.includes('browser_snapshot'));
});
