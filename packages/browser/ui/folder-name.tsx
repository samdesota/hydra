import {Show, createEffect, onCleanup, untrack} from 'solid-js';
import type {Folder} from './folder-model';

export function FolderName(props: {folder: Folder; editing: boolean;
  setCollapsed: (collapsed: number) => Promise<void>; edit: () => void; finish: () => void; save: (name: string) => Promise<void>; report: (error: unknown) => void}) {
  let collapsedBeforeClick = props.folder.collapsed;
  let lastClickAt = -Infinity;
  let input: HTMLInputElement | undefined;
  let button: HTMLButtonElement | undefined;
  let finished = false, focusFrame = 0;
  function finish(save: boolean) {
    if (finished) return;
    finished = true;
    const name = input?.value.trim();
    props.finish();
    queueMicrotask(() => button?.focus({preventScroll: true}));
    if (save && name && name !== props.folder.name) void props.save(name).catch(props.report);
  }
  createEffect(() => {
    cancelAnimationFrame(focusFrame);
    if (props.editing) {finished = false; focusFrame = requestAnimationFrame(() => {input?.focus(); input?.select();});}
  });
  onCleanup(() => cancelAnimationFrame(focusFrame));
  return <Show when={props.editing} fallback={<button ref={button} type="button" class="folder-name"
    title={props.folder.name} aria-expanded={!props.folder.collapsed}
    onClick={event => {
      const now = performance.now();
      if (event.detail > 1 && now - lastClickAt <= 250) {
        lastClickAt = -Infinity;
        // Restore the expansion state changed by the first click.
        void props.setCollapsed(collapsedBeforeClick).catch(props.report);
        props.edit();
        return;
      }
      lastClickAt = event.detail ? now : -Infinity;
      collapsedBeforeClick = props.folder.collapsed;
      void props.setCollapsed(collapsedBeforeClick ? 0 : 1).catch(props.report);
    }}
    onDblClick={event => event.preventDefault()}
    onKeyDown={event => {if (event.key === 'F2') {event.preventDefault(); props.edit();}}}>
    {props.folder.name}</button>}>
    <input ref={input} class="folder-name-input" aria-label="Folder name" maxLength={100} value={untrack(() => props.folder.name)}
      onPointerDown={event => event.stopPropagation()} onBlur={() => finish(true)}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Enter' || event.key === 'Escape') {event.preventDefault(); finish(event.key === 'Enter');}
      }}/>
  </Show>;
}
