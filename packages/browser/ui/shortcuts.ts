// Window-wide keyboard shortcuts, registered at runtime by id.
//
// A binding names modifiers and a physical key (`KeyboardEvent.code`), e.g.
// 'Meta+Alt+KeyT'. Global shortcuts are mirrored into the native shortcut table
// (patch 0036, hydra/shortcut_registry.cc), which consumes the key before pages,
// apps or the shell see it and reports it back as a `hydra-shortcut` event, so
// adding or rebinding a shortcut never needs a Chromium rebuild. Shell-scoped
// shortcuts only apply while the shell itself has focus, leaving the key to
// pages otherwise. The DOM keydown listener handles those, and also stands in
// for the native table where there is none (the design sandbox, older builds).

export type ShortcutScope = 'global' | 'shell';

export type ShortcutDefinition = {
  /** Stable identifier; user-configured bindings will be keyed by it. */
  id: string;
  /** Default binding, e.g. 'Meta+KeyB'. */
  keys: string;
  /** Human-readable action name for menus, tooltips and settings. */
  label: string;
  /** 'global' (default) works while a page or app has focus; 'shell' leaves the key to pages. */
  scope?: ShortcutScope;
  /** Fire again while the key is held. */
  repeat?: boolean;
  /** Move keyboard focus to the shell first, for UI that takes typing. */
  focusShell?: boolean;
  run: () => void;
};

export type Binding = {code: string; meta: boolean; alt: boolean; ctrl: boolean; shift: boolean};
/** One row of the native table (`hydraSetShortcuts`). */
export type NativeShortcut = Binding & {id: string; repeat: boolean; focus: boolean};

type KeyLike = Pick<KeyboardEvent, 'code' | 'metaKey' | 'altKey' | 'ctrlKey' | 'shiftKey'>;

const MODIFIERS: Record<string, keyof Omit<Binding, 'code'>> = {
  meta: 'meta', cmd: 'meta', command: 'meta',
  alt: 'alt', option: 'alt',
  control: 'ctrl', ctrl: 'ctrl',
  shift: 'shift',
};
const CODE = /^[A-Za-z][A-Za-z0-9]*$/;
const ID = /^[A-Za-z0-9._:-]{1,64}$/;

export function parseBinding(keys: string): Binding {
  const parts = keys.split('+').map(part => part.trim());
  const code = parts.pop() ?? '';
  if (!CODE.test(code) || MODIFIERS[code.toLowerCase()]) throw new Error(`Shortcut "${keys}" must end with a key code such as KeyB`);
  const binding: Binding = {code, meta: false, alt: false, ctrl: false, shift: false};
  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()];
    if (!modifier || binding[modifier]) throw new Error(`Shortcut "${keys}" has an unknown or repeated modifier "${part}"`);
    binding[modifier] = true;
  }
  return binding;
}

export function matchesBinding(binding: Binding, event: KeyLike) {
  return event.code === binding.code && event.metaKey === binding.meta && event.altKey === binding.alt
    && event.ctrlKey === binding.ctrl && event.shiftKey === binding.shift;
}

const KEY_NAMES: Record<string, string> = {
  Space: 'Space', Enter: '↩', Escape: 'Esc', Backspace: '⌫', Tab: '⇥',
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'",
  BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`',
};

/** macOS-style label, e.g. '⌥⌘T'. */
export function formatBinding(binding: Binding) {
  const key = KEY_NAMES[binding.code] ?? binding.code.replace(/^(Key|Digit|Numpad)/, '');
  return (binding.ctrl ? '⌃' : '') + (binding.alt ? '⌥' : '') + (binding.shift ? '⇧' : '') + (binding.meta ? '⌘' : '') + key;
}

type Entry = ShortcutDefinition & {binding: Binding};

export type ShortcutRegistry = ReturnType<typeof createShortcutRegistry>;

export function createShortcutRegistry(options: {
  /** Receives keydown and `hydra-shortcut` events. */
  target: EventTarget;
  /** Replaces the native table. Absent where there is none. */
  native?: (shortcuts: NativeShortcut[]) => unknown;
}) {
  const entries = new Map<string, Entry>();
  let pending = false, disposed = false;

  function sync() {
    if (!options.native || pending || disposed) return;
    pending = true;
    // Coalesce registrations made in the same task into one native update.
    queueMicrotask(() => {
      pending = false;
      if (disposed) return;
      options.native!([...entries.values()].filter(entry => (entry.scope ?? 'global') === 'global')
        .map(entry => ({id: entry.id, ...entry.binding, repeat: !!entry.repeat, focus: !!entry.focusShell})));
    });
  }

  function keydown(event: Event) {
    const key = event as KeyboardEvent;
    if (key.defaultPrevented || key.isComposing) return;
    // Registration order decides between conflicting bindings, as in the native table.
    for (const entry of entries.values()) {
      if (!matchesBinding(entry.binding, key)) continue;
      key.preventDefault();
      if (!key.repeat || entry.repeat) entry.run();
      return;
    }
  }
  function native(event: Event) {
    const id = (event as CustomEvent<unknown>).detail;
    if (typeof id === 'string') entries.get(id)?.run();
  }
  options.target.addEventListener('keydown', keydown);
  options.target.addEventListener('hydra-shortcut', native);

  return {
    /** Adds a shortcut; returns a function that removes it. */
    register(definition: ShortcutDefinition) {
      if (!ID.test(definition.id)) throw new Error(`Invalid shortcut id "${definition.id}"`);
      if (entries.has(definition.id)) throw new Error(`Shortcut "${definition.id}" is already registered`);
      const entry: Entry = {...definition, binding: parseBinding(definition.keys)};
      entries.set(definition.id, entry);
      sync();
      return () => {
        if (entries.get(definition.id) !== entry) return;
        entries.delete(definition.id);
        sync();
      };
    },
    /** Changes a registered shortcut's binding; null restores its default. */
    rebind(id: string, keys: string | null) {
      const entry = entries.get(id);
      if (!entry) throw new Error(`Unknown shortcut "${id}"`);
      entry.binding = parseBinding(keys ?? entry.keys);
      sync();
    },
    /** The current binding's label (e.g. for tooltips), or '' if unregistered. */
    display(id: string) {
      const entry = entries.get(id);
      return entry ? formatBinding(entry.binding) : '';
    },
    list() {
      return [...entries.values()].map(({binding, ...definition}) => ({...definition, binding: {...binding}}));
    },
    dispose() {
      disposed = true;
      options.target.removeEventListener('keydown', keydown);
      options.target.removeEventListener('hydra-shortcut', native);
      entries.clear();
      options.native?.([]);
    },
  };
}
