import test from 'node:test';
import assert from 'node:assert/strict';
import {createIntegrationRegistry, defineIntegration, integrationToolContext} from '../src/registry.ts';
test('registry rejects duplicate IDs and unsupported API versions', () => {
  const manifest = defineIntegration({id: 'test.reader', name: 'Reader', version: '1', apiVersion: 1, capabilities: []});
  assert.throws(() => createIntegrationRegistry([{manifest}, {manifest}]), /Duplicate/);
  assert.throws(() => defineIntegration({...manifest, apiVersion: 2}));
});
test('local and account tool contexts share dispatch without bypassing authorization', async () => {
  let active = true;
  const account = {tools: [{name: 'load_integration', description: '', inputSchema: {}}], async call() {if (!active) throw new Error('revoked'); return 'account';}};
  const local = {tools: [{name: 'test_read_book', description: '', inputSchema: {}}], async call() {return 'local';}};
  const context = integrationToolContext([account, local]);
  assert.equal(await context.call('test_read_book', {}), 'local'); assert.equal(await context.call('load_integration', {}), 'account');
  active = false; await assert.rejects(context.call('load_integration', {}), /revoked/);
  await assert.rejects(context.call('missing', {}), /Unknown/); assert.throws(() => integrationToolContext([local, local]), /Duplicate/);
});
test('launcher search composes extension results and isolates failed providers', async () => {
  const first = {manifest: defineIntegration({id: 'test.first', name: 'First', version: '1', apiVersion: 1, capabilities: []}),
    launcher: {async search(query) {return [{id: 'one', title: query, detail: 'First result', url: 'test://one'}];}}};
  const failed = {manifest: defineIntegration({id: 'test.failed', name: 'Failed', version: '1', apiVersion: 1, capabilities: []}),
    launcher: {async search() {throw new Error('unavailable');}}};
  const results = await createIntegrationRegistry([first, failed]).searchLauncher('Book title');
  assert.deepEqual(results, [{id: 'test.first:one', integrationId: 'test.first', title: 'Book title', detail: 'First result', url: 'test://one'}]);
});
