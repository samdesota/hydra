import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createLayoutHost, createTabLayout} from '../server/tab-layout.mjs';
import {openStore, turns} from '../server/store.mjs';
import {createService} from '../server/service.mjs';

const parse = result => JSON.parse(result.content[0].text);
// A stand-in for the browser shell: pulls commands when woken and answers them.
function fakeShell(handle) {
  let host;
  const commands = [];
  host = createLayoutHost(() => queueMicrotask(async () => {
    for (const {id, command} of host.request({path: '/layout-host/next'})) {
      commands.push(command);
      try {host.request({path: '/layout-host/result', body: {id, result: await handle(command)}});}
      catch (error) {host.request({path: '/layout-host/result', body: {id, error: error.message}});}
    }
  }), {pickup: 200, total: 1000});
  return {host, commands};
}

test('layout changes require the latest read; URL changes do not', async () => {
  let fingerprint = 'a';
  const layout = () => ({conversationTabId: 'self', panes: [], fingerprint});
  const shell = fakeShell(async command => {
    if (command.type === 'read') return layout();
    if (command.type === 'navigate') return {navigated: command.tabId, layout: layout()};
    if (command.expected !== fingerprint) throw new Error('The split-pane layout changed since you last read it.');
    fingerprint += '+';
    return {opened: 'tab', pane: 1, layout: layout()};
  });
  const tabLayout = createTabLayout(shell.host), sessionId = randomUUID();
  assert.equal(tabLayout.context(sessionId, undefined, {binding: {boardId: randomUUID(), cardId: randomUUID()}}), undefined, 'whiteboard conversations use cards');
  const context = tabLayout.context(sessionId, new AbortController().signal);
  assert.deepEqual(context.tools.map(tool => tool.name), ['read_tab_layout', 'open_in_pane', 'navigate_pane_tab', 'close_pane_tab']);
  await assert.rejects(context.call('open_in_pane', {url: 'example.com'}), /read_tab_layout first/);
  assert.match(await context.briefing(), /open_in_pane[\s\S]*"fingerprint":"a"/);
  assert.equal(parse(await context.call('open_in_pane', {url: 'example.com'})).opened, 'tab', 'the turn briefing counts as a read');
  assert.equal(parse(await context.call('open_in_pane', {url: 'example.com', pane: 2})).opened, 'tab', 'its own change does not force a re-read');
  assert.deepEqual(shell.commands.at(-1).pane, {index: 2});
  fingerprint = 'user-split';
  await assert.rejects(context.call('close_pane_tab', {tabId: randomUUID()}), /changed since you last read/);
  const tabId = randomUUID();
  assert.equal(parse(await context.call('navigate_pane_tab', {tabId, url: 'https://example.com/2'})).navigated, tabId);
  await context.call('read_tab_layout', {});
  assert.equal(parse(await context.call('open_in_pane', {url: 'hydra-app://notes', pane: 'new'})).opened, 'tab');
  assert.equal(shell.commands.at(-1).pane, 'new');
  await assert.rejects(context.call('open_in_pane', {url: 'x', pane: 'left'}));
});

test('floating conversations are briefed on their pin and what is visible', async () => {
  const pinnedTo = {tabId: randomUUID(), title: 'Docs', url: 'https://example.com/docs', kind: 'web page'};
  const shell = fakeShell(async command => {
    if (command.type === 'read') return {floating: true, conversationWindowId: randomUUID(), pinnedTo, onScreen: true, visibleTabs: [{pane: 0, ...pinnedTo, focused: true}], otherFloatingWindows: []};
    throw new Error('This conversation is a floating window, not a tab, so it has no split panes to change.');
  });
  const context = createTabLayout(shell.host).context(randomUUID(), new AbortController().signal);
  const briefing = await context.briefing();
  assert.match(briefing, /^Floating window:/);
  assert.doesNotMatch(briefing, /^Split panes/, 'the split-pane guidance is for tab conversations');
  assert.match(briefing, /"pinnedTo":\{"tabId":"[^"]+","title":"Docs","url":"https:\/\/example.com\/docs"/);
  assert.match(briefing, /browser_control_tab/);
  await assert.rejects(context.call('open_in_pane', {url: 'example.com'}), /floating window/);
});

test('without a Hydra window, tools fail and the briefing is skipped', async () => {
  const context = createTabLayout(createLayoutHost(() => {}, {pickup: 50, total: 200})).context(randomUUID(), new AbortController().signal);
  assert.equal(await context.briefing(), '');
  await assert.rejects(context.call('read_tab_layout', {}), /No Hydra window/);
});

test('turns in a tab start with the current layout', async t => {
  const directory = await mkdtemp('/tmp/hydra-tab-layout-'), store = await openStore(directory);
  let service, seen, system;
  t.after(async () => {await service?.close(); await store.close(); await rm(directory, {recursive: true, force: true});});
  const shell = fakeShell(async () => ({conversationTabId: 'self', panes: [{index: 0, tabs: [{id: 'self', conversation: true}]}], fingerprint: 'f'}));
  const adapter = {capabilities: {}, async *run({prompt, system: value, integrations}) {
    seen = prompt; system = value;
    assert.ok(integrations.tools.some(tool => tool.name === 'open_in_pane'));
    yield {type: 'final', text: 'done'};
  }};
  service = await createService(store, {codex: adapter}, undefined, undefined, undefined, undefined, [createTabLayout(shell.host)]);
  const input = {sessionId: randomUUID(), id: randomUUID(), provider: 'codex', model: '', folders: [], prompt: 'Open example.com'};
  await service.create(input);
  for (let n = 0; n < 200 && (await store.get(turns, input.id)).status === 'running'; n++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await store.get(turns, input.id)).status, 'completed');
  assert.match(seen, /^Open example\.com\n\nSplit panes:[\s\S]*"conversationTabId":"self"/);
  assert.match(system, /managed Hydra workspace/);
});
