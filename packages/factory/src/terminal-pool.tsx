import {createEffect, createMemo, createSignal, For, onCleanup, Show, untrack} from 'solid-js';
import type {Connection} from './client';
import type {ImplementationRun, Review, Session} from './model';
import {SessionTerminal} from './terminal';
import {ChangeActions} from './change-actions';
import {MergeChanges} from './merge-changes';

export type TerminalTarget = {id: string; host: HTMLElement; onImplement: () => Promise<void>};

// Owned by App, not the editor: moving the DOM preserves xterm, its scrollback,
// and its socket even when the task editor is replaced or closed.
export function TerminalPool(props: {connection: Connection; sessions?: Session[]; runs: ImplementationRun[]; reviews: Review[]; target?: TerminalTarget}) {
  const [opened, setOpened] = createSignal<string[]>([]);
  createEffect(() => {
    const sessions = props.sessions, id = props.target?.id;
    setOpened(previous => {
      const retained = sessions ? previous.filter(id => sessions.some(session => session.id === id)) : previous;
      return id && sessions?.some(session => session.id === id) && !retained.includes(id) ? [...retained, id] : retained;
    });
  });
  return <div hidden><For each={opened()}>{id => {
    // Query updates replace row objects; key the lifetime by ID, not row identity.
    const initial = untrack(() => props.sessions!.find(session => session.id === id)!);
    const session = createMemo(() => props.sessions?.find(session => session.id === id) || initial);
    const run = () => props.runs.filter(row => row.sessionId === id).at(-1);
    const review = () => props.reviews.find(row => row.id === run()?.id);
    const latest = () => run()?.id === props.runs.filter(row => row.taskId === session().taskId).at(-1)?.id;
    const active = createMemo(() => props.target?.id === id);
    let element!: HTMLDivElement, parking!: HTMLDivElement;
    createEffect(() => {
      const destination = active() ? props.target!.host : parking;
      if (element.parentElement !== destination) destination.append(element);
    });
    onCleanup(() => element.remove());
    return <div ref={parking}><div ref={element} class="cached-terminal" data-session-id={id}>
      <SessionTerminal connection={props.connection} session={session()} active={active()} run={run()}
        onImplement={async () => {if (active()) await props.target?.onImplement();}}
        actions={<Show when={run()}>{row => <>
          <Show when={latest()}><ChangeActions connection={props.connection} runId={row().id}/></Show>
          <Show when={review()} keyed>{value => <MergeChanges connection={props.connection} run={row()} review={value} latest={latest()}/>}</Show>
        </>}</Show>}/>
    </div></div>;
  }}</For></div>;
}
