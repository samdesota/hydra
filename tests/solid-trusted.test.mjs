import assert from 'node:assert/strict';
import {test} from 'node:test';
import {transformAsync} from '@babel/core';
import solidTrusted from '../tools/solid-trusted.mjs';
import {registerTemplates} from '../tools/solid-trusted-runtime.mjs';

test('component templates share one private policy and reject unregistered HTML', () => {
  let creations = 0, rules;
  globalThis.trustedTypes = {createPolicy(name, callbacks) {
    assert.equal(name, 'hydra-shell');
    assert.equal(++creations, 1, 'duplicate policies are forbidden by Chromium CSP');
    rules = callbacks;
    return {createHTML: value => ({trusted: callbacks.createHTML(value)})};
  }};
  try {
    const first = registerTemplates(['<button>First</button>']);
    const second = registerTemplates(['<svg></svg>']);
    assert.deepEqual(first('<button>First</button>'), {trusted: '<button>First</button>'});
    assert.deepEqual(second('<svg></svg>'), {trusted: '<svg></svg>'});
    assert.throws(() => first('<svg></svg>'), /Non-static/);
    assert.throws(() => rules.createHTML('<img onerror="alert(1)">'), /Non-static/);
  } finally { delete globalThis.trustedTypes; }
});

test('compiler registers literals before eager initialization and refuses dynamic templates', async () => {
  const options = {plugins: [solidTrusted], configFile: false, babelrc: false};
  const result = await transformAsync('import {template as t} from "solid-js/web"; const button=t("<button></button>");', options);
  assert.ok(result.code.includes('from "hydra:static-html"'));
  assert.ok(result.code.indexOf('const __hydraHtml') < result.code.indexOf('const button'));
  await assert.rejects(() => transformAsync('import {template} from "solid-js/web"; template(userInput);', options), /must be static/);
});
