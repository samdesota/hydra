import {AutoReview} from './auto-review';
import {Approval} from './approval';
import {For, Show, createEffect, createSignal, createMemo, untrack} from 'solid-js';
import {api} from './client';
import type {Turn, Work} from './types';
import {Markdown} from './markdown';
import {AgentResponse} from './response';
import {activityLabel, groupLabel, timelineGroups, toolState} from './tool-activity';
function Tool(props: {item: Work; sessionId: string; running: boolean}) {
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
  const state = () => toolState(props.item.status, props.running);
  return <div class="tool">
    <button class="tool-heading" title={props.item.text} aria-label={`${activityLabel(props.item.text, state() === 'active')}; ${props.item.text}; ${state() === 'active' ? 'in progress' : state()}`} aria-expanded={open()} onClick={() => setOpen(!open())}><span>{open() ? '⌄' : '›'}</span><span class="tool-label" classList={{'is-active': state() === 'active'}}>{activityLabel(props.item.text, state() === 'active')}</span><ToolStatus state={state()} status={props.item.status}/></button>
    <Show when={open()}><div class="tool-output"><div class="tool-name">{props.item.text}</div><pre>{output()}</pre><Show when={busy()}>Loading output…</Show><Show when={error()}><p role="alert">{error()}</p><button onClick={() => load(true)}>Retry</button></Show><Show when={offset() < size()}><button disabled={busy()} onClick={() => load()}>Load more output</button></Show></div></Show>
  </div>;
}
function ToolStatus(props: {state: string; status?: string}) {
  return <Show when={['failed', 'stopped', 'unknown'].includes(props.state)}><small class="tool-status" classList={{'is-failed': props.state === 'failed'}}>{props.state === 'failed' ? 'Failed' : props.state === 'stopped' ? 'Stopped' : props.status || 'Unknown status'}</small></Show>;
}
function ToolGroup(props: {items: Work[]; sessionId: string; running: boolean}) {
  const [open, setOpen] = createSignal(false);
  const active = () => props.items.some(item => toolState(item.status, props.running) === 'active');
  const issue = () => props.items.some(item => toolState(item.status, props.running) === 'failed') ? 'failed'
    : props.items.some(item => toolState(item.status, props.running) === 'stopped') ? 'stopped'
    : props.items.some(item => toolState(item.status, props.running) === 'unknown') ? 'unknown' : 'complete';
  return <div class="tool-group">
    <button class="tool-group-heading" aria-expanded={open()} aria-label={`${groupLabel(props.items, props.running)}; ${props.items.length} tool calls${active() ? '; in progress' : ''}${issue() !== 'complete' ? '; ' + issue() : ''}`} onClick={() => setOpen(!open())}>
      <span aria-hidden="true">{open() ? '⌄' : '›'}</span><span class="tool-label" classList={{'is-active': active()}}>{groupLabel(props.items, props.running)}</span><ToolStatus state={issue()}/>
    </button>
    <Show when={open()}><div class="tool-calls"><For each={props.items.map(item => item.id)}>{id => <Tool item={props.items.find(item => item.id === id)!} sessionId={props.sessionId} running={props.running}/>}</For></div></Show>
  </div>;
}
export function TurnView(props: {turn: Turn; sessionId: string; work: Work[]; load: () => Promise<void>; more: boolean; error: string}) {
  const [expanded, setExpanded] = createSignal(['running', 'cancelled'].includes(props.turn.status));
  const [historyOpen, setHistoryOpen] = createSignal(false);
  const decisions = () => props.work.filter(item => item.kind === 'approval' && (item.status !== 'pending' || props.turn.status !== 'running'));
  const waiting = () => props.work.some(item => item.kind === 'approval' && item.status === 'pending') && props.turn.status === 'running';
  let previous = props.turn.status;
  createEffect(() => {
    const status = props.turn.status;
    if (status !== previous) {
      if (status !== 'cancelled') setExpanded(status === 'running');
      previous = status;
    }
  });
  createEffect(() => {if (expanded()) void untrack(() => props.load());});
  const groups = createMemo(() => timelineGroups(props.work.filter(item => item.itemId !== props.turn.finalItemId && item.kind !== 'answer')));
  const streamingAnswer = () => !props.turn.final ? [...props.work].reverse().find(item => item.kind === 'answer')?.text || '' : '';
  const latestSummary = () => [...props.work].reverse().find(item => item.kind === 'thinking' && item.text.trim())?.text || '';
  const seconds = () => Math.max(1, Math.round(((props.turn.endedAt || Date.now()) - props.turn.startedAt) / 1000));
  return <article class="turn" data-turn-id={props.turn.id}>
    <div class="user-message">{props.turn.prompt}</div>
    <button class="work-heading" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
      <span classList={{pulse: props.turn.status === 'running' && !waiting()}}>{props.turn.status === 'running' ? (waiting() ? 'Waiting for your decision' : 'Working') : `Worked for ${seconds()}s`}</span>
      <span>{expanded() ? '⌄' : '›'}</span><Show when={props.turn.toolCount}><small>{props.turn.toolCount} {props.turn.toolCount === 1 ? 'tool' : 'tools'}</small></Show>
    </button>
    <Show when={expanded()}><div class="work-timeline">
      <For each={groups().map(group => group.id)}>{id => {
        const items = () => groups().find(group => group.id === id)!.items;
        const item = () => items()[0];
        return <Show when={item().kind !== 'approval' && item().kind !== 'thinking'}><Show when={item().kind === 'auto-review'} fallback={<Show when={item().kind === 'tool'} fallback={<div class="agent-commentary"><Markdown text={item().text}/></div>}>
          <ToolGroup items={items()} sessionId={props.sessionId} running={props.turn.status === 'running'}/>
        </Show>}><AutoReview item={item()} sessionId={props.sessionId}/></Show></Show>;
      }}</For>
      <Show when={decisions().length}><details class="approval-history" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
        <summary>Past decisions ({decisions().length})</summary><Show when={historyOpen()}><For each={decisions()}>{item => <Approval item={item} sessionId={props.sessionId} active={false}/>}</For></Show>
      </details></Show>
      <Show when={!props.work.length && !props.error}><p class="muted">{props.turn.status === 'running' ? 'Waiting for the agent…' : 'No additional work recorded.'}</p></Show>
      <Show when={props.error}><p role="alert">{props.error}</p><button onClick={props.load}>Retry loading work</button></Show>
      <Show when={props.more}><button class="subtle" onClick={props.load}>Load more work</button></Show>
      <Show when={['running', 'cancelled'].includes(props.turn.status) && latestSummary()}><div class="work-summary" role="status"><div class="tool-label" classList={{'is-active': props.turn.status === 'running'}}><Markdown text={latestSummary()}/></div></div></Show>
    </div></Show>
    <Show when={streamingAnswer()}><div class="streaming-response"><Markdown text={streamingAnswer()}/></div></Show>
    <Show when={props.turn.final}><div class="final-response"><AgentResponse text={props.turn.final}/></div></Show>
    <Show when={props.turn.status === 'cancelled'}><p class="turn-interrupted" role="status">You interrupted the agent</p></Show>
    <Show when={props.turn.error && props.turn.status !== 'cancelled'}><p class="turn-error" role="status">{props.turn.status}: {props.turn.error}</p></Show>
  </article>;
}
