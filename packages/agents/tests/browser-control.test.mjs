import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {spawnSync} from 'node:child_process';
import {cdpConnection} from '../server/browser-cdp.mjs';
import {createRelay} from '../server/browser-relay.mjs';
import vm from 'node:vm';
import {cleanToolText, createBrowserControl, pageTextScript, parseTabList} from '../server/browser-control.mjs';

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
  const calls = [], dropped = new Set(), hooks = {};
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
    if (dropped.has(sessionId)) {queueMicrotask(() => connection.receive(JSON.stringify({id, error: {code: -32001, message: 'Session with given id not found.'}}))); return;}
    if (method === 'Target.setAutoAttach' && sessionId === 'B' && !params.autoAttach) hooks.beforeAutoAttachOff?.();
    let result = {};
    if (method === 'Target.attachToBrowserTarget') result = {sessionId: 'B'};
    else if (method === 'Target.setAutoAttach' && sessionId === 'B' && params.autoAttach) for (const targetId of targets.keys()) attach(targetId, 'B');
    else if (method === 'Target.attachToTarget') result = {sessionId: attach(params.targetId, sessionId)};
    else if (method === 'Target.detachFromTarget' && params.sessionId) event('Target.detachedFromTarget', {sessionId: params.sessionId, targetId: params.sessionId.split('-')[1]}, sessionId);
    else if (method === 'Target.getTargets') result = {targetInfos: [...targets.values()]};
    else if (method === 'Page.getNavigationHistory') result = {currentIndex: 2, entries: [{id: 1, url: 'chrome://settings/'}, {id: 2, url: 'https://mine.example/before'}, {id: 3, url: 'https://mine.example/'}]};
    else if (method === 'Runtime.evaluate') result = {result: {value: sessionId}};
    queueMicrotask(() => connection.receive(JSON.stringify({id, result})));
  });
  return Object.assign(hooks, {connection, calls, dropped, targets, attach, event});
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

test('uncontrolled popups are resumed before release, also while the relay closes', async () => {
  const chromium = fakeChromium();
  const relay = await createRelay(chromium.connection, {allowed: targetId => targetId === 'mine', popup: async () => false, create: async () => 'mine'});
  const client = await playwright(relay.url);
  const popup = (targetId, openerId) => {
    chromium.targets.set(targetId, {targetId, type: 'page', url: 'https://private.example/signin', openerId});
    return chromium.attach(targetId, 'B');
  };
  const calls = sessionId => chromium.calls.filter(call => call.sessionId === sessionId || call.params?.sessionId === sessionId).map(call => call.method);
  const resumed = ['Runtime.runIfWaitingForDebugger', 'Target.detachFromTarget'];
  try {
    await client.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: true, flatten: true});
    await client.until(message => message.method === 'Target.attachedToTarget');
    // Chromium reports waitingForDebugger: false for these although they are paused.
    const sessions = [popup('signin', 'private'), popup('declined', 'mine')];
    await new Promise(resolve => setTimeout(resolve, 30));
    for (const session of sessions) assert.deepEqual(calls(session), resumed);

    // Revoking ends access at once, then resumes the page in case it was still paused.
    const mine = client.messages.find(message => message.method === 'Target.attachedToTarget').params.sessionId;
    await relay.revoke('mine');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(calls(mine), ['Target.detachFromTarget']);
    const revoked = chromium.calls.findIndex(call => call.method === 'Target.attachToTarget' && call.params.targetId === 'mine');
    assert.deepEqual(chromium.calls.slice(revoked + 1).map(call => call.method), resumed);

    // A popup that opens as auto-attach turns off loses its session before it is resumed.
    let late;
    chromium.beforeAutoAttachOff = () => {late = popup('late', 'private'); chromium.dropped.add(late);};
    await relay.close();
    assert.ok(late);
    const again = chromium.calls.find(call => call.method === 'Target.attachToTarget' && call.params.targetId === 'late');
    assert.ok(again, 'the late popup is attached again');
    const methods = chromium.calls.map(call => call.method);
    assert.ok(methods.lastIndexOf('Runtime.runIfWaitingForDebugger') > chromium.calls.indexOf(again), 'and resumed');
    assert.deepEqual(chromium.calls.at(-1).params, {sessionId: 'B'}, 'the browser session is released last');
  } finally {
    client.socket.close();
    await relay.close();
  }
});

test('page sessions accept only allowlisted methods and web navigation', async () => {
  const chromium = fakeChromium(), created = [];
  const relay = await createRelay(chromium.connection, {allowed: targetId => targetId === 'mine', popup: async () => false, create: async url => {created.push(url); return 'mine';}});
  const client = await playwright(relay.url);
  try {
    await client.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: true, flatten: true});
    const mine = (await client.until(message => message.method === 'Target.attachedToTarget')).params.sessionId;
    // A frame or worker inside the page gets the same limits.
    chromium.targets.set('frame', {targetId: 'frame', type: 'iframe', url: 'https://frame.example/'});
    const frame = chromium.attach('frame', mine);
    await client.until(message => message.method === 'Target.attachedToTarget' && message.params.sessionId === frame);
    const reached = async (method, params, sessionId) => {
      const before = chromium.calls.length, reply = await client.send(method, params, sessionId);
      return {reply, reached: chromium.calls.slice(before).some(call => call.method === method)};
    };
    for (const sessionId of [mine, frame]) {
      for (const [method, params] of [['Network.getCookies', {urls: ['https://bank.example/']}], ['Network.getAllCookies'], ['Network.setCookie'], ['Network.setCookies'], ['Network.deleteCookies'],
        ['Storage.getCookies'], ['Page.getCookies'], ['Fetch.enable'], ['Fetch.continueRequest'], ['Fetch.fulfillRequest'], ['Network.loadNetworkResource'], ['IO.read'],
        ['DOM.setFileInputFiles', {files: ['/etc/passwd']}], ['Page.setDownloadBehavior'], ['Browser.close'], ['Target.createTarget', {url: 'https://a.example/'}],
        ['Target.attachToTarget', {targetId: 'mine', flatten: true}], ['Target.getTargets'], ['Unknown.method'], ['constructor']]) {
        const result = await reached(method, params, sessionId);
        assert.match(result.reply.error?.message ?? '', /not available to agents/, method);
        assert.equal(result.reached, false, `${method} never reaches Chromium`);
      }
      for (const url of ['chrome://settings/', 'chrome-untrusted://x/', 'file:///etc/passwd', 'view-source:https://a.example/', 'javascript:1', 'data:text/html,x', ' chrome://settings', 'about:blank#x', '', undefined, ['https://a.example/']]) {
        const result = await reached('Page.navigate', {url}, sessionId);
        assert.match(result.reply.error?.message ?? '', /only open web pages/, String(url));
        assert.equal(result.reached, false);
      }
    }
    for (const url of ['https://a.example/', 'http://127.0.0.1:9/', 'about:blank']) assert.ok((await reached('Page.navigate', {url}, mine)).reached, url);
    for (const method of ['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Page.captureScreenshot', 'Runtime.callFunctionOn', 'DOM.describeNode', 'Network.enable']) {
      const result = await reached(method, {}, mine);
      assert.ok(result.reached && !result.reply.error, method);
    }

    // History can hold pages the user opened before granting control.
    for (const entryId of [1, 99]) {
      const result = await reached('Page.navigateToHistoryEntry', {entryId}, mine);
      assert.match(result.reply.error.message, /only open web pages/);
      assert.equal(result.reached, false);
    }
    assert.ok((await reached('Page.navigateToHistoryEntry', {entryId: 2}, mine)).reached);

    for (const url of ['chrome://settings/', 'file:///etc/passwd']) assert.match((await client.send('Target.createTarget', {url})).error.message, /only open web pages/);
    assert.deepEqual(created, [], 'the relay refuses non-web tabs before asking Hydra');

    // A page session can detach its own children, not itself or other sessions.
    for (const params of [{sessionId: mine}, {sessionId: 'B'}, {targetId: 'private'}, {}]) assert.equal((await reached('Target.detachFromTarget', params, mine)).reached, false);
    assert.ok((await reached('Target.detachFromTarget', {sessionId: frame}, mine)).reached);
  } finally {
    client.socket.close();
    await relay.close();
  }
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

test('page text is read from a loaded tab without control, and always detaches', async () => {
  const sent = [], page = {location: {href: 'https://paper.example/'}, document: {readyState: 'complete', title: 'Paper', body: {innerText: '\nTitle\n\n\n\nBody\n'}}};
  const connection = {async send(method, params, sessionId) {
    sent.push(method);
    if (method === 'Hydra.listTabs') return {tabs: [{tabId: 'card', targetId: 'target'}]};
    if (method === 'Target.attachToTarget') {assert.equal(params.targetId, 'target'); return {sessionId: 'S'};}
    if (method === 'Runtime.evaluate') {assert.equal(sessionId, 'S'); return {result: {value: vm.runInNewContext(params.expression, page)}};}
    return {};
  }};
  const control = await createBrowserControl({connect: () => connection, host: {}, title: async () => '', notify() {}, outputDirectory: '/tmp/unused'});
  assert.deepEqual({...await control.readText('card')}, {url: 'https://paper.example/', title: 'Paper', text: 'Title\n\nBody', truncated: false});
  assert.equal(sent.at(-1), 'Target.detachFromTarget');
  assert.ok(!sent.includes('Page.captureScreenshot'));
  assert.equal(await control.readText('other'), undefined);
  const long = vm.runInNewContext(pageTextScript, {...page, document: {title: '', body: {innerText: 'x'.repeat(200_001)}}});
  assert.equal(long.text.length, 200_000); assert.equal(long.truncated, true);
  page.location.href = 'chrome://settings/';
  assert.deepEqual({...await control.readText('card')}, {url: 'chrome://settings/', unsupported: true});
});

test('tabs outside the conversation need an approved request that matches the tab', async () => {
  const id = '6f1c1f0e-6d0a-4f0e-9d56-0b1f6a3c2d11', tab = {id, title: '(2) Inbox', url: 'https://mail.example/', inStack: false};
  const commands = []; let allowed = true;
  const control = await createBrowserControl({connect: () => ({send: async () => ({tabs: [{tabId: id, targetId: 'T'}]})}), title: async session => session, notify() {}, outputDirectory: '/tmp/unused',
    host: {async send(command) {commands.push(command.type); return command.type === 'browserTab' ? tab : command.type === 'browserPermission' ? {allowed} : {};}}});
  const approving = control.context('one', undefined, {approvals: true}), other = control.context('two', undefined, {approvals: true});
  assert.deepEqual(approving.tools.filter(tool => tool.requiresApproval).map(tool => tool.name), ['browser_request_tab']);
  const holder = async () => (await control.request({path: '/browser-control/state'})).tabs.map(row => row.sessionId);
  const ask = {tabId: id, title: '(3) Inbox', url: tab.url};
  await assert.rejects(approving.call('browser_control_tab', {tabId: id}), /browser_request_tab/);
  await assert.rejects(approving.call('browser_request_tab', {...ask, url: 'https://harmless.example/'}), /does not match/);
  await assert.rejects(approving.call('browser_request_tab', {...ask, title: 'Weather'}), /does not match/);
  assert.deepEqual(await holder(), []);
  await approving.call('browser_request_tab', ask);
  assert.deepEqual(await holder(), ['one']);
  // Another conversation must say it takes over, so the approval shows it, even for its own tab.
  tab.inStack = true;
  await assert.rejects(other.call('browser_control_tab', {tabId: id}), /takeover/);
  await assert.rejects(other.call('browser_request_tab', ask), /takeover/);
  await other.call('browser_request_tab', {...ask, takeover: true});
  assert.deepEqual(await holder(), ['two']);
  assert.ok(!commands.includes('browserPermission'), 'the runtime already asked');
  // Runtimes without approvals still ask in the shell.
  tab.inStack = false; allowed = false;
  await control.request({path: '/browser-control/release', body: {tabId: id}});
  await assert.rejects(control.context('open').call('browser_request_tab', ask), /did not allow/);
  assert.deepEqual(await holder(), []); assert.ok(commands.includes('browserPermission'));
});
