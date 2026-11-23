import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, stat, writeFile, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createModelSettings} from '../server/model-settings.mjs';
import {configuredSpelling} from '../server/spelling-provider.mjs';

test('direct providers use the selected endpoint/model/key and validate spelling output', async () => {
  for (const provider of ['gemini', 'openrouter']) {
    const signal = new AbortController().signal;
    const suggest = configuredSpelling({read: async () => ({spelling: {provider, model: 'test-model'}, keys: {[provider]: 'test-key'}})}, async (url, options) => {
      assert.equal(url.hostname, provider === 'gemini' ? 'generativelanguage.googleapis.com' : 'openrouter.ai');
      assert.equal(options.headers.Authorization, 'Bearer test-key');
      assert.equal(options.signal, signal);
      assert.equal(JSON.parse(options.body).model, 'test-model');
      return {ok: true, json: async () => ({choices: [{message: {content: '{"corrections":["volunteer"]}'}}]})};
    });
    assert.deepEqual(await suggest({word: 'volenteer', context: 'park'}, signal), {corrections: ['volunteer']});
  }
  const config = {read: async () => ({spelling: {provider: 'gemini', model: 'test'}, keys: {}})};
  await assert.rejects(configuredSpelling(config)({}, new AbortController().signal), {code: 'configuration'});
  config.read = async () => ({spelling: {provider: 'gemini', model: 'test'}, keys: {gemini: 'test-key'}});
  await assert.rejects(configuredSpelling(config, async () => ({ok: false, status: 401}))({}, new AbortController().signal), {code: 'api_authentication'});
  await assert.rejects(configuredSpelling(config, async () => ({ok: true, json: async () => ({choices: [{message: {content: '{"corrections":["change entire sentence"]}'}}]})}))({}, new AbortController().signal));
});

test('OpenRouter models with mandatory reasoning retry with a minimal budget', async () => {
  const config = {read: async () => ({spelling: {provider: 'openrouter', model: 'google/gemini-3.5-flash'}, keys: {openrouter: 'test-key'}})};
  const signal = new AbortController().signal, logs = [];
  const error = (status, message) => ({ok: false, status, text: async () => JSON.stringify({error: {message, code: status}})});
  const reasonings = [];
  const suggest = configuredSpelling(config, async (url, options) => {
    const {reasoning} = JSON.parse(options.body);
    reasonings.push(reasoning);
    if (reasoning.enabled === false) return error(400, 'Reasoning is mandatory for this endpoint and cannot be disabled.');
    return {ok: true, json: async () => ({choices: [{message: {content: '{"corrections":["volunteer"]}'}}]})};
  }, undefined, line => logs.push(line));
  assert.deepEqual(await suggest({word: 'volenteer', context: 'park'}, signal), {corrections: ['volunteer']});
  assert.deepEqual(reasonings, [{enabled: false}, {effort: 'minimal'}]);
  assert.deepEqual(logs, []);

  // Other failures are not retried, keep their codes, and log the provider's message.
  for (const [status, code] of [[400, 'unavailable'], [401, 'api_authentication'], [403, 'api_authentication']]) {
    let calls = 0;
    const failing = configuredSpelling(config, async () => {calls++; return error(status, 'Bad model');}, undefined, line => logs.push(line));
    await assert.rejects(failing({word: 'x', context: ''}, signal), {code});
    assert.equal(calls, 1);
  }
  assert.match(logs[0], /openrouter\/google\/gemini-3\.5-flash failed: 400 Bad model/);

  // An empty reply (e.g. reasoning consumed the budget) is unavailable, not a parse crash.
  const empty = configuredSpelling(config, async () => ({ok: true, json: async () => ({choices: [{message: {content: null}, finish_reason: 'length'}]})}), undefined, line => logs.push(line));
  await assert.rejects(empty({word: 'x', context: ''}, signal), {code: 'unavailable'});
  assert.match(logs.at(-1), /no content \(finish_reason: length\)/);
});


test('shared connections validate keys, persist catalogs, and restrict feature selections', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'model-settings-'));
  let rejected = false;
  try {
    const settings = createModelSettings(directory, async (_url, options) => {
      assert.match(options.headers.Authorization, /^Bearer /);
      return rejected ? {ok: false, status: 401} : {ok: true, json: async () => ({data: [{id: 'test-flash', name: 'Test Flash'}, {id: 'embedding-model'}]})};
    });
    assert.deepEqual((await settings.get()).spelling, {provider: 'anthropic', model: 'haiku'});
    await assert.rejects(settings.selectSpelling({provider: 'gemini', model: 'test-flash'}));
    const connected = await settings.connection({provider: 'gemini', action: 'connect', apiKey: 'secret-test-key'});
    assert.equal(JSON.stringify(connected).includes('secret-test-key'), false);
    assert.deepEqual(connected.connections.find(c => c.provider === 'gemini').models, [{id: 'test-flash', name: 'Test Flash'}]);
    await settings.selectSpelling({provider: 'gemini', model: 'test-flash'});
    await assert.rejects(settings.selectSpelling({provider: 'gemini', model: 'unknown'}));
    assert.deepEqual((await settings.get()).apps, {provider: 'anthropic', model: 'sonnet'});
    assert.deepEqual((await settings.selectApps({provider: 'gemini', model: 'test-flash'})).apps, {provider: 'gemini', model: 'test-flash'});
    await assert.rejects(settings.selectApps({provider: 'openrouter', model: 'test-flash'}));
    rejected = true;
    await assert.rejects(settings.connection({provider: 'gemini', action: 'connect', apiKey: 'bad-key'}));
    assert.equal((await settings.read()).keys.gemini, 'secret-test-key');
    assert.equal((await stat(path.join(directory, 'model-settings.json'))).mode & 0o777, 0o600);
    assert.deepEqual((await createModelSettings(directory).get()).spelling, {provider: 'gemini', model: 'test-flash'});
    const disconnected = await settings.connection({provider: 'gemini', action: 'disconnect'});
    assert.deepEqual(disconnected.spelling, {provider: 'anthropic', model: 'haiku'});
    assert.deepEqual(disconnected.apps, {provider: 'anthropic', model: 'sonnet'});
    assert.equal(disconnected.connections.find(c => c.provider === 'gemini').connected, false);
    assert.deepEqual((await settings.read()).keys, {});
  } finally {await rm(directory, {recursive: true, force: true});}
});

test('migrates existing spelling keys and selection without leaving duplicate credentials', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'model-migration-'));
  try {
    const old = path.join(directory, 'spelling-settings.json');
    await writeFile(old, JSON.stringify({provider: 'openrouter', model: 'google/flash', keys: {openrouter: 'old-key'}}));
    const settings = createModelSettings(directory);
    const value = await settings.get();
    assert.deepEqual(value.spelling, {provider: 'openrouter', model: 'google/flash'});
    assert.equal(value.connections.find(c => c.provider === 'openrouter').models[0].id, 'google/flash');
    assert.equal((await settings.read()).keys.openrouter, 'old-key');
    await assert.rejects(access(old));
    await settings.selectSpelling({provider: 'anthropic', model: 'sonnet'});
    await settings.selectSpelling({provider: 'openrouter', model: 'google/flash'});
  } finally {await rm(directory, {recursive: true, force: true});}
});

test('Claude keeps existing sign-in and honors the formatting selection', async () => {
  const settings = {read: async () => ({spelling: {provider: 'anthropic', model: 'sonnet'}, keys: {}})};
  await configuredSpelling(settings, undefined, async (_value, _signal, _run, model) => {assert.equal(model, 'sonnet'); return {corrections: []};})({}, new AbortController().signal);
});
