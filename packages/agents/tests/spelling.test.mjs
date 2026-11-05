import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpellingJobs} from '../server/spelling.mjs';
const tick = () => new Promise(resolve => setImmediate(resolve));
test('spelling jobs return immediately and validate correction results', async () => {
  let finish;
  const request = createSpellingJobs(() => new Promise(resolve => {finish = resolve;}));
  const {id} = request({path: '/spelling', body: {word: 'volenteer', context: 'I could volenteer at the park'}});
  assert.deepEqual(request({path: `/spelling/${id}`}), {status: 'pending'});
  await tick(); finish({corrections: ['volunteer']}); await tick();
  assert.deepEqual(request({path: `/spelling/${id}`}), {status: 'done', corrections: ['volunteer']});
  assert.throws(() => request({path: `/spelling/${id}`}));
});
test('correct words, invalid output, failures and cancellation', async () => {
  for (const [value, expected] of [[{corrections: []}, {status: 'done', corrections: []}], [{corrections: ['park']}, {status: 'done', corrections: []}], [{corrections: ['rewrite whole sentence']}, {status: 'error', code: 'unavailable'}]]) {
    const request = createSpellingJobs(async () => value);
    const {id} = request({path: '/spelling', body: {word: 'park', context: 'a park'}});
    await tick(); assert.deepEqual(request({path: `/spelling/${id}`}), expected);
  }
  let signal;
  const request = createSpellingJobs(async (_, value) => {signal = value; throw new Error('offline');});
  const {id} = request({path: '/spelling', body: {word: 'park', context: ''}});
  await tick(); assert.deepEqual(request({path: `/spelling/${id}`}), {status: 'error', code: 'unavailable'});
  const next = request({path: '/spelling', body: {word: 'park', context: ''}});
  await tick(); request({path: `/spelling/${next.id}`, body: {cancel: true}});
  assert.equal(signal.aborted, true);
  assert.throws(() => request({path: '/spelling', body: {word: 'two words', context: ''}}));
});

test('provider uses a tool-free ephemeral Haiku turn and validates its output', async () => {
  const {suggestSpelling} = await import('../server/spelling.mjs');
  let closed = false;
  const query = ({prompt, options}) => {
    assert.deepEqual(JSON.parse(prompt), {word: 'volenteer', context: 'the park'});
    assert.equal(options.model, 'haiku');
    assert.deepEqual(options.tools, []);
    assert.deepEqual(options.settingSources, []);
    assert.equal(options.persistSession, false);
    assert.deepEqual(options.thinking, {type: 'disabled'});
    const stream = (async function* () {yield {type: 'result', subtype: 'success', result: '{"corrections":["volunteer"]}'};})();
    stream.close = () => {closed = true;};
    return stream;
  };
  assert.deepEqual(await suggestSpelling({word: 'volenteer', context: 'the park'}, new AbortController().signal, query), {corrections: ['volunteer']});
  assert.equal(closed, true);
});


test('expired OAuth result reaches the client as an actionable authentication error', async () => {
  const {suggestSpelling} = await import('../server/spelling.mjs');
  const query = () => {
    const stream = (async function* () {yield {type: 'result', subtype: 'success', is_error: true,
      result: 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.'};})();
    stream.close = () => {};
    return stream;
  };
  const request = createSpellingJobs((value, signal) => suggestSpelling(value, signal, query));
  const {id} = request({path: '/spelling', body: {word: 'volenteer', context: 'the park'}});
  await tick();
  assert.deepEqual(request({path: `/spelling/${id}`}), {status: 'error', code: 'authentication'});
});


test('accepts live Haiku fenced JSON while rejecting prose and invalid corrections', async () => {
  const {suggestSpelling} = await import('../server/spelling.mjs');
  for (const result of ['```json\n{"corrections":["volunteer"]}\n```', '```\n{"corrections":["volunteer"]}\n```', ' {"corrections":["volunteer"]} ']) {
    const query = () => {
      const stream = (async function* () {yield {type: 'result', subtype: 'success', is_error: false, result};})();
      stream.close = () => {};
      return stream;
    };
    assert.deepEqual(await suggestSpelling({word: 'volenteer', context: 'the park'}, new AbortController().signal, query), {corrections: ['volunteer']});
  }
  for (const result of ['Here is the correction: {"corrections":["volunteer"]}', '```json\n{"corrections":["replace the sentence"]}\n```']) {
    const query = () => {
      const stream = (async function* () {yield {type: 'result', subtype: 'success', result};})();
      stream.close = () => {};
      return stream;
    };
    await assert.rejects(suggestSpelling({word: 'volenteer', context: 'the park'}, new AbortController().signal, query));
  }
});

test('returns up to three ranked alternatives, removes duplicates and unchanged words', async () => {
  for (const [corrections, expected] of [
    [['volunteer', 'volunteers', 'volunteered'], {status: 'done', corrections: ['volunteer', 'volunteers', 'volunteered']}],
    [['volenteer', 'volunteer', 'volunteer'], {status: 'done', corrections: ['volunteer']}],
    [['one', 'two', 'three', 'four'], {status: 'error', code: 'unavailable'}],
  ]) {
    const request = createSpellingJobs(async () => ({corrections}));
    const {id} = request({path: '/spelling', body: {word: 'volenteer', context: 'the park'}});
    await tick();
    assert.deepEqual(request({path: `/spelling/${id}`}), expected);
  }
});
