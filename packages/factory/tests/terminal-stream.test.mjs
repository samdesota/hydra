import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {OUTPUT_WINDOW, SNAPSHOT_BACKLOG, outputChunk, streamTerminal} from '../server/terminal-stream.mjs';
import {SNAPSHOT_SCROLLBACK, createTerminalMirror} from '../server/terminal-snapshot.mjs';
import headless from '@xterm/headless';
import {attachSessionSockets} from '../server/session-http.mjs';

test('20 MiB replay is bounded, pauses for acknowledgements and resumes without loss', async () => {
  let log = 'START\r\n' + '\u0000🌿'.repeat(7 * 1024 * 1024) + 'END', finished = false;
  const source = {state: () => ({length: log.length, cols: 80, rows: 24, finished}), read: offset => outputChunk(log, offset)};
  let messages = [], received = '', cursor = 0;
  let stream = await streamTerminal(source, message => messages.push(message));
  stream.pump();
  for (let i = 0; i < 100; i++) stream.pump();
  // The window is filled once and further pumps send nothing until acknowledged.
  const window = messages.slice(1);
  assert.ok(window.length > 1 && window.every(m => m.type === 'output'));
  assert.ok(window.at(-2).next < OUTPUT_WINDOW && window.at(-1).next >= OUTPUT_WINDOW);
  assert.ok(Buffer.byteLength(JSON.stringify(window)) < 8 * 1024 * 1024);
  assert.throws(() => stream.ack(1), /acknowledgement/);
  assert.throws(() => stream.ack(window.at(-1).next + 1), /acknowledgement/);
  // One acknowledgement can cover several chunks and reopens the window.
  messages = [];
  for (const chunk of window.slice(0, 3)) {received += chunk.data; cursor = chunk.next;}
  stream.ack(cursor);
  assert.equal(messages.length, 3);
  assert.equal(messages[0].offset, window.at(-1).next);
  assert.throws(() => stream.ack(cursor), /acknowledgement/);
  for (const chunk of [...window.slice(3), ...messages]) {received += chunk.data; cursor = chunk.next;}
  // Discard an unacknowledged network chunk and reconnect at the rendered cursor.
  messages = [];
  stream = await streamTerminal(source, message => messages.push(message), cursor);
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
  await streamTerminal(source, message => messages.push(message), log.length + 1);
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
  const window = Math.ceil(OUTPUT_WINDOW / 16384);
  const first = await connect(0);
  await until(() => first.messages.length === 1 + window);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(first.messages.length, 1 + window);
  const cursor = first.messages[1].next;
  first.ws.close(); await once(first.ws, 'close');
  const second = await connect(cursor);
  await until(() => second.messages.length === 1 + window);
  assert.equal(second.messages[0].offset, cursor);
  assert.equal(second.messages[1].offset, cursor);
  second.ws.send(JSON.stringify({type: 'ack', offset: second.messages[2].next}));
  await until(() => second.messages.length === 3 + window);
  second.ws.close(); await once(second.ws, 'close');
  await until(() => detached === 2);
});

test('a terminal continues after session resume and exit waits for the final acknowledgement', async () => {
  let log = 'first', finished = true;
  const messages = [];
  const stream = await streamTerminal({state: () => ({length: log.length, finished}), read: offset => outputChunk(log, offset)}, m => messages.push(m));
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

// Render text into a fresh headless terminal and return every buffer line.
async function render(data, cols = 80, rows = 24) {
  const terminal = new headless.Terminal({cols, rows, scrollback: SNAPSHOT_SCROLLBACK, allowProposedApi: true});
  await new Promise(resolve => terminal.write(data, resolve));
  const buffer = terminal.buffer.active, lines = [];
  for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i).translateToString(true));
  const result = {lines, cursor: [buffer.cursorX, buffer.cursorY], alternate: buffer.type === 'alternate'};
  terminal.dispose();
  return result;
}

test('a snapshot renders the same screen as replaying the full log, incrementally', async () => {
  // Repeated full-screen repaints, as agent TUIs produce, plus styled scrollback.
  let log = '';
  for (let i = 0; i < 400; i++) log += `\x1b[1mline ${i}\x1b[0m 🌿\r\n`;
  for (let i = 0; i < 3000; i++) log += `\x1b[s\x1b[24;1H\x1b[2Kstatus ${i}\x1b[u`;
  const mirror = createTerminalMirror();
  const first = await mirror.snapshot({log, cols: 80, rows: 24});
  assert.equal(first.offset, log.length);
  assert.ok(first.data.length < log.length / 2);
  assert.deepEqual(await render(first.data), await render(log));
  log += 'more output\r\n\x1b[?1049hfull screen app';
  const second = await mirror.snapshot({log, cols: 80, rows: 24});
  assert.equal(second.offset, log.length);
  assert.deepEqual(await render(second.data), await render(log));
  // A replaced log is replayed from scratch rather than appended.
  log = 'fresh log\r\n';
  assert.deepEqual(await render((await mirror.snapshot({log, cols: 80, rows: 24})).data), await render(log));
  mirror.dispose();
});

test('a snapshot keeps the latest 10k lines of scrollback', async () => {
  const log = Array.from({length: SNAPSHOT_SCROLLBACK + 2000}, (_, i) => `row ${i}`).join('\r\n');
  const mirror = createTerminalMirror();
  const {lines} = await render((await mirror.snapshot({log, cols: 40, rows: 10})).data, 40, 10);
  mirror.dispose();
  assert.equal(lines.at(-1), `row ${SNAPSHOT_SCROLLBACK + 1999}`);
  assert.ok(!lines.includes('row 0') && lines.includes(`row ${2000 + 10}`));
});

test('new or far-behind clients start from a snapshot; close clients resume raw output', async () => {
  let log = 'x'.repeat(SNAPSHOT_BACKLOG + 100), snapshots = 0;
  const source = {
    state: () => ({length: log.length, cols: 80, rows: 24, finished: false}),
    read: offset => outputChunk(log, offset),
    snapshot: async () => {snapshots++; return {data: 'SNAP', offset: log.length, cols: 100, rows: 30};},
  };
  let messages = [];
  let stream = await streamTerminal(source, m => messages.push(m));
  stream.pump();
  assert.deepEqual(messages, [{type: 'history', offset: log.length, cols: 100, rows: 30, snapshot: 'SNAP'}, {type: 'caught-up', offset: log.length}]);
  log += 'live';
  stream.pump();
  assert.deepEqual(messages.at(-1), {type: 'output', data: 'live', offset: log.length - 4, next: log.length});
  messages = [];
  stream = await streamTerminal(source, m => messages.push(m), 50);
  assert.equal(messages[0].snapshot, 'SNAP');
  messages = [];
  stream = await streamTerminal(source, m => messages.push(m), log.length - 10);
  assert.deepEqual(messages, [{type: 'history', offset: log.length - 10, cols: 80, rows: 24}]);
  assert.equal(snapshots, 2);
});
