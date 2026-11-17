import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createShortcutRegistry, formatBinding, matchesBinding, parseBinding, type NativeShortcut} from '../ui/shortcuts';

const key = (code: string, modifiers: {meta?: boolean; alt?: boolean; ctrl?: boolean; shift?: boolean} = {}, repeat = false) => {
  const event = new Event('keydown', {cancelable: true}) as KeyboardEvent;
  Object.assign(event, {code, metaKey: !!modifiers.meta, altKey: !!modifiers.alt, ctrlKey: !!modifiers.ctrl, shiftKey: !!modifiers.shift, repeat, isComposing: false});
  return event;
};
const tick = () => new Promise(resolve => setTimeout(resolve));

test('bindings parse modifiers in any order and match exact physical keys', () => {
  const binding = parseBinding('Alt+Meta+KeyT');
  assert.deepEqual(binding, {code: 'KeyT', meta: true, alt: true, ctrl: false, shift: false});
  assert.deepEqual(parseBinding('cmd+option+control+shift+Digit1'), {code: 'Digit1', meta: true, alt: true, ctrl: true, shift: true});
  assert.equal(matchesBinding(binding, key('KeyT', {meta: true, alt: true})), true);
  assert.equal(matchesBinding(binding, key('KeyT', {meta: true})), false);
  assert.equal(matchesBinding(binding, key('KeyT', {meta: true, alt: true, shift: true})), false);
  assert.equal(matchesBinding(binding, key('KeyY', {meta: true, alt: true})), false);
  assert.equal(formatBinding(parseBinding('Control+Alt+Shift+Meta+KeyT')), '⌃⌥⇧⌘T');
  assert.equal(formatBinding(parseBinding('Meta+BracketLeft')), '⌘[');
  for (const bad of ['', 'Meta', 'Meta+', 'Hyper+KeyT', 'Meta+Meta+KeyT', 'Meta+t-x']) assert.throws(() => parseBinding(bad), bad);
});

test('global shortcuts sync to the native table once per task; shell shortcuts stay in the DOM', async () => {
  const target = new EventTarget(), tables: NativeShortcut[][] = [];
  const registry = createShortcutRegistry({target, native: list => tables.push(list)});
  const remove = registry.register({id: 'toggle-sidebar', keys: 'Meta+KeyB', label: 'Toggle sidebar', run() {}});
  registry.register({id: 'new-tab', keys: 'Meta+KeyT', label: 'New tab', focusShell: true, run() {}});
  registry.register({id: 'filter', keys: 'Meta+KeyF', label: 'Filter', scope: 'shell', run() {}});
  await tick();
  assert.deepEqual(tables, [[
    {id: 'toggle-sidebar', code: 'KeyB', meta: true, alt: false, ctrl: false, shift: false, repeat: false, focus: false},
    {id: 'new-tab', code: 'KeyT', meta: true, alt: false, ctrl: false, shift: false, repeat: false, focus: true},
  ]]);
  remove();
  registry.rebind('new-tab', 'Meta+Shift+KeyN');
  await tick();
  assert.deepEqual(tables.at(-1)!.map(row => [row.id, row.code, row.shift]), [['new-tab', 'KeyN', true]]);
  assert.equal(registry.display('new-tab'), '⇧⌘N');
  registry.rebind('new-tab', null);
  assert.equal(registry.display('new-tab'), '⌘T');
  registry.dispose();
  assert.deepEqual(tables.at(-1), []);
});

test('native events and DOM keys run shortcuts; repeats only when allowed', () => {
  const target = new EventTarget(), runs: string[] = [];
  const registry = createShortcutRegistry({target});
  registry.register({id: 'toggle-sidebar', keys: 'Meta+KeyB', label: 'Toggle sidebar', run: () => runs.push('toggle')});
  registry.register({id: 'zoom', keys: 'Meta+Equal', label: 'Zoom', repeat: true, run: () => runs.push('zoom')});
  target.dispatchEvent(new CustomEvent('hydra-shortcut', {detail: 'toggle-sidebar'}));
  target.dispatchEvent(new CustomEvent('hydra-shortcut', {detail: 'unknown'}));
  const first = key('KeyB', {meta: true});
  target.dispatchEvent(first);
  assert.equal(first.defaultPrevented, true);
  const held = key('KeyB', {meta: true}, true);
  target.dispatchEvent(held);
  assert.equal(held.defaultPrevented, true, 'held shortcut keys stay consumed');
  target.dispatchEvent(key('Equal', {meta: true}, true));
  const plain = key('KeyB');
  target.dispatchEvent(plain);
  assert.equal(plain.defaultPrevented, false);
  assert.deepEqual(runs, ['toggle', 'toggle', 'zoom']);
  assert.throws(() => registry.register({id: 'zoom', keys: 'Meta+KeyZ', label: 'Again', run() {}}), /already registered/);
  assert.throws(() => registry.register({id: "bad'id", keys: 'Meta+KeyZ', label: 'Bad', run() {}}), /Invalid shortcut id/);
});
