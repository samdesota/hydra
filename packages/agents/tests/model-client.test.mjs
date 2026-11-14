import test from 'node:test';
import assert from 'node:assert/strict';
import OpenAI from 'openai';
import {createModelClient, claudeText} from '../server/model-client.mjs';

// No real model requests: providers are fakes, and Claude is a stub generator.
const settings = (value = {}) => ({read: async () => ({keys: {openrouter: 'router-key'}, spelling: {provider: 'anthropic', model: 'haiku'}, catalogs: {openrouter: [{id: 'vendor/fast', name: 'Fast'}]}, ...value})});
const openai = client => new OpenAI({baseURL: 'https://hydra.invalid/v1', apiKey: 'unused', fetch: client.fetch, maxRetries: 0});
const sse = events => new Response(new ReadableStream({start(controller) {
  for (const event of events) controller.enqueue(new TextEncoder().encode(`data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`));
  controller.close();
}}), {status: 200, headers: {'content-type': 'text/event-stream'}});

test('the openai package streams Claude through the existing sign-in', async () => {
  const seen = [];
  const client = createModelClient(settings(), {claude: async function* (request) {
    seen.push(request);
    yield {text: 'Hel'}; yield {text: 'lo'}; yield {done: true, stop: 'end_turn', usage: {input_tokens: 3, output_tokens: 2}};
  }});
  const stream = await openai(client).chat.completions.create({model: 'default', stream: true, stream_options: {include_usage: true},
    messages: [{role: 'system', content: 'Be brief.'}, {role: 'user', content: 'Say hello'}]});
  let text = '', finish, usage;
  for await (const chunk of stream) {
    text += chunk.choices[0]?.delta?.content || '';
    finish ||= chunk.choices[0]?.finish_reason; usage ||= chunk.usage;
  }
  assert.equal(text, 'Hello');
  assert.equal(finish, 'stop');
  assert.deepEqual(usage, {prompt_tokens: 3, completion_tokens: 2, total_tokens: 5});
  assert.deepEqual(seen[0], {model: 'sonnet', system: 'Be brief.', prompt: 'Say hello', signal: seen[0].signal});

  const reply = await openai(client).chat.completions.create({model: 'anthropic/haiku', response_format: {type: 'json_object'},
    messages: [{role: 'user', content: 'a'}, {role: 'assistant', content: 'b'}, {role: 'user', content: [{type: 'text', text: 'c'}]}]});
  assert.equal(reply.choices[0].message.content, 'Hello');
  assert.equal(reply.model, 'anthropic/haiku');
  assert.equal(seen[1].model, 'haiku');
  assert.match(seen[1].system, /JSON object/);
  assert.match(seen[1].prompt, /\[\{"role":"user","content":"a"\},\{"role":"assistant","content":"b"\},\{"role":"user","content":"c"\}\]/);
});

test('keyed providers pass through with stored keys and the chosen model', async () => {
  const requests = [];
  const client = createModelClient(settings({apps: {provider: 'openrouter', model: 'vendor/fast'}}), {fetcher: async (url, options) => {
    requests.push({url: String(url), options, body: JSON.parse(options.body)});
    if (JSON.parse(options.body).stream) return sse([{id: 'x', object: 'chat.completion.chunk', created: 1, model: 'vendor/fast', choices: [{index: 0, delta: {content: 'Hi'}, finish_reason: null}]}, '[DONE]']);
    return Response.json({id: 'x', object: 'chat.completion', created: 1, model: 'vendor/fast', choices: [{index: 0, message: {role: 'assistant', content: 'Hi'}, finish_reason: 'stop'}]});
  }});
  const reply = await openai(client).chat.completions.create({model: 'default', temperature: 0.2, messages: [{role: 'user', content: 'Hello'}]});
  assert.equal(reply.choices[0].message.content, 'Hi');
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer router-key');
  assert.deepEqual(requests[0].body, {model: 'vendor/fast', temperature: 0.2, messages: [{role: 'user', content: 'Hello'}]});
  let text = '';
  for await (const chunk of await openai(client).chat.completions.create({model: 'openrouter/vendor/fast', stream: true, messages: [{role: 'user', content: 'Hello'}]})) text += chunk.choices[0]?.delta?.content || '';
  assert.equal(text, 'Hi');
  assert.equal(requests[1].body.model, 'vendor/fast');
  const listed = await openai(client).models.list();
  assert.deepEqual(listed.data.map(model => model.id), ['default', 'anthropic/haiku', 'anthropic/sonnet', 'anthropic/opus', 'openrouter/vendor/fast']);
  assert.equal(JSON.stringify(listed.data).includes('router-key'), false);
});

test('unsupported fields, unknown models and provider failures become OpenAI errors', async () => {
  const client = createModelClient(settings(), {fetcher: async () => new Response(JSON.stringify({error: {message: 'Rate limited'}}), {status: 429, headers: {'content-type': 'application/json'}}),
    claude: async function* () {throw Object.assign(new Error('Claude is not signed in. Sign in to Claude in Hydra.'), {status: 401});}});
  const api = openai(client);
  await assert.rejects(api.chat.completions.create({model: 'default', messages: [{role: 'user', content: 'x'}], tools: [{type: 'function', function: {name: 'f'}}]}),
    error => error.status === 400 && /tools/.test(error.message));
  await assert.rejects(api.chat.completions.create({model: 'gemini/flash', messages: [{role: 'user', content: 'x'}]}), error => error.status === 404 && /disconnected model/.test(error.message));
  await assert.rejects(api.chat.completions.create({model: 'openrouter/vendor/fast', messages: [{role: 'user', content: 'x'}]}), error => error.status === 429);
  await assert.rejects(api.chat.completions.create({model: 'default', stream: true, messages: [{role: 'user', content: 'x'}]}), error => error.status === 401 && /not signed in/.test(error.message));
  assert.equal((await client.fetch('https://hydra.invalid/v1/embeddings', {method: 'POST', body: '{}'})).status, 404);
});

test('aborting a request aborts the provider call', async () => {
  let aborted = false;
  const client = createModelClient(settings(), {claude: async function* ({signal}) {
    yield {text: 'partial'};
    await new Promise(resolve => signal.addEventListener('abort', () => {aborted = true; resolve();}, {once: true}));
    throw new Error('aborted');
  }});
  const controller = new AbortController();
  const stream = await openai(client).chat.completions.create({model: 'default', stream: true, messages: [{role: 'user', content: 'x'}]}, {signal: controller.signal});
  for await (const chunk of stream) if (chunk.choices[0]?.delta?.content) break;
  controller.abort();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(aborted, true);
});

test('Claude adapter streams text deltas from partial messages and maps sign-in errors', async () => {
  const messages = [
    {type: 'stream_event', event: {type: 'content_block_delta', delta: {type: 'text_delta', text: 'A'}}},
    {type: 'stream_event', event: {type: 'content_block_delta', delta: {type: 'text_delta', text: 'B'}}},
    {type: 'result', subtype: 'success', is_error: false, result: 'AB', stop_reason: 'end_turn', usage: {input_tokens: 1, output_tokens: 1}},
  ];
  let options;
  const run = ({options: value}) => {options = value; return Object.assign((async function* () {yield* messages;})(), {close() {}});};
  const parts = [];
  for await (const part of claudeText({model: 'haiku', system: 'S', prompt: 'P'}, run)) parts.push(part);
  assert.deepEqual(parts.map(part => part.text ?? 'done'), ['A', 'B', 'done']);
  assert.equal(options.includePartialMessages, true);
  assert.deepEqual(options.tools, []);
  const failing = () => Object.assign((async function* () {yield {type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['401 not logged in']};})(), {close() {}});
  await assert.rejects(async () => {for await (const _ of claudeText({model: 'haiku', prompt: 'P'}, failing));}, error => error.status === 401);
});

test('the OpenRouter SDK reaches Decisions and chat with the stored key, never the app’s', async () => {
  const {OpenRouter, HTTPClient} = await import('@openrouter/sdk');
  const requests = [];
  const client = createModelClient(settings(), {fetcher: async (url, options) => {
    const body = options.body && JSON.parse(new TextDecoder().decode(options.body));
    requests.push({url: String(url), method: options.method, headers: options.headers, body});
    if (String(url).endsWith('/decisions')) return Response.json({model: body.model, answers: {is_bug: {type: 'noul', noul: 0.92, confidence: 0.8}}, usage: {input_tokens: 10, output_tokens: 1}}, {headers: {'set-cookie': 'session=1'}});
    return sse([{id: 'x', object: 'chat.completion.chunk', created: 1, model: 'vendor/fast', choices: [{index: 0, delta: {content: 'Hi'}, finish_reason: null}]}, '[DONE]']);
  }});
  const router = new OpenRouter({apiKey: 'app-supplied', httpClient: new HTTPClient({fetcher: client.fetch})});

  const decision = await router.alpha.decisions.create({decisionsRequest: {model: 'typesafe/jev-1.13', state: {ticket: 'Checkout is blank.'},
    questions: {is_bug: {type: 'noul', instructions: 'Is this a defect?', criteria: {true: 'A defect', false: 'Not a defect'}}}}});
  assert.equal(decision.answers.is_bug.noul, 0.92);
  assert.equal(decision.usage.inputTokens, 10);
  assert.equal(requests[0].url, 'https://openrouter.ai/api/alpha/decisions');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers.get('authorization'), 'Bearer router-key');
  assert.equal(requests[0].body.model, 'typesafe/jev-1.13');

  let text = '';
  for await (const chunk of await router.chat.send({chatRequest: {model: 'vendor/fast', stream: true, messages: [{role: 'user', content: 'Hello'}]}})) text += chunk.choices[0]?.delta?.content || '';
  assert.equal(text, 'Hi');
  assert.equal(requests[1].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(requests[1].headers.get('authorization'), 'Bearer router-key');
  assert.equal(requests.some(request => JSON.stringify([...request.headers]).includes('app-supplied')), false);
});

test('OpenRouter pass-through forwards paths and queries but refuses account endpoints', async () => {
  const requests = [];
  const client = createModelClient(settings(), {fetcher: async (url, options) => {requests.push({url: String(url), options}); return Response.json({data: []});}});
  const call = (path, init) => client.fetch(`https://openrouter.ai${path}`, init);
  assert.equal((await call('/api/v1/models?output_modalities=decisions', {headers: {cookie: 'a=b', authorization: 'Bearer stolen'}})).status, 200);
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/models?output_modalities=decisions');
  assert.equal(requests[0].options.headers.get('cookie'), null);
  assert.equal(requests[0].options.headers.get('authorization'), 'Bearer router-key');
  assert.equal((await call('/api/v1/embeddings', {method: 'POST', body: '{"model":"m","input":"x"}'})).status, 200);
  assert.equal((await call('/api/v1/presets/mine/chat/completions', {method: 'POST', body: '{}'})).status, 200);
  assert.equal(requests.length, 3);

  for (const [path, method, status] of [
    ['/api/v1/keys', 'POST', 403], ['/api/v1/key', 'GET', 403], ['/api/v1/auth/keys', 'POST', 403], ['/api/v1/Credits', 'GET', 403],
    ['/api/v1/organization/members', 'GET', 403], ['/api/v1/presets/mine', 'DELETE', 403],
    ['/api/v1/models/../keys', 'GET', 403], ['/api/v1/x/%2e%2e/keys', 'GET', 403], ['/api/v1/x%2F..%2Fkeys', 'GET', 400], ['/api/v1//keys', 'GET', 400],
    ['/api/v2/models', 'GET', 404], ['/settings', 'GET', 404],
  ]) {
    const response = await call(path, {method});
    assert.equal(response.status, status, `${method} ${path}`);
  }
  assert.equal(requests.length, 3);

  const disconnected = createModelClient(settings({keys: {}}), {fetcher: async () => assert.fail('no key, no request')});
  const response = await disconnected.fetch('https://openrouter.ai/api/alpha/decisions', {method: 'POST', body: '{}'});
  assert.equal(response.status, 401);
  assert.match((await response.json()).error.message, /Connect it in Settings/);
});
