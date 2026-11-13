import {Show, createEffect, createSignal} from 'solid-js';
import {loadApproval} from './approval';
import {Chevron} from './chevron';
import type {Work} from './types';
type ReviewPayload = {action: Record<string, unknown>; review: {rationale?: string; riskLevel?: string; userAuthorization?: string}};
export function AutoReview(props: {item: Work; sessionId: string}) {
  const [open, setOpen] = createSignal(false), [value, setValue] = createSignal<ReviewPayload>();
  const [error, setError] = createSignal('');
  let generation = 0;
  async function load() {
    const current = ++generation;
    setError(''); setValue(undefined);
    try {const result = await loadApproval<ReviewPayload>(props.sessionId, props.item.id); if (current === generation) setValue(result);}
    catch (error) {if (current === generation) setError(String(error));}
  }
  createEffect(() => {if (open() && props.item.payload) void load();});
  return <section class="automatic-review" aria-label="Automatic approval review" data-review-status={props.item.status}>
    <button type="button" class="tool-heading" aria-expanded={open()} onClick={() => setOpen(!open())}>
      <Chevron/><span class="tool-label activity-text" classList={{'is-active': props.item.status === 'inProgress'}}>{props.item.text}</span>
    </button>
    <Show when={open()}><div class="tool-output">
      <Show when={value()}>{data => <>
        <Show when={data().review.rationale}><p>{data().review.rationale}</p></Show>
        <p class="muted">{[data().review.riskLevel && `Risk: ${data().review.riskLevel}`, data().review.userAuthorization && `User authorization: ${data().review.userAuthorization}`].filter(Boolean).join(' · ')}</p>
        <pre>{JSON.stringify(data().action, null, 2)}</pre>
      </>}</Show>
      <Show when={error()}><p role="alert">{error()}</p><button onClick={load}>Retry</button></Show>
      <Show when={!value() && !error()}><p>Loading review…</p></Show>
    </div></Show>
  </section>;
}
