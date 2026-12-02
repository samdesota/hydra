import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalRoute, createRequests} from '../server/requests.mjs';

test('routes that URL parsing would rewrite are refused', async () => {
  const request = createRequests({}, {adapters: {}});
  for (const route of ['/sessions/%2e%2e/config', '/sessions/%2E%2E/model-settings', '/sessions/.%2e/model-settings/connection',
    '/sessions\\..\\config', '/sessions/../config', '/sessions/./config', '/sessions/%2fconfig', '//config', '/sessions#x'])
    await assert.rejects(request({path: route}), /Invalid agent request/, route);
  assert.deepEqual(await request({path: '/config'}), {hostId: 'local', providers: []});
});

test('canonical routes, including encoded queries, pass unchanged', () => {
  for (const route of ['/sessions/3f1c2d4e-0000-4000-8000-000000000000/work/turn-1?after=2', '/providers/preference',
    '/folders?path=%2FUsers%2Fme&q=pro', '/spelling/job-1'])
    assert.equal(canonicalRoute(route).pathname + canonicalRoute(route).search, route);
});
