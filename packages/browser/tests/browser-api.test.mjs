import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {transform} from 'esbuild';

// Exercise the actual Chromium adapter with controllable Mojo response timing.
const source = await readFile(new URL('../overlay/chrome/browser/resources/webui_browser/hydra/api.ts', import.meta.url), 'utf8');
const {code} = await transform(source, {loader: 'ts', format: 'cjs'});
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}
async function fixture({delayedClose = false} = {}) {
  let observer;
  const historyStarted = deferred(), back = deferred(), binding = deferred();
  const tabs = [{id: 'tab', isActive: true}, {id: 'child', isActive: false}];
  const closeRequests = [];
  class Guest {
    $ = {
      bindNewPipeAndPassReceiver: () => this,
      close: () => back.reject(new Error('Message pipe closed.')),
    };
    canGoBack() {historyStarted.resolve(); return back.promise;}
    canGoForward() {return Promise.resolve({canGoForward: false});}
  }
  const modules = {
    '/tab_strip_api/tab_strip_api.mojom-webui.js': {TabStripService: {getRemote: () => ({
      getTabs: async () => ({tabStrip: {data: {}, children: tabs.map(tab => ({data: {tab}}))}, stream: {handle: null}}),
      closeNodes: async ids => {closeRequests.push(ids); if (!delayedClose) observer.onNodesClosed({nodeIds: ids});},
    })}},
    '/tab_strip_api/tab_strip_observation.js': {TabStripObservation: class {
      constructor(callbacks) {observer = callbacks;}
      bind() {}
    }},
    '../browser.mojom-webui.js': {GuestHandlerRemote: Guest, browserProxyFactory: {getInstance: () => ({
      handler: {getGuestIdForTabId: () => binding.promise},
    })}},
  };
  const module = {exports: {}};
  const document = {createElement: () => ({style: {}})};
  const MutationObserver = class {observe() {}};
  new Function('require', 'module', 'exports', 'document', 'MutationObserver', code)(
    name => {assert.ok(modules[name], name); return modules[name];}, module, module.exports, document, MutationObserver);
  const {api} = await module.exports.connect({
    $: {contentRegion: {}}, shadowRoot: {append() {}}, getAttribute: () => null,
  });
  return {api, binding, historyStarted, back, closeRequests, finishCloses: ids => observer.onNodesClosed({nodeIds: ids})};
}

test('closing a tab retires pending history queries without surfacing the disposed pipe', async () => {
  const {api, binding, historyStarted} = await fixture();
  binding.resolve();
  const history = api.tabs.history('tab');
  await historyStarted.promise;
  await api.tabs.close('tab');
  assert.deepEqual(await history, {canGoBack: false, canGoForward: false});
  assert.deepEqual(api.tabs.list().map(tab => tab.id), ['child']);
});

test('history errors from a still-live tab remain visible', async () => {
  const {api, binding, historyStarted, back} = await fixture();
  binding.resolve();
  const history = api.tabs.history('tab');
  await historyStarted.promise;
  back.reject(new Error('Message pipe closed.'));
  await assert.rejects(history, /Message pipe closed/);
  assert.equal(api.tabs.list().length, 2);
});

test('normal history results still enable navigation', async () => {
  const {api, binding, back} = await fixture();
  binding.resolve();
  back.resolve({canGoBack: true});
  assert.deepEqual(await api.tabs.history('tab'), {canGoBack: true, canGoForward: false});
});

test('bulk close submits every native target once even while unload remains pending', async () => {
  const {api, closeRequests, finishCloses} = await fixture({delayedClose: true});
  await api.tabs.closeMany(['tab', 'child']);
  assert.deepEqual(closeRequests, [['tab', 'child']]);
  assert.equal(api.tabs.list().length, 2, 'acknowledgement must not erase live tabs');
  finishCloses(['child']);
  assert.deepEqual(api.tabs.list().map(tab => tab.id), ['tab']);
  finishCloses(['tab']);
  assert.deepEqual(api.tabs.list(), []);
});
