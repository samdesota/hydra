import {createEffect, createSignal, onCleanup, For, Show} from 'solid-js';
import {createStore, reconcile} from 'solid-js/store';
import type {Connection} from './client';
import {sessionAction} from './terminal';
type Action = {id: string; label: string; command: string[]; state: string; output: string; exitCode: number | null};
export function ChangeActions(props: {connection: Connection; runId: string}) {
  const [state, setState] = createStore<{actions: Action[]}>({actions: []});
  const actions = () => state.actions;
  const setActions = (value: Action[] | ((rows: Action[]) => Action[])) => setState('actions', reconcile(typeof value === 'function' ? value(state.actions) : value, {key: 'id'}));
  const [error, setError] = createSignal(''), [busy, setBusy] = createSignal('');
  createEffect(() => {
    const id = props.runId; let alive = true, loading = false;
    setActions([]); setError('');
    const poll = async () => {
      if (loading) return; loading = true;
      try {
        const response = await fetch(`/api/changes/${id}/actions`, {headers: {'x-factory-token': props.connection.token}});
        const value = await response.json(); if (!response.ok) throw new Error(value.error);
        if (alive) {setActions(value); setError('');}
      } catch (e) {if (alive) setError((e as Error).message);} finally {loading = false;}
    };
    void poll(); const timer = setInterval(() => void poll(), 1500);
    onCleanup(() => {alive = false; clearInterval(timer);});
  });
  async function execute(action: Action, operation: 'start' | 'stop') {
    const id = props.runId; setBusy(action.id); setError('');
    try {
      const result = await sessionAction(props.connection, `/api/changes/${id}/actions/${action.id}/${operation}`, {});
      if (props.runId === id && operation === 'start') setActions(rows => rows.map(row => row.id === action.id ? {...row, ...result} : row));
    } catch (e) {if (props.runId === id) setError((e as Error).message);} finally {setBusy('');}
  }
  return <div class="change-actions">
    <Show when={error()}><p role="alert">{error()}</p></Show>
    <For each={actions()}>{action => <details class="recorded-check">
      <summary>{action.label} · {action.state}{action.exitCode !== null ? ` (${action.exitCode})` : ''}</summary>
      <p class="muted">Runs in this task’s worktree.</p><code>{action.command.join(' ')}</code>
      <p><button class="button" type="button" disabled={!!busy()} onClick={() => execute(action, action.state === 'running' ? 'stop' : 'start')}>{action.state === 'running' ? 'Stop' : 'Run'} {action.label}</button></p>
      <pre aria-label={`${action.label} output`}>{action.output || 'No output yet.'}</pre>
    </details>}</For>
  </div>;
}
