import type {AppConnection} from './client';
// Diagnostics come from this app's own isolated document, never the shell.
// `settled` fires after each report, once the DOM has been quiet briefly; the
// host uses it to know when a preview is ready to capture or act on.
export function reportPreview(connection: AppConnection, settled: () => void = () => {}) {
  const errors: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const controls = [...document.querySelectorAll('button,input,textarea,select,a[href],[role=button],[role=tab],[role=switch],[role=checkbox]')].slice(0, 80).map(element => ({
        tag: element.tagName.toLowerCase(), name: (element.getAttribute('name') || '').slice(0, 200),
        label: accessibleName(element).slice(0, 200),
      }));
      void connection.call('preview.report', {text: document.body.innerText.slice(0, 12000), controls, errors: errors.slice(-10)}).catch(() => {}).finally(settled);
    }, 150);
  };
  const error = (value: unknown) => {errors.push(String(value).slice(0, 1000)); send();};
  addEventListener('error', event => error(event.message));
  addEventListener('unhandledrejection', event => error(event.reason));
  new MutationObserver(send).observe(document.body, {childList: true, subtree: true, characterData: true});
  send();
}

type Level = 'debug' | 'info' | 'warn' | 'error';
const levels: Record<string, Level> = {debug: 'debug', trace: 'debug', log: 'info', info: 'info', warn: 'warn', error: 'error'};
const describe = (value: unknown): string => {
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  if (typeof value === 'string') return value;
  try {return JSON.stringify(value) ?? String(value);} catch {return String(value);}
};
/**
 * Records the app document's console output and uncaught errors so agents can
 * read them with `apps_logs` (target "frontend"). Batched; never blocks the app.
 */
export function captureConsole(connection: AppConnection) {
  let queue: {level: Level; message: string; time: number}[] = [], timer: ReturnType<typeof setTimeout> | undefined, dropped = 0;
  const flush = () => {
    timer = undefined;
    const entries = queue.splice(0, 50);
    if (dropped) {entries.push({level: 'warn', message: `${dropped} console messages were dropped (too many).`, time: Date.now()}); dropped = 0;}
    if (entries.length) void connection.call('logs.report', {entries: entries.map(entry => ({...entry, message: entry.message.slice(0, 8000)}))}).catch(() => {});
    if (queue.length) timer = setTimeout(flush, 250);
  };
  const add = (level: Level, message: string) => {
    if (queue.length >= 200) {dropped++; return;}
    queue.push({level, message, time: Date.now()});
    timer ??= setTimeout(flush, 100);
  };
  for (const [method, level] of Object.entries(levels)) {
    const original = (console as any)[method] as (...args: unknown[]) => void;
    (console as any)[method] = (...args: unknown[]) => {add(level, args.map(describe).join(' ')); return original.apply(console, args);};
  }
  addEventListener('error', event => add('error', `Uncaught ${event.error ? describe(event.error) : event.message}${event.filename ? ` (${event.filename}:${event.lineno})` : ''}`));
  addEventListener('unhandledrejection', event => add('error', `Unhandled rejection: ${describe(event.reason)}`));
}

// `snapshot` outlines the visible page in document order, each control once
// with a stable ref (`e12`) that later actions accept as their target; `target`
// limits it to one section. `probe` reports which actions this bundle supports:
// bundles built before it reject it without side effects. Agents use these on
// live app tabs (browser tools) and hidden previews alike.
export type PreviewAction = {type: 'click' | 'type' | 'press' | 'hover' | 'check' | 'snapshot' | 'probe'; target?: string; text?: string; key?: string; submit?: boolean; double?: boolean; checked?: boolean; limit?: number};
export const previewActions = ['click', 'type', 'press', 'hover', 'check', 'snapshot', 'probe', 'double-click'] as const;
function accessibleName(element: Element) {
  const labelled = element.getAttribute('aria-labelledby');
  const byId = labelled ? labelled.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ') : '';
  const labels = 'labels' in element ? [...((element as HTMLInputElement).labels || [])].map(label => label.textContent || '').join(' ') : '';
  return (element.getAttribute('aria-label') || byId || labels || (element as HTMLElement).innerText || element.textContent || element.getAttribute('placeholder') || element.getAttribute('title') || element.getAttribute('name') || '').replace(/\s+/g, ' ').trim();
}
const interactive = 'button,a[href],input,textarea,select,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=switch],[role=checkbox],[role=radio],[contenteditable=""],[contenteditable=true],[tabindex]';
function visible(element: Element) {const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0;}
/** Finds an element by CSS selector or by its visible text, label, placeholder or title. */
export function findTarget(target: string, fields = false): Element {
  if (/^e\d+$/.test(target)) {
    const match = document.querySelector(`[data-hydra-ref="${target}"]`);
    if (match?.isConnected) return match;
    throw new Error(`Element ${target} is no longer on the page. Take a new snapshot for current refs.`);
  }
  try {const match = document.querySelector(target); if (match) return match;} catch {}
  const wanted = target.replace(/\s+/g, ' ').trim().toLowerCase();
  const candidates = [...document.querySelectorAll(fields ? 'input,textarea,select,[contenteditable=""],[contenteditable=true]' : interactive)].filter(visible);
  const named = candidates.map(element => ({element, name: accessibleName(element).toLowerCase()}));
  const found = named.find(entry => entry.name === wanted) || named.find(entry => entry.name.includes(wanted));
  if (!found) throw new Error(`No visible ${fields ? 'field' : 'control'} matches "${target}". Take a snapshot (or apps_preview inspect) to list controls and their refs.`);
  return found.element;
}
const label = (element: Element) => `${element.tagName.toLowerCase()} "${accessibleName(element).slice(0, 80)}"`;
let refSequence = 0;
const roles: Record<string, string> = {a: 'link', button: 'button', select: 'combobox', textarea: 'textbox', summary: 'button'};
function role(element: Element) {
  const explicit = element.getAttribute('role');
  if (explicit) return explicit;
  if (element instanceof HTMLInputElement) return ['checkbox', 'radio'].includes(element.type) ? element.type : ['button', 'submit', 'reset'].includes(element.type) ? 'button' : 'textbox';
  return roles[element.tagName.toLowerCase()] || element.tagName.toLowerCase();
}
// Controls in the outline. Labels and focusable containers are walked into
// rather than listed, so their contents appear once.
const outlineControl = 'button,a[href],input,textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=switch],[role=checkbox],[role=radio],[contenteditable=""],[contenteditable=true]';
const blocks = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DD', 'DETAILS', 'DIALOG', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TD', 'TH', 'TR', 'UL']);
const quote = (value: string, max = 120) => JSON.stringify(value.length > max ? value.slice(0, max) + '…' : value);
function controlLine(element: Element) {
  let ref = element.getAttribute('data-hydra-ref');
  if (!ref) {ref = `e${++refSequence}`; element.setAttribute('data-hydra-ref', ref);}
  const name = accessibleName(element);
  let line = `- ${role(element)}${name ? ' ' + quote(name) : ''} [ref=${ref}]`;
  const field = (element instanceof HTMLInputElement && element.type !== 'password' && !['checkbox', 'radio'].includes(element.type)) || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;
  if (field && (element as HTMLInputElement).value && (element as HTMLInputElement).value !== name) line += ` value=${quote((element as HTMLInputElement).value, 200)}`;
  const checked = element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type) ? element.checked : element.getAttribute('aria-checked') ? element.getAttribute('aria-checked') === 'true' : undefined;
  if (checked !== undefined) line += checked ? ' [checked]' : ' [unchecked]';
  if (element.getAttribute('aria-selected') === 'true' || element.getAttribute('aria-current')) line += ' [selected]';
  if ((element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true') line += ' [disabled]';
  const href = element instanceof HTMLAnchorElement ? element.getAttribute('href') : null;
  if (href && !href.startsWith('#')) line += ` href=${quote(href, 200)}`;
  return line;
}
/**
 * The visible page as a compact outline in document order: headings, text
 * runs and each control once (with its ref). Bounded by `limit` characters.
 */
export function snapshotDocument(options: {target?: string; limit?: number} = {}) {
  const limit = Math.min(Math.max(options.limit ?? 6000, 500), 40000);
  const root = options.target ? findTarget(options.target) : document.body;
  const lines: string[] = [];
  let size = 0, truncated = false, text = '';
  const push = (line: string) => {
    if (truncated) return;
    if (size + line.length > limit) {truncated = true; return;}
    lines.push(line); size += line.length + 1;
  };
  const flush = () => {const value = text.replace(/\s+/g, ' ').trim(); text = ''; if (value) push(`- text: ${value.length > 1000 ? value.slice(0, 1000) + '…' : value}`);};
  const walk = (node: Node) => {
    if (truncated) return;
    if (node.nodeType === Node.TEXT_NODE) {text += node.textContent || ''; return;}
    if (!(node instanceof Element) || ['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(node.tagName)) return;
    if (!node.checkVisibility({visibilityProperty: true})) return;
    if (node.matches(outlineControl) || (node.matches('[tabindex]:not([tabindex^="-"])') && !node.querySelector(outlineControl))) {flush(); push(controlLine(node)); return;}
    const heading = /^H([1-6])$/.exec(node.tagName);
    if (heading) {flush(); const value = (node.textContent || '').replace(/\s+/g, ' ').trim(); if (value) push(`- heading ${quote(value)} [level=${heading[1]}]`); return;}
    if (node.tagName === 'IMG') {const alt = node.getAttribute('alt'); if (alt) {flush(); push(`- img ${quote(alt)}`);} return;}
    const block = blocks.has(node.tagName);
    if (block) flush();
    for (const child of node.childNodes) walk(child);
    if (block) flush();
  };
  walk(root); flush();
  return {title: document.title, lines, truncated, limit};
}
/** Performs a host-requested interaction inside the app document. */
export async function runPreviewAction(action: PreviewAction) {
  if (action.type === 'probe') return {actions: previewActions};
  if (action.type === 'snapshot') return snapshotDocument({target: action.target, limit: action.limit});
  if (action.type === 'press') {
    const target = (action.target ? findTarget(action.target) : document.activeElement || document.body) as HTMLElement;
    const key = action.key || 'Enter';
    for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, {key, bubbles: true, cancelable: true}));
    return {pressed: key, element: label(target)};
  }
  if (!action.target) throw new Error(`${action.type} needs a target (CSS selector or visible text)`);
  if (action.type === 'click') {
    const element = findTarget(action.target) as HTMLElement;
    element.scrollIntoView({block: 'center'});
    element.focus?.();
    element.click();
    if (action.double) {element.click(); element.dispatchEvent(new MouseEvent('dblclick', {bubbles: true, cancelable: true}));}
    return {clicked: label(element)};
  }
  if (action.type === 'hover') {
    const element = findTarget(action.target) as HTMLElement;
    element.scrollIntoView({block: 'center'});
    for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove'])
      element.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, {bubbles: !type.endsWith('enter'), cancelable: true}));
    return {hovered: label(element)};
  }
  if (action.type === 'check') {
    const element = findTarget(action.target, true) as HTMLElement;
    const current = element instanceof HTMLInputElement ? element.checked : element.getAttribute('aria-checked') === 'true';
    if (current !== (action.checked ?? true)) element.click();
    return {checked: action.checked ?? true, element: label(element)};
  }
  const element = findTarget(action.target, true) as HTMLElement;
  element.focus();
  const text = action.text ?? '';
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    // Use the prototype setter so frameworks observing `value` see the change.
    // A select takes an option's value or its visible label.
    const value = element instanceof HTMLSelectElement ? ([...element.options].find(option => option.value === text) || [...element.options].find(option => option.label.trim() === text.trim()))?.value ?? text : text;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
    setter ? setter.call(element, value) : (element.value = value);
    element.dispatchEvent(new Event('input', {bubbles: true}));
    element.dispatchEvent(new Event('change', {bubbles: true}));
  } else {element.textContent = text; element.dispatchEvent(new InputEvent('input', {bubbles: true}));}
  if (action.submit) {
    const form = (element as HTMLInputElement).form;
    if (form) form.requestSubmit();
    else for (const type of ['keydown', 'keyup']) element.dispatchEvent(new KeyboardEvent(type, {key: 'Enter', bubbles: true, cancelable: true}));
  }
  return {typed: label(element)};
}
