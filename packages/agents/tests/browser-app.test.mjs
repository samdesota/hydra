import test from 'node:test';
import assert from 'node:assert/strict';
import {appTabTool, formatAppSnapshot, isAppTabUrl} from '../server/browser-app.mjs';

const tabId = '3f4f5f2a-1111-4c4c-8d8d-123456789abc', installationId = 'app-mail';
const info = {id: tabId, title: 'Email', url: `hydra-app://${installationId}/review`, installationId};
// The shell's browserApp command, with an app document behind it. A legacy
// app runs the old action handler: anything but click/press types into the target.
function fakeShell({legacy = false} = {}) {
  const sent = [];
  let route = '/review', name = '', checked = false;
  const snapshot = act => ({title: 'Email', truncated: false, limit: act.limit ?? 6000, lines: act.target === 'e9' ? ['- text: Section only'] : ['- heading "Needs review (3)" [level=1]', '- button "Approve" [ref=e1]',
    `- textbox "Search" [ref=e2]${name ? ` value="${name}"` : ''}`, `- checkbox "Past events" [ref=e3] [${checked ? 'checked' : 'unchecked'}]`, `- text: Hello ${name}`]});
  const send = async command => {
    sent.push(command);
    assert.equal(command.type, 'browserApp'); assert.equal(command.tabId, tabId);
    const {action} = command;
    if (action.type === 'navigate') {route = action.route; return {route};}
    if (action.type === 'info') return {title: 'Email', route, capability: 'cap-1'};
    if (action.type === 'frame') return {shell: 'window-1', visible: true, route, rect: {x: 300, y: 50, width: 800, height: 600}};
    const act = action.act;
    if (legacy) {
      if (act.type === 'press') return {route, result: {pressed: act.key}};
      if (!act.target) throw new Error(`${act.type} needs a target (CSS selector or visible text)`);
      if (act.type === 'click') return {route, result: {clicked: act.target}};
      name = act.text ?? ''; return {route, result: {typed: act.target}};
    }
    if (act.type === 'probe') return {route, result: {actions: ['hover', 'check'], route: '/live-route'}};
    if (act.type === 'snapshot') return {route, result: snapshot(act)};
    if (act.type === 'type') name = act.text;
    if (act.type === 'check') checked = act.checked;
    return {route, result: {[act.type]: act.target || act.key}};
  };
  return {send, sent, state: () => ({name, checked})};
}
const textOf = result => result.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
// Actions sent to the app, without the probes that read the route after each one.
const acts = shell => shell.sent.map(entry => entry.action.act).filter(act => act && act.type !== 'probe');
const probes = shell => shell.sent.filter(entry => entry.action.act?.type === 'probe').length;

test('app tab URLs are recognized; snapshots are a compact outline with refs', () => {
  assert.ok(isAppTabUrl('hydra-app://notes') && isAppTabUrl('hydra-app://notes/a/b'));
  assert.ok(!isAppTabUrl('https://example.com') && !isAppTabUrl('hydra-app://../x'));
  const text = formatAppSnapshot({title: 'Email', route: '/review', installationId, snapshot: {lines: ['- button "Save" [ref=e1] [disabled]', '- text: Body'], truncated: true, limit: 6000}});
  assert.match(text, /- App: app-mail \(Email\)\n- Route: \/review\n\n### Page\n- button "Save" \[ref=e1\] \[disabled\]\n- text: Body/);
  assert.match(text, /cut at 6000 characters; call browser_snapshot with target/);
});

test('browser tools act on app tabs through the shell and return short results', async () => {
  const shell = fakeShell(), run = (name, args = {}) => appTabTool({name, args, tabId, info, send: shell.send});
  assert.match(textOf(await run('browser_snapshot')), /button "Approve" \[ref=e1\]/);
  assert.equal(textOf(await run('browser_snapshot', {target: 'e9'})).split('### Page\n')[1], '- text: Section only', 'snapshots can be scoped to a section');
  const typed = textOf(await run('browser_type', {target: 'e2', text: 'Ada', submit: true}));
  assert.doesNotMatch(typed, /### Page/, 'actions do not return a whole snapshot'); assert.match(typed, /Route: \/live-route/, 'the app’s own route, not the host’s debounced one');
  assert.deepEqual(acts(shell).at(-1), {type: 'type', target: 'e2', text: 'Ada', submit: true});
  const before = probes(shell);
  await run('browser_click', {target: 'e1', doubleClick: true});
  assert.deepEqual(acts(shell).at(-1), {type: 'click', target: 'e1', double: true});
  assert.equal(probes(shell) - before, 2, 'double-click checks support first, then reads the route');
  await run('browser_fill_form', {fields: [{target: 'e3', type: 'checkbox', value: 'true'}, {target: 'e2', type: 'textbox', value: 'Grace'}]});
  assert.deepEqual(acts(shell).slice(-2), [{type: 'check', target: 'e3', checked: true}, {type: 'type', target: 'e2', text: 'Grace'}]);
  assert.deepEqual(shell.state(), {name: 'Grace', checked: true});
  await run('browser_press_key', {key: 'Escape'});
  assert.deepEqual(acts(shell).at(-1), {type: 'press', key: 'Escape'});
  assert.match(textOf(await run('browser_navigate', {url: '/settings'})), /Route: \/settings\n\n### Page/, 'navigation shows the new page');
  await run('browser_navigate', {url: `hydra-app://${installationId}/review?filter=all`});
  assert.equal(shell.sent.filter(entry => entry.action.type === 'navigate').at(-1).action.route, '/review?filter=all');
  await assert.rejects(run('browser_navigate', {url: 'https://example.com'}), /navigate within the app/);
  await assert.rejects(run('browser_navigate', {url: 'hydra-app://other-app/'}), /its own app/);
  assert.equal(textOf(await run('browser_wait_for', {text: 'Needs review', time: 1})), '“Needs review” is on the page.');
  await assert.rejects(run('browser_wait_for', {text: 'Never shown', time: 0.3}), /did not appear/);
  assert.equal(textOf(await run('browser_find', {text: 'approve'})), '- button "Approve" [ref=e1]');
  assert.equal(acts(shell).at(-1).limit, 40000, 'find searches past the default outline size');
  await assert.rejects(run('browser_drag', {startTarget: 'e1', endTarget: 'e2'}), /not available on app tabs/);
  await assert.rejects(run('browser_click', {}), /Give a target/);
});

test('an app on its outdated bootstrap (Hydra’s failed to load) refuses hover, checkbox setting and double-click instead of typing into fields', async () => {
  const shell = fakeShell({legacy: true}), run = (name, args = {}) => appTabTool({name, args, tabId, info, send: shell.send});
  await run('browser_type', {target: 'Search', text: 'Ada'});
  await assert.rejects(run('browser_hover', {target: 'Search'}), /Hover is unavailable right now. This app is running the outdated bootstrap/);
  await assert.rejects(run('browser_fill_form', {fields: [{target: 'Past events', type: 'checkbox', value: 'true'}]}), /checkboxes.*outdated bootstrap/);
  await assert.rejects(run('browser_click', {target: 'Approve', doubleClick: true}), /Double-click is unavailable/);
  assert.deepEqual(shell.state(), {name: 'Ada', checked: false}, 'the field was not cleared and nothing was misapplied');
  assert.ok(!acts(shell).some(act => ['hover', 'check'].includes(act.type) || act.double), 'only side-effect-free probes were sent');
  await assert.rejects(run('browser_snapshot'), /outdated bootstrap.*Reopen the app tab/);
  await run('browser_click', {target: 'Approve'});
  assert.deepEqual(acts(shell).at(-1), {type: 'click', target: 'Approve'});
});

test('app tab screenshots capture the shell window when visible and the hidden renderer otherwise; console reads frontend logs', async () => {
  const shell = fakeShell(), captured = [], rendered = [];
  const apps = {
    logs: (id, query) => {assert.equal(id, installationId); assert.deepEqual(query, {target: 'frontend', level: 'warn', limit: 200}); return {entries: [{level: 'error', message: 'Uncaught boom'}]};},
    renderPreview: async command => {rendered.push(command); return {png: 'UE5H'};},
  };
  const capture = async (rect, token) => {captured.push({rect, token}); return 'iVBO';};
  const shot = await appTabTool({name: 'browser_take_screenshot', args: {}, tabId, info, send: shell.send, apps, capture});
  assert.deepEqual(captured, [{rect: {x: 300, y: 50, width: 800, height: 600}, token: 'window-1'}]);
  assert.equal(shot.content[1].data, 'iVBO');
  const hidden = async command => command.action.type === 'frame' ? {shell: 'window-1', visible: false, route: '/review'} : shell.send(command);
  const offscreen = await appTabTool({name: 'browser_take_screenshot', args: {}, tabId, info, send: hidden, apps, capture});
  assert.deepEqual(rendered, [{app: installationId, route: '/review', capture: true}]);
  assert.match(textOf(offscreen), /not on screen/); assert.equal(offscreen.content[1].data, 'UE5H');
  assert.match(textOf(await appTabTool({name: 'browser_console_messages', args: {level: 'warning'}, tabId, info, send: shell.send, apps})), /\[error\] Uncaught boom/);
});
