import {Show, createSignal, onCleanup, untrack, type JSX} from 'solid-js';

/** Replace the select button while editing, so the input is never inside a button. */
export function TabName(props: {
  name: string; realTitle: string; save: (name: string) => Promise<void>; report: (error: unknown) => void;
  children: (edit: () => void) => JSX.Element;
}) {
  const [editing, setEditing] = createSignal(false);
  let input: HTMLInputElement | undefined, frame = 0, finished = true;
  const edit = () => {
    finished = false; setEditing(true);
    frame = requestAnimationFrame(() => {input?.focus(); input?.select();});
  };
  function finish(save: boolean) {
    if (finished) return;
    finished = true;
    const name = input?.value.trim() || '';
    const parent = input?.parentElement;
    setEditing(false);
    if (save) void props.save(name).catch(props.report);
    // Blur should preserve the user's new focus target.
    if (!save) queueMicrotask(() => parent?.querySelector<HTMLButtonElement>('.tab-select, [role="tab"]')?.focus());
  }
  onCleanup(() => cancelAnimationFrame(frame));
  return <Show when={editing()} fallback={props.children(edit)}>
    <input ref={input} class="tab-name-input" aria-label="Tab name" maxLength={100} value={untrack(() => props.name)}
      placeholder={props.realTitle} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onDblClick={event => event.stopPropagation()} onBlur={() => finish(true)} onKeyDown={event => {
        event.stopPropagation();
        if (event.isComposing) return;
        if (event.key === 'Enter' || event.key === 'Escape') {event.preventDefault(); finish(event.key === 'Enter');}
      }}/>
  </Show>;
}
