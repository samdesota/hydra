import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {devtoolsEndpoint} from '../tools/devtools-endpoint.mjs';

test('discovers the current browser endpoint again after a restart', async t => {
  let browser = 'before-restart';
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({webSocketDebuggerUrl:
      `ws://127.0.0.1:${server.address().port}/devtools/browser/${browser}`}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = String(server.address().port);
  assert.equal(await devtoolsEndpoint(port), `ws://127.0.0.1:${port}/devtools/browser/before-restart`);
  browser = 'after-restart';
  assert.equal(await devtoolsEndpoint(port), `ws://127.0.0.1:${port}/devtools/browser/after-restart`);
  assert.deepEqual(requests, ['/json/version', '/json/version']);
});

test('default port matches the launcher; custom port can come from the environment', async t => {
  const previous = process.env.HYDRA_DEBUG_PORT;
  t.after(() => {
    if (previous === undefined) delete process.env.HYDRA_DEBUG_PORT;
    else process.env.HYDRA_DEBUG_PORT = previous;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    const port = new URL(url).port;
    return new Response(JSON.stringify({webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/test`}));
  });
  delete process.env.HYDRA_DEBUG_PORT;
  await devtoolsEndpoint();
  process.env.HYDRA_DEBUG_PORT = '9333';
  await devtoolsEndpoint();
  assert.deepEqual(requests, ['http://127.0.0.1:9222/json/version', 'http://127.0.0.1:9333/json/version']);
});

test('rejects zero and invalid ports without connecting', async t => {
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const port of ['0', '65536', '-1', '', 'abc', '1.5']) {
    await assert.rejects(devtoolsEndpoint(port), /HYDRA_DEBUG_PORT/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('fails clearly for an HTTP error or an invalid browser endpoint', async t => {
  const responses = [
    new Response('', {status: 503}),
    new Response('{}'),
    new Response(JSON.stringify({webSocketDebuggerUrl: 'ws://example.com:9222/devtools/browser/test'})),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  await assert.rejects(devtoolsEndpoint('9222'), /HTTP 503/);
  await assert.rejects(devtoolsEndpoint('9222'), /No browser DevTools endpoint/);
  await assert.rejects(devtoolsEndpoint('9222'), /Unexpected browser DevTools endpoint/);
});
