import test from 'node:test';
import assert from 'node:assert/strict';
import {agentPages, createAgentThemePublisher, type AgentPageThemes} from '../ui/agent-page-theme';

const page = 'chrome://hydra-agent/00000000-0000-4000-8000-000000000001';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('only conversation pages are listed, once and in a stable order', () => {
  const card = `${page}?board=b&card=c`;
  assert.deepEqual(agentPages([card, 'https://example.com/', `${page}#end`, page, '']), [page, card]);
});

test('unchanged refreshes send nothing; failures and worker restarts resend', async () => {
  const sent: AgentPageThemes[] = [];
  let fail = false;
  const publisher = createAgentThemePublisher(async value => {sent.push(value); if (fail) throw new Error('offline');}, 5);
  const value = (hue: number): AgentPageThemes => ({theme: 'dark', hue, pages: [page]});
  publisher.update(value(145)); publisher.update(value(145));
  assert.equal(sent.length, 1);
  publisher.update(value(300));
  assert.deepEqual(sent.map(row => row.hue), [145, 300]);
  publisher.resend(); publisher.resend(); await sleep(30);
  assert.deepEqual(sent.map(row => row.hue), [145, 300, 300]);
  fail = true; publisher.update(value(15)); await sleep(1); fail = false; await sleep(30);
  assert.deepEqual(sent.slice(3).map(row => row.hue), [15, 15]);
  publisher.resend(); publisher.dispose(); await sleep(30);
  assert.equal(sent.length, 5);
});
