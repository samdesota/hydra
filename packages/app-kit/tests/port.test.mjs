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
