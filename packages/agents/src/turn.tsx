import {AutoReview} from './auto-review';
import {For, Show, createEffect, createSignal, createMemo, untrack} from 'solid-js';
import {api} from './client';
import type {Turn, Work} from './types';
import {Markdown} from './markdown';
import {AgentResponse} from './response';
import {Chevron} from './chevron';
import {TurnAttachments} from './attachments';
import {ResponseImageContext, sessionImageLoader} from './response-image';
import {activitySummary, callLabel, callTargets, diffStat, stepTitle, thoughtBody, timeline, toolState, type Call, type Step} from './tool-activity';

function ErrorIcon() {
  return <svg class="error-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="6.3"/><path d="M8 4.7v3.8"/><circle cx="8" cy="11.1" r=".8" fill="currentColor" stroke="none"/></svg>;
}
function DiffStat(props: {added: number; removed: number}) {
  return <span class="diffstat" aria-label={`${props.added} lines added, ${props.removed} removed`}><span class="added">+{props.added}</span><span class="removed">−{props.removed}</span></span>;
}
const pastVerbs: Record<string, string> = {read: 'Read', search: 'Searched', list: 'Listed', edit: 'Edited', run: 'Ran', web: 'Searched the web', fetch: 'Read', agent: 'Agent', plan: 'Plan', image: 'Viewed'};
const activeVerbs: Record<string, string> = {read: 'Reading', search: 'Searching', list: 'Listing', edit: 'Editing', run: 'Running', web: 'Searching the web', fetch: 'Reading', agent: 'Agent', plan: 'Plan', image: 'Viewing'};
function ToolCall(props: {call: Call; sessionId: string; running: boolean}) {
  const item = () => props.call.item;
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
      const page = await api<{base64: string; next: number; size: number}>(`/sessions/${props.sessionId}/payload/${item().id}?offset=${reset ? 0 : offset()}`);
      if (generation !== current) return;
      const bytes = Uint8Array.from(atob(page.base64), c => c.charCodeAt(0));
      setOutput(value => value + decoder.decode(bytes, {stream: page.next < page.size})); setOffset(page.next); setSize(page.size);
    } catch (error) {setError(String(error));} finally {if (generation === current) setBusy(false);}
  }
  createEffect(() => {
    if (open() && item().payload && loaded !== item().payload) {loaded = item().payload; void load(true);}
  });
  const state = () => toolState(item().status, props.running);
  const targets = () => callTargets(props.call);
  const verb = () => targets().length ? (state() === 'active' ? activeVerbs : pastVerbs)[props.call.details[0]?.verb || 'run'] : '';
  const stat = () => diffStat([props.call]);
  return <div class="tool-call">
    <button type="button" class="tool-heading" title={props.call.label} aria-expanded={open()} onClick={() => setOpen(!open())}
      aria-label={`${callLabel(props.call, props.running)}${targets().length ? ': ' + targets().join(', ') : ''}; ${state() === 'active' ? 'in progress' : state()}`}>
      <span class="tool-line"><Show when={verb()} fallback={<span class="tool-verb activity-text" classList={{'is-active': state() === 'active'}}>{callLabel(props.call, props.running)}</span>}>
        <span class="tool-verb">{verb()}</span><span class="tool-target activity-text" classList={{'is-active': state() === 'active'}}>{targets().join(', ')}</span>
      </Show></span>
      <Show when={['failed', 'stopped', 'unknown'].includes(state())} fallback={<Show when={stat()}>{value => <DiffStat {...value()}/>}</Show>}><ToolStatus state={state()} status={item().status}/></Show>
    </button>
    <Show when={open()}><div class="tool-output"><div class="tool-name">{props.call.label}</div><pre>{output()}</pre><Show when={busy()}>Loading output…</Show><Show when={error()}><p role="alert">{error()}</p><button type="button" onClick={() => load(true)}>Retry</button></Show><Show when={offset() < size()}><button type="button" disabled={busy()} onClick={() => load()}>Load more output</button></Show></div></Show>
  </div>;
}
function ToolStatus(props: {state: string; status?: string}) {
  return <small class="tool-status" classList={{'is-failed': props.state === 'failed', 'is-stopped': props.state === 'stopped'}}>{props.state === 'failed' ? 'Failed' : props.state === 'stopped' ? 'Stopped' : props.status || 'Unknown status'}</small>;
}
// One step: a thought and the calls it led to. Steps start collapsed, live or
// not; the live step's heading shimmers and updates in place.
function StepView(props: {step: Step; sessionId: string; running: boolean; live: boolean}) {
  const [open, setOpen] = createSignal(false);
  const title = () => stepTitle(props.step);
  const summary = () => props.step.calls.length ? activitySummary(props.step.calls, props.running) : '';
  const states = () => props.step.calls.map(call => toolState(call.item.status, props.running));
  const failed = () => states().filter(state => state === 'failed').length;
  const stopped = () => !failed() && states().some(state => state === 'stopped');
  const active = () => props.live && (states().includes('active') || !props.step.calls.length || props.step.thoughts.some(thought => thought.status === 'running'));
  const chips = () => [...new Set(props.step.calls.flatMap(callTargets))];
  const stat = () => diffStat(props.step.calls);
  return <div class="step" classList={{'is-open': open()}}>
    <button type="button" class="step-heading" aria-expanded={open()} onClick={() => setOpen(!open())}
      aria-label={[title(), summary(), props.step.calls.length && `${props.step.calls.length} tool ${props.step.calls.length === 1 ? 'call' : 'calls'}`, active() && 'in progress', failed() && `${failed()} failed`, stopped() && 'stopped'].filter(Boolean).join('; ')}>
      <Chevron/>
      <span class="step-line">
        <Show when={title()} fallback={<span class="step-summary activity-text" classList={{'is-active': active()}}>{summary()}</span>}>
          <span class="step-title activity-text" classList={{'is-active': active()}}>{title()}</span>
          <Show when={summary()}><span class="step-summary">{summary()}</span></Show>
        </Show>
        <Show when={chips().length}><span class="step-targets" aria-hidden="true"><For each={chips().slice(0, 3)}>{chip => <span class="chip">{chip}</span>}</For><Show when={chips().length > 3}><span class="chip more">+{chips().length - 3}</span></Show></span></Show>
      </span>
      <Show when={stat()}>{value => <DiffStat {...value()}/>}</Show>
      <Show when={failed()}><span class="step-issue is-failed" title={`${failed()} failed`}><ErrorIcon/></span></Show>
      <Show when={stopped()}><small class="step-issue is-stopped">Stopped</small></Show>
    </button>
    <Show when={open()}><div class="step-body"><For each={props.step.parts.map(part => part.id)}>{id => {
      const part = () => props.step.parts.find(item => item.id === id)!;
      return <Show when={part().kind === 'tool'} fallback={<Show when={thoughtBody(part().text)}><div class="step-thought"><Markdown text={thoughtBody(part().text)}/></div></Show>}>
        <ToolCall call={props.step.calls.find(call => call.item.id === id)!} sessionId={props.sessionId} running={props.running}/>
      </Show>;
    }}</For></div></Show>
  </div>;
}
export function TurnView(props: {turn: Turn; background?: boolean; sessionId: string; work: Work[]; load: () => Promise<void>; more: boolean; error: string}) {
  const [expanded, setExpanded] = createSignal(['running', 'cancelled'].includes(props.turn.status));
  const running = () => props.turn.status === 'running';
  const streamingAnswer = () => !props.turn.final ? [...props.work].reverse().find(item => item.kind === 'answer')?.text || '' : '';
  const waiting = () => props.work.some(item => item.kind === 'approval' && item.status === 'pending') && running();
  let previous = props.turn.status;
  createEffect(() => {
    const status = props.turn.status;
    if (status !== previous) {
      if (status !== 'cancelled') setExpanded(status === 'running');
      previous = status;
    }
  });
  createEffect(() => {if (expanded()) void untrack(() => props.load());});
  // The work folds away once the answer starts streaming; it can be reopened.
  // Answers are provisional until the turn ends: when a tool call follows,
  // the text becomes commentary again and the work reopens.
  let answered = false;
  createEffect(() => {
    const answering = !!streamingAnswer();
    if (answering && !answered) {answered = true; setExpanded(false);}
    else if (!answering && answered && untrack(running)) {answered = false; setExpanded(true);}
  });
  const entries = createMemo(() => timeline(props.work.filter(item => item.itemId !== props.turn.finalItemId && item.kind !== 'answer' && item.kind !== 'approval')));
  const seconds = () => Math.max(1, Math.round(((props.turn.endedAt || Date.now()) - props.turn.startedAt) / 1000));
  const images = {sessionId: props.sessionId, load: sessionImageLoader(props.sessionId)};
  return <ResponseImageContext.Provider value={images}><article class="turn" data-turn-id={props.turn.id}>
    <Show when={props.turn.attachments?.length}><TurnAttachments sessionId={props.sessionId} files={props.turn.attachments!}/></Show>
    <Show when={props.turn.prompt}><div class="user-message">{props.turn.prompt}</div></Show>
    <button type="button" class="work-heading" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
      <Chevron/><span class="activity-text" classList={{'is-active': running() && !waiting()}}>{running() ? (waiting() ? 'Waiting for your decision' : props.background ? 'Background work running' : 'Working') : `Worked for ${seconds()}s`}</span>
      <Show when={props.turn.toolCount}><small class="work-meta">{props.turn.toolCount} {props.turn.toolCount === 1 ? 'tool' : 'tools'}</small></Show>
    </button>
    <Show when={expanded()}><div class="work-timeline">
      <For each={entries().map(entry => entry.id)}>{id => {
        const index = () => entries().findIndex(entry => entry.id === id);
        const entry = () => entries()[index()];
        return <Show when={entry()}>{current => {
          const value = current();
          return value.type === 'step'
            ? <StepView step={entries()[index()] as Step} sessionId={props.sessionId} running={running()} live={running() && index() === entries().length - 1}/>
            : <Show when={value.item.kind === 'auto-review'} fallback={<div class="agent-commentary"><Markdown text={value.item.text}/></div>}><AutoReview item={value.item} sessionId={props.sessionId}/></Show>;
        }}</Show>;
      }}</For>
      <Show when={!props.work.length && !props.error && !running()}><p class="muted work-empty">No additional work recorded.</p></Show>
      <Show when={props.error}><p role="alert">{props.error}</p><button type="button" onClick={props.load}>Retry loading work</button></Show>
      <Show when={props.more}><button type="button" class="subtle" onClick={props.load}>Load more work</button></Show>
    </div></Show>
    <Show when={streamingAnswer()}><div class="streaming-response"><Markdown text={streamingAnswer()}/></div></Show>
    <Show when={props.turn.final}><div class="final-response"><AgentResponse text={props.turn.final}/></div></Show>
    <Show when={props.turn.status === 'cancelled'}><p class="turn-interrupted" role="status">You interrupted the agent</p></Show>
    <Show when={props.turn.error && props.turn.status !== 'cancelled'}><p class="turn-error" role="status">{props.turn.status}: {props.turn.error}</p></Show>
  </article></ResponseImageContext.Provider>;
}
