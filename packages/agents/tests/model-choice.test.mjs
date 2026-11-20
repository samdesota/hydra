import test from 'node:test';
import assert from 'node:assert/strict';
import {preferredEffort, preferredModel, modelKey} from '../src/model-choice.ts';

const providers = [
  {id: 'codex', name: 'Codex', models: [{id: 'gpt-a', name: 'A'}, {id: 'gpt-b', name: 'B', default: true}]},
  {id: 'anthropic', name: 'Claude', models: [{id: 'opus', name: 'Opus'}]},
];

test('new agents use the manual model, else the last started model, else the provider default', () => {
  assert.equal(preferredModel(providers), modelKey('codex', 'gpt-b'));
  assert.equal(preferredModel(providers, {default: null, last: null}), modelKey('codex', 'gpt-b'));
  assert.equal(preferredModel(providers, {default: null, last: {provider: 'anthropic', model: 'opus'}}), modelKey('anthropic', 'opus'));
  assert.equal(preferredModel(providers, {default: {provider: 'codex', model: 'gpt-a'}, last: {provider: 'anthropic', model: 'opus'}}), modelKey('codex', 'gpt-a'));
});

test('saved models that are no longer connected fall through', () => {
  assert.equal(preferredModel(providers, {default: {provider: 'open', model: 'gone'}, last: {provider: 'anthropic', model: 'opus'}}), modelKey('anthropic', 'opus'));
  assert.equal(preferredModel(providers, {default: null, last: {provider: 'anthropic', model: 'retired'}}), modelKey('codex', 'gpt-b'));
  assert.equal(preferredModel([], {default: {provider: 'codex', model: 'gpt-a'}, last: null}), '');
});

test('new agents use the pinned default effort, else the last picked effort', () => {
  assert.equal(preferredEffort(providers, {default: {provider: 'codex', model: 'gpt-a', effort: 'high'}, last: null, effort: 'low'}), 'high');
  // A pinned model without an effort uses the model's own default.
  assert.equal(preferredEffort(providers, {default: {provider: 'codex', model: 'gpt-a'}, last: null, effort: 'low'}), '');
  assert.equal(preferredEffort(providers, {default: null, last: null, effort: 'low'}), 'low');
  // A disconnected pin falls back to the last picked effort, like the model.
  assert.equal(preferredEffort(providers, {default: {provider: 'open', model: 'gone', effort: 'high'}, last: null, effort: 'low'}), 'low');
  assert.equal(preferredEffort(providers), '');
});
