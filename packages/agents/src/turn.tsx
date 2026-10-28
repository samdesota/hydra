import {ApprovalGroup} from './approval-group';
import {Approval} from './approval';
import {For, Show, createEffect, createSignal, untrack} from 'solid-js';
import {api} from './client';
import type {Turn, Work} from './types';
import {Markdown} from './markdown';
import {AgentResponse} from './response';
function Tool(props: {item: Work; sessionId: string}) {
  const [open, setOpen] = createSignal(false), [output, setOutput] = createSignal('');
  const [offset, setOffset] = createSignal(0), [size, setSize] = createSignal(0);
  const [busy, setBusy] = createSignal(false), [error, setError] = createSignal('');
  let loaded = '', decoder = new TextDecoder(), generation = 0;
  async function load(reset = false) {
    if (busy() && !reset) return;
    const current = ++generation;
    if (reset) {setOffset(0); setOutput(''); decoder = new TextDecoder();}
    setBusy(true); setError('');
    try {
      const page = await api<{base64: string; next: number; size: number}>(`/sessions/${props.sessionId}/payload/${props.item.id}?offset=${reset ? 0 : offset()}`);
      if (generation !== current) return;
      const bytes = Uint8Array.from(atob(page.base64), c => c.charCodeAt(0));
      setOutput(value => value + decoder.decode(bytes, {stream: page.next < page.size})); setOffset(page.next); setSize(page.size);
    } catch (error) {setError(String(error));} finally {if (generation === current) setBusy(false);}
  }
  createEffect(() => {
    if (open() && props.item.payload && loaded !== props.item.payload) {loaded = props.item.payload; void load(true);}
  });
  return <div class="tool">
    <button class="tool-heading" aria-expanded={open()} onClick={() => setOpen(!open())}><span>{open() ? '⌄' : '›'}</span><span class="tool-icon">⌘</span><span>{props.item.text}</span><small>{props.item.status}</small></button>
    <Show when={open()}><div class="tool-output"><pre>{output()}</pre><Show when={busy()}>Loading output…</Show><Show when={error()}><p role="alert">{error()}</p><button onClick={() => load(true)}>Retry</button></Show><Show when={offset() < size()}><button disabled={busy()} onClick={() => load()}>Load more output</button></Show></div></Show>
  </div>;
}
export function TurnView(props: {turn: Turn; sessionId: string; work: Work[]; load: () => Promise<void>; more: boolean; error: string}) {
  const [expanded, setExpanded] = createSignal(props.turn.status === 'running');
  const [historyOpen, setHistoryOpen] = createSignal(false);
  const decisions = () => props.work.filter(item => item.kind === 'approval' && (item.status !== 'pending' || props.turn.status !== 'running'));
  const waiting = () => props.work.some(item => item.kind === 'approval' && item.status === 'pending') && props.turn.status === 'running';
  let previous = props.turn.status;
  createEffect(() => {
    const status = props.turn.status;
    if (status !== previous) {setExpanded(status === 'running'); previous = status;}
  });
  createEffect(() => {if (expanded()) void untrack(() => props.load());});
  const seconds = () => Math.max(1, Math.round(((props.turn.endedAt || Date.now()) - props.turn.startedAt) / 1000));
  return <article class="turn" data-turn-id={props.turn.id}>
    <div class="user-message">{props.turn.prompt}</div>
    <button class="work-heading" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
      <span classList={{pulse: props.turn.status === 'running' && !waiting()}}>{props.turn.status === 'running' ? (waiting() ? 'Waiting for your decision' : 'Working') : `Worked for ${seconds()}s`}</span>
      <span>{expanded() ? '⌄' : '›'}</span><Show when={props.turn.toolCount}><small>{props.turn.toolCount} {props.turn.toolCount === 1 ? 'tool' : 'tools'}</small></Show>
    </button>
    <ApprovalGroup sessionId={props.sessionId} items={props.work.filter(item => item.kind === 'approval' && item.status === 'pending' && props.turn.status === 'running')}/>
    <Show when={expanded()}><div class="work-timeline">
      <For each={props.work.filter(item => item.itemId !== props.turn.finalItemId && item.kind !== 'approval')}>{item =>
        <Show when={item.kind === 'tool'} fallback={<div classList={{thinking: item.kind === 'thinking'}}><Show when={item.kind === 'thinking'}><small>Thinking</small></Show><Show when={item.kind === 'commentary'} fallback={<Markdown text={item.text}/>}><AgentResponse text={item.text}/></Show></div>}>
          <Tool item={item} sessionId={props.sessionId}/>
        </Show>
      }</For>
      <Show when={decisions().length}><details class="approval-history" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
        <summary>Past decisions ({decisions().length})</summary><Show when={historyOpen()}><For each={decisions()}>{item => <Approval item={item} sessionId={props.sessionId} active={false}/>}</For></Show>
      </details></Show>
      <Show when={!props.work.length && !props.error}><p class="muted">{props.turn.status === 'running' ? 'Waiting for the agent…' : 'No additional work recorded.'}</p></Show>
      <Show when={props.error}><p role="alert">{props.error}</p><button onClick={props.load}>Retry loading work</button></Show>
      <Show when={props.more}><button class="subtle" onClick={props.load}>Load more work</button></Show>
    </div></Show>
    <Show when={props.turn.final}><div class="final-response"><AgentResponse text={props.turn.final}/></div></Show>
    <Show when={props.turn.error}><p class="turn-error" role="status">{props.turn.status}: {props.turn.error}</p></Show>
  </article>;
}
