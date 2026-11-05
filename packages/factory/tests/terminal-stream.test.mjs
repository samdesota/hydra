import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {outputChunk, streamTerminal} from '../server/terminal-stream.mjs';
import {attachSessionSockets} from '../server/session-http.mjs';

test('20 MiB replay is bounded, pauses for acknowledgements and resumes without loss', () => {
  let log = 'START\r\n' + '\u0000🌿'.repeat(7 * 1024 * 1024) + 'END', finished = false;
  const source = {state: () => ({length: log.length, cols: 80, rows: 24, finished}), read: offset => outputChunk(log, offset)};
  let messages = [], received = '', cursor = 0;
  let stream = streamTerminal(source, message => messages.push(message));
  stream.pump();
  for (let i = 0; i < 100; i++) stream.pump();
  assert.equal(messages.length, 2);
  assert.throws(() => stream.ack(1), /acknowledgement/);
  for (let i = 0; i < 10; i++) {
    const chunk = messages.pop(); messages = [];
    received += chunk.data; cursor = chunk.next;
    stream.ack(cursor);
  }
  // Discard an unacknowledged network chunk and reconnect at the rendered cursor.
  messages = [];
  stream = streamTerminal(source, message => messages.push(message), cursor);
  assert.equal(messages.shift().offset, cursor);
  log += '\r\nLIVE 🌱'; finished = true;
  stream.pump();
  while (messages[0]?.type === 'output') {
    const chunk = messages.shift();
    assert.equal(chunk.offset, cursor);
    assert.ok(Buffer.byteLength(JSON.stringify(chunk)) < 100 * 1024);
    assert.ok(!/[\uD800-\uDBFF]$/.test(chunk.data));
    received += chunk.data; cursor = chunk.next;
    stream.ack(cursor);
  }
  assert.deepEqual(messages, [{type: 'exit'}]);
  assert.equal(received, log);
  messages = [];
  streamTerminal(source, message => messages.push(message), log.length + 1);
  assert.equal(messages[0].offset, 0);
});

test('WebSocket replay resumes a cursor and waits for consumption before sending more', async t => {
  const log = 'x'.repeat(20 * 1024 * 1024) + '🌿', id = crypto.randomUUID();
  let detached = 0;
  const server = createServer();
  const close = attachSessionSockets(server, {openTerminal: async () => ({
    state: () => ({length: log.length, cols: 80, rows: 24, finished: true}),
    read: offset => outputChunk(log, offset), close: () => detached++,
  })}, 'secret');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {close(); server.close();});
  const base = `127.0.0.1:${server.address().port}`;
  async function connect(offset) {
    const ws = new WebSocket(`ws://${base}/api/sessions/${id}/terminal`, {origin: `http://${base}`});
    const messages = []; ws.on('message', bytes => messages.push(JSON.parse(bytes)));
    await once(ws, 'open'); ws.send(JSON.stringify({type: 'auth', token: 'secret', offset}));
    return {ws, messages};
  }
  async function until(fn) {
    for (let i = 0; i < 200; i++) {if (fn()) return; await new Promise(resolve => setTimeout(resolve, 5));}
    throw new Error('Timed out');
  }
  const first = await connect(0);
  await until(() => first.messages.length === 2);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(first.messages.length, 2);
  const cursor = first.messages[1].next;
  first.ws.close(); await once(first.ws, 'close');
  const second = await connect(cursor);
  await until(() => second.messages.length === 2);
  assert.equal(second.messages[0].offset, cursor);
  assert.equal(second.messages[1].offset, cursor);
  second.ws.send(JSON.stringify({type: 'ack', offset: second.messages[1].next}));
  await until(() => second.messages.length === 3);
  second.ws.close(); await once(second.ws, 'close');
  await until(() => detached === 2);
});

test('a terminal continues after session resume and exit waits for the final acknowledgement', () => {
  let log = 'first', finished = true;
  const messages = [];
  const stream = streamTerminal({state: () => ({length: log.length, finished}), read: offset => outputChunk(log, offset)}, m => messages.push(m));
  stream.pump();
  assert.equal(messages.at(-1).type, 'output');
  stream.ack(5);
  assert.equal(messages.at(-1).type, 'exit');
  finished = false; log += 'second'; stream.pump();
  assert.equal(messages.at(-1).data, 'second');
  finished = true; stream.pump();
  assert.equal(messages.at(-1).type, 'output');
  stream.ack(11);
  assert.equal(messages.at(-1).type, 'exit');
});
