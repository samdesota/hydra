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

export type PreviewAction = {type: 'click' | 'type' | 'press'; target?: string; text?: string; key?: string; submit?: boolean};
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
  try {const match = document.querySelector(target); if (match) return match;} catch {}
  const wanted = target.replace(/\s+/g, ' ').trim().toLowerCase();
  const candidates = [...document.querySelectorAll(fields ? 'input,textarea,select,[contenteditable=""],[contenteditable=true]' : interactive)].filter(visible);
  const named = candidates.map(element => ({element, name: accessibleName(element).toLowerCase()}));
  const found = named.find(entry => entry.name === wanted) || named.find(entry => entry.name.includes(wanted));
  if (!found) throw new Error(`No visible ${fields ? 'field' : 'control'} matches "${target}". Use apps_preview inspect to list controls.`);
  return found.element;
}
const label = (element: Element) => `${element.tagName.toLowerCase()} "${accessibleName(element).slice(0, 80)}"`;
/** Performs a host-requested interaction inside the app document. */
export async function runPreviewAction(action: PreviewAction) {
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
    return {clicked: label(element)};
  }
  const element = findTarget(action.target, true) as HTMLElement;
  element.focus();
  const text = action.text ?? '';
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    // Use the prototype setter so frameworks observing `value` see the change.
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
    setter ? setter.call(element, text) : (element.value = text);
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
