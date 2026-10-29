import {For, Show, createEffect, createSignal} from 'solid-js';
import {createStore} from 'solid-js/store';
import {Approval, loadApproval, type ApprovalRequest} from './approval';
import {api} from './client';
import type {Work} from './types';

export function ApprovalGroup(props: {items: Work[]; sessionId: string; stop: () => void}) {
  const [requests, setRequests] = createStore<Record<string, ApprovalRequest>>({});
  const [errors, setErrors] = createStore<Record<string, string>>({});
  const [selected, setSelected] = createSignal<Set<string>>(new Set<string>());
  const [answered, setAnswered] = createSignal<Set<string>>(new Set<string>());
  const [busy, setBusy] = createSignal(false), [result, setResult] = createSignal('');
  const [expanded, setExpanded] = createSignal(false), [customSelection, setCustomSelection] = createSignal(false);
  const loading = new Set<string>();
  const pending = () => props.items.filter(item => !answered().has(item.id));
  const rows = () => pending().filter(item => requests[item.id]?.bulk);
  const checked = () => rows().filter(item => rows().length === 1 || !customSelection() || selected().has(item.id));
  const single = () => rows().length === 1;
  const first = () => requests[rows()[0]?.id];
  const ready = () => !pending().some(item => !requests[item.id]);
  const allCards = () => rows().every(item => requests[item.id].cardEdit);
  const label = (request: ApprovalRequest) => request.display?.label || request.questions[0]?.question || request.title;
  async function load(item: Work) {
    if (loading.has(item.id)) return;
    loading.add(item.id); setErrors(item.id, '');
    try {setRequests(item.id, await loadApproval(props.sessionId, item.id));}
    catch (error) {setErrors(item.id, String(error));} finally {loading.delete(item.id);}
  }
  createEffect(() => {for (const item of props.items) if (!requests[item.id] && !errors[item.id]) void load(item);});
  function review() {
    if (!expanded()) {setSelected(new Set(checked().map(item => item.id))); setCustomSelection(true);}
    setExpanded(value => !value);
  }
  function toggle(id: string) {setCustomSelection(true); setSelected(previous => {const next = new Set(previous); next.has(id) ? next.delete(id) : next.add(id); return next;});}
  async function decide(action: 'approve' | 'deny') {
    if (busy() || !ready()) return;
    // Snapshot the exact set at click time, never approve later arrivals.
    const batch = checked().map(item => ({id: item.id, answers: requests[item.id].bulk![action]}));
    if (!batch.length) return;
    setBusy(true); setResult(''); let succeeded = 0;
    for (const entry of batch) {
      try {
        await api(`/sessions/${props.sessionId}/approvals/${entry.id}`, {answers: entry.answers});
        setAnswered(previous => new Set([...previous, entry.id])); setErrors(entry.id, ''); succeeded++;
      } catch (error) {setErrors(entry.id, String(error));}
    }
    setResult(`${succeeded} ${succeeded === 1 ? 'request' : 'requests'} ${action === 'approve' ? 'approved' : 'declined'}${succeeded < batch.length ? ` · ${batch.length - succeeded} could not be submitted. Try again.` : ''}`);
    // Leave a subset and any later arrivals awaiting a fresh explicit click.
    setExpanded(false); setCustomSelection(false); setSelected(new Set<string>()); setBusy(false);
  }
  const approveLabel = () => single() ? first()?.display?.approveLabel || 'Approve'
    : checked().length === rows().length ? `Approve all ${rows().length}` : `Approve ${checked().length} selected`;
  return <>
    <Show when={rows().length}><section class="approval-group" aria-label="Pending approvals" aria-busy={busy()} data-request-count={rows().length}>
      <div class="approval-heading"><span class="approval-mark" aria-hidden="true">✧</span><div>
        <strong>{single() ? first()?.display?.title || first()?.questions[0]?.question : allCards() ? `Update ${rows().length} cards?` : `Approve ${rows().length} actions?`}</strong>
        <p>{single() ? first()?.display?.subtitle || 'Agent request' : allCards() ? 'Whiteboard · Card updates' : 'Review the actions before approving'}</p>
      </div></div>
      <Show when={single()}><div class="approval-change">
        <Show when={first()?.display?.before !== undefined}><span>Before</span><pre class="approval-before">{first()?.display?.before}</pre></Show>
        <Show when={first()?.display?.after !== undefined} fallback={<Show when={first()?.preview && first()?.preview !== '{}'}><span>Action</span><pre>{first()?.preview}</pre></Show>}><span>After</span><pre>{first()?.display?.after}</pre></Show>
      </div></Show>
      <Show when={expanded()}>
        <Show when={!single()} fallback={<div class="approval-raw"><pre>{first()?.details}</pre></div>}>
          <div class="approval-selection"><span>{checked().length} of {rows().length} selected</span><button disabled={busy()} data-action="toggle-all" onClick={() => {setCustomSelection(true); setSelected(checked().length === rows().length ? new Set<string>() : new Set(rows().map(item => item.id)));}}>{checked().length === rows().length ? 'Clear selection' : 'Select all'}</button></div>
          <div class="approval-list"><For each={rows()}>{item => <div class="approval-row" data-approval-id={item.id}>
            <label><input type="checkbox" aria-label={`Approve ${label(requests[item.id])}`} checked={checked().some(row => row.id === item.id)} disabled={busy()} onChange={() => toggle(item.id)}/><span>{label(requests[item.id])}</span></label>
            <details><summary>Details</summary><Show when={requests[item.id].display?.after}><p>After: {requests[item.id].display?.after}</p></Show><pre>{requests[item.id].details}</pre></details>
          </div>}</For></div>
        </Show>
      </Show>
      <For each={rows().filter(item => errors[item.id])}>{item => <p class="approval-row-error" role="alert">{rows().length > 1 ? `${label(requests[item.id])}: ` : ''}{errors[item.id]}</p>}</For>
      <div class="approval-actions"><button class="approval-review" data-action="review" aria-expanded={expanded()} disabled={busy()} onClick={review}><span aria-hidden="true">{expanded() ? '⌄' : '›'}</span> {single() ? 'Details' : expanded() ? 'Hide changes' : 'Review changes'}</button>
        <div><button type="button" class="approval-stop" data-action="stop" onClick={props.stop}>Stop agent</button><button class="approval-decline" data-action="decline" disabled={busy() || !ready() || !checked().length} onClick={() => decide('deny')}>{!single() && checked().length < rows().length ? 'Decline selected' : 'Decline'}</button>
          <button class="primary" data-action="approve" disabled={busy() || !ready() || !checked().length} onClick={() => decide('approve')}>{busy() ? 'Sending…' : approveLabel()}</button></div>
      </div>
    </section></Show>
    <For each={pending().filter(item => !requests[item.id])}>{item => <div class="approval-load" role="status">{errors[item.id] || 'Loading request…'} <button type="button" class="approval-stop" data-action="stop" onClick={props.stop}>Stop agent</button><Show when={errors[item.id]}><button onClick={() => load(item)}>Retry loading request</button></Show></div>}</For>
    <For each={pending().filter(item => requests[item.id] && !requests[item.id].bulk)}>{item => <Approval item={item} sessionId={props.sessionId} active={true} stop={props.stop}/>}</For>
    <Show when={result()}><p class="approval-batch-result" role="status">{result()}</p></Show>
  </>;
}
