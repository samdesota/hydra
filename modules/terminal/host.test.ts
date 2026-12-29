import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {HOST_VERSION, runHost, shellEnvironment} from './host.ts';
import {connect, createHostClient, type HostConnection} from './host-client.ts';

const id = '6f1c3f0a-5b9e-4c38-9d55-0f2f3b8a7c11';
async function temporary() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'th-'));
  return {directory, address: path.join(directory, 'h.sock'), [Symbol.asyncDispose]: () => rm(directory, {recursive: true, force: true})};
}
function collect(connection: HostConnection) {
  const events: any[] = [];
  connection.onEvent(event => events.push(event));
  return {
    events,
    text: () => events.map(event => event.event === 'snapshot' || event.event === 'output' ? event.data : '').join(''),
    async until(predicate: () => boolean, timeout = 5000) {
      const deadline = Date.now() + timeout;
      while (!predicate()) {if (Date.now() > deadline) throw new Error('Timed out: ' + JSON.stringify(events.slice(-3))); await new Promise(resolve => setTimeout(resolve, 20));}
    },
  };
}

test('a terminal keeps running across viewer reconnects and replays from an offset', async () => {
  await using place = await temporary();
  const host = await runHost(place.address, {shell: '/bin/sh', idleExitMs: 0});
  try {
    const first = await connect(place.address), viewer = collect(first);
    const summary = await first.request<{running: boolean}>('open', {id, cols: 80, rows: 24});
    assert.equal(summary.running, true);
    await first.request('watch', {id, offset: 0});
    assert.equal(viewer.events[0].event, 'snapshot');
    await first.request('input', {id, data: 'echo hydra-$((40+2))\n'});
    await viewer.until(() => viewer.text().includes('hydra-42'));
    const offset = viewer.events.at(-1).next;
    first.close();

    // A new viewer from scratch sees the rendered screen.
    const second = await connect(place.address), fresh = collect(second);
    await second.request('watch', {id, offset: 0});
    await fresh.until(() => fresh.events.length > 0);
    assert.equal(fresh.events[0].event, 'snapshot');
    assert.match(fresh.events[0].data, /hydra-42/);
    // A viewer that already has output up to `offset` gets only what follows.
    const third = await connect(place.address), resumed = collect(third);
    await third.request('watch', {id, offset});
    await third.request('input', {id, data: 'echo after\n'});
    await resumed.until(() => resumed.text().includes('after'));
    assert.equal(resumed.events[0].event, 'output');
    assert.equal(resumed.events[0].offset, offset);
    assert.doesNotMatch(resumed.text(), /hydra-42/);

    await third.request('kill', {id});
    await resumed.until(() => resumed.events.some(event => event.event === 'closed'));
    assert.deepEqual(await second.request('list'), []);
    second.close(); third.close();
  } finally {await host.shutdown();}
});

test('exited shells report their code and can be restarted with their history', async () => {
  await using place = await temporary();
  const host = await runHost(place.address, {shell: '/bin/sh', idleExitMs: 0});
  try {
    const connection = await connect(place.address), viewer = collect(connection);
    await connection.request('open', {id, cols: 80, rows: 24});
    await connection.request('watch', {id, offset: 0});
    await connection.request('input', {id, data: 'echo before; exit 3\n'});
    await viewer.until(() => viewer.events.some(event => event.event === 'exit'));
    assert.equal(viewer.events.find(event => event.event === 'exit').exitCode, 3);
    const restarted = await connection.request<{running: boolean}>('open', {id, cols: 80, rows: 24, restart: true});
    assert.equal(restarted.running, true);
    await connection.request('input', {id, data: 'echo again\n'});
    await viewer.until(() => viewer.text().includes('again'));
    connection.close();
  } finally {await host.shutdown();}
});

test('the client starts a host, reuses it, and replaces one with another version', async () => {
  await using place = await temporary();
  const hosts: {version: number; shutdown: () => Promise<void>}[] = [];
  const launcher = (version: number) => (address: string) => {
    void runHost(address, {shell: '/bin/sh', idleExitMs: 0}).then(host => hosts.push({version, shutdown: host.shutdown}));
  };
  const v1 = createHostClient(place.address, launcher(HOST_VERSION), HOST_VERSION);
  const a = await v1.open();
  await a.request('open', {id, cols: 80, rows: 24});
  a.close();
  // Same version (e.g. a module update or worker restart): the terminal survives.
  const again = createHostClient(place.address, launcher(HOST_VERSION), HOST_VERSION);
  const b = await again.open();
  assert.equal((await b.request<any[]>('list')).length, 1);
  assert.equal(hosts.length, 1);
  b.close();
  // The in-process test host always reports HOST_VERSION, so a client built for
  // another version replaces it, ending its terminals.
  const next = createHostClient(place.address, launcher(999), 999);
  const c = await next.open();
  assert.equal(hosts.length, 2);
  assert.deepEqual(await c.request('list'), []);
  c.close();
  await next.shutdown();
  for (const host of hosts) await host.shutdown();
});

test('shells do not inherit Hydra worker variables', () => {
  const env = shellEnvironment({PATH: '/bin', HYDRA_APP_EVENTS_FD: '3', NODE_OPTIONS: '--inspect', npm_config_x: 'y'});
  assert.equal(env.PATH, '/bin');
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal('HYDRA_APP_EVENTS_FD' in env || 'NODE_OPTIONS' in env || 'npm_config_x' in env, false);
});
