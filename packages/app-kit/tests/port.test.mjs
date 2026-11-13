import test from 'node:test';
import assert from 'node:assert/strict';
import {portConnection} from '../src/port.ts';
import {parseWire, stringifyWire} from '@438d/hyapp/wire';

test('MessagePort subscriptions deliver pushes and ignore updates after unsubscribe', async t => {
  const {port1, port2} = new MessageChannel();
  t.after(() => {port1.close(); port2.close();});
  const operations = [];
  let subscription;
  port2.onmessage = ({data}) => {
    operations.push(data.operation);
    subscription = parseWire(data.input).subscription;
    port2.postMessage({id: data.id, value: stringifyWire(null)});
    if (data.operation === 'subscribe') port2.postMessage({subscription, value: stringifyWire([{count: 1n}])});
  };
  const connection = portConnection(port1, {}, 'test');
  let count = 0;
  let stop;
  await new Promise((resolve, reject) => {
    stop = connection.subscribe('notes', value => {count++; assert.deepEqual(value, [{count: 1n}]); resolve();}, reject);
  });
  stop();
  await new Promise(resolve => setTimeout(resolve, 20));
  port2.postMessage({subscription, value: stringifyWire([{count: 2n}])});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(count, 1);
  assert.deepEqual(operations, ['subscribe', 'unsubscribe']);
});

test('MessagePort streams iterate batches, return the result, and cancel by unsubscribing', async t => {
  const {connectApp} = await import('../src/client.ts');
  const {port1, port2} = new MessageChannel();
  t.after(() => {port1.close(); port2.close();});
  const operations = [];
  port2.onmessage = ({data}) => {
    const input = parseWire(data.input);
    operations.push([data.operation, input.name]);
    port2.postMessage({id: data.id, value: stringifyWire(null)});
    if (data.operation !== 'stream') return;
    const send = batch => port2.postMessage({subscription: input.subscription, value: stringifyWire(batch)});
    if (input.name === 'count') {
      send({chunks: [{i: 0}, {i: 1}], done: false});
      setTimeout(() => send({chunks: [{i: 2}], done: true, result: {total: 3}}), 5);
    }
    if (input.name === 'fail') send({chunks: ['partial'], done: true, error: 'Handler failed'});
    if (input.name === 'endless') send({chunks: ['first'], done: false});
  };
  const app = await connectApp({commands: {}, reads: {}, connection: portConnection(port1, {}, 'test')});
  const counted = app.stream('count', {n: 3}), chunks = [];
  for await (const chunk of counted) chunks.push(chunk);
  assert.deepEqual(chunks, [{i: 0}, {i: 1}, {i: 2}]);
  assert.deepEqual(await counted.result, {total: 3});

  const failing = app.stream('fail', {}), seen = [];
  await assert.rejects(async () => {for await (const chunk of failing) seen.push(chunk);}, /Handler failed/);
  assert.deepEqual(seen, ['partial']);
  await assert.rejects(failing.result, /Handler failed/);

  // Breaking out of the loop cancels: the server receives unsubscribe.
  const endless = app.stream('endless', {});
  for await (const chunk of endless) {assert.equal(chunk, 'first'); break;}
  await assert.rejects(endless.result, /cancelled/);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(operations.at(-1), ['unsubscribe', undefined]);
});
