import {For, Show, createSignal, onCleanup, onMount} from 'solid-js';
import type {SpellingCheck, SpellingSelection} from './spelling-target';

// Menu section reusable by rich-text editors, input adapters and other menus.
export function SpellingMenu(props: {selection: SpellingSelection; check: SpellingCheck; close?(): void; labelClass?: string}) {
  const [suggestion, setSuggestion] = createSignal<string[]>();
  const [error, setError] = createSignal('');
  onMount(() => {
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    void props.check(props.selection.word, props.selection.context, abort.signal)
      .then(value => {if (!abort.signal.aborted) setSuggestion(value);})
      .catch(cause => {if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Spelling unavailable.');});
  });
  return <Show when={error() || suggestion() === undefined || suggestion()?.length}>
    <div role="group" aria-label="Spelling suggestions">
      <div class={props.labelClass}>Spelling suggestions</div>
      <Show when={error()} fallback={<Show when={suggestion() !== undefined} fallback={<div class={props.labelClass} role="status">Checking spelling…</div>}>
        <For each={suggestion()}>{value => <button type="button" role="menuitem" onClick={() => {props.selection.replace(value); props.close?.();}}>{value}</button>}</For>
      </Show>}><div class={props.labelClass} role="status">{error()}</div></Show>
    </div><hr/>
  </Show>;
}
