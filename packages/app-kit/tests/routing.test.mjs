import test from 'node:test';
import assert from 'node:assert/strict';
import {appRoute, appUrl, appIdFromUrl, parseAppUrl} from '../src/tabs.ts';
import {routeLink} from '../src/links.ts';
import {portConnection} from '../src/port.ts';

test('app URLs carry an optional in-app route', () => {
  assert.equal(appUrl('app-notes'), 'hydra-app://app-notes');
  assert.equal(appUrl('app-notes', '/'), 'hydra-app://app-notes');
  assert.equal(appUrl('app-notes', '/notes/42?view=edit#body'), 'hydra-app://app-notes/notes/42?view=edit#body');
  assert.deepEqual(parseAppUrl('hydra-app://app-notes'), {id: 'app-notes', route: '/'});
  assert.deepEqual(parseAppUrl('hydra-app://app-notes/files'), {id: 'app-notes', route: '/files'});
  assert.equal(appIdFromUrl('hydra-app://app-notes/notes/a b'), 'app-notes');
  assert.equal(parseAppUrl('hydra-app://app-notes/notes/a b').route, '/notes/a%20b');
  for (const url of ['hydra-app://../escape', 'hydra-app://app-notes?path=/x', 'hydra-app://app-notes//evil.example', 'https://example.com', 'hydra-app://App/x'])
    assert.equal(parseAppUrl(url), undefined, url);
  assert.throws(() => appUrl('app-notes', 'notes'));
});

test('routes from app documents are bounded, relative and canonical', () => {
  assert.equal(appRoute('/notes/../files'), '/files');
  for (const value of ['notes', '//evil.example/x', '/a\\b', '/a\nb', '/' + 'x'.repeat(2048), 42, null, undefined])
    assert.equal(appRoute(value), undefined, String(value));
});

test('links to the app document become routes; web links do not', () => {
  const base = 'chrome-untrusted://hydra-app/?%3Cdiv%3E';
  assert.equal(routeLink('/notes/42', base), '/notes/42');
  assert.equal(routeLink('?tab=2', base), '/?tab=2');
  assert.equal(routeLink('https://example.com/notes', base), undefined);
  assert.equal(routeLink('chrome-untrusted://other/x', base), undefined);
  assert.equal(routeLink('javascript:alert(1)', base), undefined);
});

test('the port carries the saved route in, route reports out, and host navigations in', async t => {
  const {port1, port2} = new MessageChannel();
  t.after(() => {port1.close(); port2.close();});
  const reports = [];
  port2.onmessage = ({data}) => reports.push(data);
  const connection = portConnection(port1, {}, 'test', '/notes/7');
  assert.equal(connection.route.initial, '/notes/7');
  const spare = new MessageChannel(); t.after(() => {spare.port1.close(); spare.port2.close();});
  assert.equal(portConnection(spare.port1, {}, 'test', '//evil').route.initial, '/');
  connection.route.report('/files'); connection.route.report('https://evil.example');
  const followed = [];
  const stop = connection.route.follow(path => followed.push(path));
  port2.postMessage({type: 'navigate', path: '/notes/9'});
  port2.postMessage({type: 'navigate', path: 'not-a-route'});
  await new Promise(resolve => setTimeout(resolve, 20));
  connection.navigate('/files?x=1');
  stop(); connection.navigate('/ignored');
  assert.deepEqual(reports, [{type: 'route', path: '/files'}]);
  assert.deepEqual(followed, ['/notes/9', '/files?x=1']);
});
