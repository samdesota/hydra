import {For, Show, createSignal, onMount} from 'solid-js';
import {api} from './client';
import type {Work} from './types';
export type ApprovalRequest = {answers?: Record<string, string>; title: string; details: string; preview?: string;
  cardEdit?: {id: string; content: string};
  display?: {title: string; subtitle?: string; label?: string; before?: string; after?: string; approveLabel?: string};
  bulk?: {approve: Record<string, string>; deny: Record<string, string>};
  questions: {id: string; question: string; options: {label: string; description: string}[]}[]};
export async function loadApproval<T = ApprovalRequest>(sessionId: string, itemId: string): Promise<T> {
  let offset = 0, text = ''; const decoder = new TextDecoder();
  while (true) {
    const page = await api<{base64: string; next: number; size: number}>(`/sessions/${sessionId}/payload/${itemId}?offset=${offset}`);
    text += decoder.decode(Uint8Array.from(atob(page.base64), c => c.charCodeAt(0)), {stream: page.next < page.size});
    if (page.next >= page.size) return JSON.parse(text); offset = page.next;
  }
}
export function Approval(props: {item: Work; sessionId: string; active: boolean; stop?: () => void}) {
  const [request, setRequest] = createSignal<ApprovalRequest>(), [error, setError] = createSignal('');
  const [answers, setAnswers] = createSignal<Record<string, string>>({}), [busy, setBusy] = createSignal(false);
  const [answered, setAnswered] = createSignal(false);
  const pending = () => props.active && props.item.status === 'pending' && !answered();
  async function load() {
    setError('');
    try {
      const parsed = await loadApproval(props.sessionId, props.item.id); setRequest(parsed); setAnswers(parsed.answers || {});
    } catch (error) {setError(String(error));}
  }
  async function submit(event: Event) {
    event.preventDefault(); if (busy() || !pending()) return;
    setBusy(true); setError('');
    try {await api(`/sessions/${props.sessionId}/approvals/${props.item.id}`, {answers: answers()}); setAnswered(true);}
    catch (error) {setError(String(error));} finally {setBusy(false);}
  }
  onMount(load);
  return <section class="approval-request" aria-label="Agent approval">
    <strong>{pending() ? 'Waiting for your decision' : `Request ${answered() ? 'answered' : props.item.status}`}</strong>
    <Show when={request()} fallback={<button onClick={load}>Load request</button>}>{value => <>
      <form onSubmit={submit}><For each={value().questions}>{question => <fieldset disabled={!pending() || busy()}>
        <legend>{question.question}</legend><For each={question.options}>{option => <label>
          <input type="radio" name={`${props.item.id}-${question.id}`} value={option.label} checked={answers()[question.id] === option.label}
            onChange={() => setAnswers(previous => ({...previous, [question.id]: option.label}))}/>
          <span><b>{option.label}</b><small>{option.description}</small></span>
        </label>}</For></fieldset>}</For>
        <Show when={pending()}><div class="approval-form-actions"><Show when={props.stop}><button type="button" class="approval-stop" data-action="stop" onClick={props.stop}>Stop agent</button></Show><button class="primary" disabled={busy() || value().questions.some(q => !answers()[q.id])}>{busy() ? 'Sending…' : 'Submit decision'}</button></div></Show>
      </form><details><summary>Request details</summary><pre>{value().details}</pre></details>
    </>}</Show>
    <Show when={error()}><p role="alert" class="error">{error()}</p></Show>
  </section>;
}
