import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createAgentPage} from '../server/agent-page.mjs';
import {createLayoutHost} from '../server/tab-layout.mjs';
import {AGENT_PAGE_TITLE, agentIdFromUrl, agentPageTitle, agentTabUrl, migrateAgentUrl, parseAgentPageUrl} from '../src/tabs.ts';

test('agent page addresses carry the session and optional whiteboard card', () => {
  const id = randomUUID(), boardId = randomUUID(), cardId = randomUUID();
  assert.equal(agentTabUrl(id), `chrome://hydra-agent/${id}`);
  assert.equal(agentIdFromUrl(agentTabUrl(id)), id);
  assert.equal(agentIdFromUrl(agentTabUrl(id, {boardId, cardId})), id);
  assert.deepEqual(parseAgentPageUrl(agentTabUrl(id, {boardId, cardId})), {id, whiteboard: {boardId, cardId}});
  assert.deepEqual(parseAgentPageUrl(agentTabUrl(id)), {id});
  assert.equal(agentIdFromUrl(`hydra-agent://${id}`), id, 'saved tabs from earlier builds still resolve');
  assert.equal(migrateAgentUrl(`hydra-agent://${id}`), agentTabUrl(id));
  assert.equal(migrateAgentUrl(agentTabUrl(id)), undefined);
  assert.equal(agentIdFromUrl(`chrome://hydra-agent/${id}/extra`), undefined);
  assert.equal(agentIdFromUrl('chrome://webui-browser/'), undefined);
});

test('placeholder and loading titles never name a card or window', () => {
  const id = randomUUID(), url = agentTabUrl(id);
  assert.equal(agentPageTitle(AGENT_PAGE_TITLE, url), undefined);
  assert.equal(agentPageTitle(url, url), undefined);
  assert.equal(agentPageTitle(`hydra-agent/${id}`, url), undefined);
  assert.equal(agentPageTitle('  ', url), undefined);
  assert.equal(agentPageTitle('Plan the launch', url), 'Plan the launch');
});

test('pages follow the theme of the window that holds them', () => {
  const events = [], page = createAgentPage(createLayoutHost(() => {}), event => events.push(event));
  const publish = (hue, pages, theme = 'dark') => page.request({path: '/agent-page/theme', body: {theme, hue, pages}});
  const read = address => page.request({path: '/agent-page/page-theme', body: {page: address}});
  const a = agentTabUrl(randomUUID()), b = agentTabUrl(randomUUID());
  assert.equal(read(a), null);
  publish(145, [a]);
  assert.deepEqual(read(a), {theme: 'dark', hue: 145});
  assert.deepEqual(read(b), {theme: 'dark', hue: 145}, 'an unlisted page starts with the latest theme');
  assert.deepEqual(events.splice(0), [{agentPageTheme: {theme: 'dark', hue: 145, pages: [a]}}]);
  // Another window on a different workspace leaves the first window's page alone.
  publish(250, []); publish(250, [b]);
  assert.deepEqual(read(a), {theme: 'dark', hue: 145});
  assert.deepEqual(events.splice(0), [{agentPageTheme: {theme: 'dark', hue: 250, pages: [b]}}]);
  // Repeats are silent.
  publish(145, [a]); publish(250, [b]);
  assert.deepEqual(events, []);
  // A page moved to the other window takes its hue; theme changes still arrive.
  publish(250, [a, b]);
  assert.deepEqual(events.splice(0), [{agentPageTheme: {theme: 'dark', hue: 250, pages: [a]}}]);
  publish(250, [a, b], 'light');
  assert.deepEqual(events.splice(0), [{agentPageTheme: {theme: 'light', hue: 250, pages: [a, b]}}]);
  assert.throws(() => publish(1, [], 'blue'));
});

test('open and flush are answered without waiting for a window', async () => {
  const commands = [];
  let host;
  host = createLayoutHost(() => queueMicrotask(() => {
    for (const {id, command} of host.request({path: '/layout-host/next'})) {
      commands.push(command);
      host.request({path: '/layout-host/result', body: {id, result: null}});
    }
  }), {pickup: 200, total: 1000});
  const page = createAgentPage(host, () => {});
  const from = randomUUID(), id = randomUUID();
  assert.equal(page.request({path: '/agent-page/open', body: {from, id}}), null);
  const {ticket} = page.request({path: '/agent-page/flush', body: {}});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(commands, [{type: 'pageOpen', sessionId: from, id}, {type: 'pageFlush', sessionId: ''}]);
  assert.equal(page.request({path: '/agent-page/flushed', body: {ticket}}), true);
  assert.throws(() => page.request({path: '/agent-page/open', body: {from, id: 'nope'}}));
});

test('a flush with no window finishes after the pickup timeout', async () => {
  const page = createAgentPage(createLayoutHost(() => {}, {pickup: 30, total: 100}), () => {});
  const {ticket} = page.request({path: '/agent-page/flush', body: {}});
  assert.equal(page.request({path: '/agent-page/flushed', body: {ticket}}), false);
  await new Promise(resolve => setTimeout(resolve, 2000));
  assert.equal(page.request({path: '/agent-page/flushed', body: {ticket}}), true);
});
