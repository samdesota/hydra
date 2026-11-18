import test from 'node:test';
import assert from 'node:assert/strict';
import {preferredModel, modelKey} from '../src/model-choice.ts';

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
