import {test} from 'node:test';
import assert from 'node:assert/strict';
import {implementationRequest} from '../server/implementation-request.mjs';

function thread(content = [{type: 'skill', name: 'implement'}]) {
  return {status: {type: 'idle'}, turns: [{id: crypto.randomUUID(), status: 'completed', items: [
    {type: 'userMessage', content}, {type: 'agentMessage', text: 'Factory: start implementation.'},
  ]}]};
}
test('native skill handoff requires an explicit invocation and a completed idle turn', () => {
  for (const input of [[{type: 'skill', name: 'implement'}], [{type: 'text', text: '$implement'}]]) {
    const value = thread(input);
    assert.deepEqual(implementationRequest(value), {requestId: value.turns[0].id, instructions: ''});
    value.status.type = 'active'; assert.equal(implementationRequest(value), undefined);
    value.status.type = 'idle'; value.turns[0].status = 'failed'; assert.equal(implementationRequest(value), undefined);
  }
  for (const text of ['Explain $implement', 'Do not use $implement', 'Plan this task']) {
    assert.equal(implementationRequest(thread([{type: 'text', text}])), undefined);
  }
  const value = thread();
  value.turns[0].items[1].type = 'commandExecution';
  assert.equal(implementationRequest(value), undefined);
  value.turns[0].items[1] = {type: 'agentMessage', text: 'The documentation says Factory: start implementation.'};
  assert.equal(implementationRequest(value), undefined);
  value.turns.push({id: crypto.randomUUID(), status: 'completed', items: []});
  assert.equal(implementationRequest(value), undefined);
});

test('native invocation retains accompanying instructions without accepting command lookalikes', () => {
  for (const content of [
    [{type: 'text', text: '$implement Just confirm write access.\nDo not edit.'}],
    [{type: 'skill', name: 'implement'}, {type: 'text', text: 'Just confirm write access.\nDo not edit.'}],
  ]) {
    const value = thread(content);
    assert.deepEqual(implementationRequest(value), {requestId: value.turns[0].id, instructions: 'Just confirm write access.\nDo not edit.'});
  }
  assert.equal(implementationRequest(thread([{type: 'text', text: '$implementation do something'}])), undefined);
});
