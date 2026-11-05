import {Show, createSignal, type JSX} from 'solid-js';
import {ContextMenu} from './context-menu';
import {SpellingMenu} from './spelling-menu';
import {checkSpelling} from './spelling';

declare global {interface Document {
  hydraTextAreaSpellingAtPoint?: (element: HTMLTextAreaElement, x: number, y: number) => number[];
}}
export function SpellingTextarea(props: JSX.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const [target, setTarget] = createSignal<{element: HTMLTextAreaElement; value: string; start: number; end: number; x: number; y: number}>();
  const [error, setError] = createSignal('');
  const close = () => setTarget(undefined);
  function context(event: MouseEvent & {currentTarget: HTMLTextAreaElement}) {
    const element = event.currentTarget;
    if (element.disabled || element.readOnly) return;
    const offsets = element.ownerDocument.hydraTextAreaSpellingAtPoint?.(element, event.clientX, event.clientY);
    if (!offsets || offsets.length !== 2) return;
    const [start, end] = offsets;
    if (start < 0 || end <= start || end > element.value.length || end - start > 100) return;
    event.preventDefault(); event.stopPropagation(); setError('');
    setTarget({element, value: element.value, start, end, x: event.clientX, y: event.clientY});
  }
  function select(value: NonNullable<ReturnType<typeof target>>) {
    if (!value.element.isConnected || value.element.value !== value.value) {close(); return false;}
    value.element.focus(); value.element.setSelectionRange(value.start, value.end); return true;
  }
  function replace(value: NonNullable<ReturnType<typeof target>>, correction: string) {
    if (select(value)) value.element.ownerDocument.execCommand('insertText', false, correction);
    close();
  }
  async function edit(command: string) {
    const value = target();
    if (!value || !select(value)) return;
    if (command === 'selectAll') {value.element.select(); close(); return;}
    if (command === 'paste') {
      try {
        const text = await navigator.clipboard.readText();
        if (target() === value) replace(value, text);
      } catch {setError('Paste with ⌘V or Ctrl+V.');}
      return;
    }
    value.element.ownerDocument.execCommand(command); close();
  }
  return <><textarea {...props} spellcheck={true} onContextMenu={context}/>
    <Show when={target()} keyed>{value => <ContextMenu x={value.x} y={value.y} label="Text options" class="agent-text-menu" close={close}>
      <SpellingMenu selection={{word: value.value.slice(value.start, value.end), context: value.value.slice(Math.max(0, value.start - 180), value.end + 180), replace: correction => replace(value, correction)}} check={checkSpelling} labelClass="agent-text-menu-label"/>
      <button type="button" role="menuitem" onClick={() => void edit('undo')}>Undo</button>
      <button type="button" role="menuitem" onClick={() => void edit('redo')}>Redo</button><hr/>
      <button type="button" role="menuitem" onClick={() => void edit('cut')}>Cut</button>
      <button type="button" role="menuitem" onClick={() => void edit('copy')}>Copy</button>
      <button type="button" role="menuitem" onClick={() => void edit('paste')}>Paste</button>
      <button type="button" role="menuitem" onClick={() => void edit('selectAll')}>Select all</button>
      <Show when={error()}><div role="status" class="agent-text-menu-label">{error()}</div></Show>
    </ContextMenu>}</Show>
  </>;
}
