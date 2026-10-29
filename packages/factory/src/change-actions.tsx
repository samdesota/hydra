import {createEffect, createSignal, onCleanup, For, Show} from 'solid-js';
import {createStore, reconcile} from 'solid-js/store';
import type {Connection} from './client';
import {sessionAction} from './terminal';
import './change-actions.css';
type Action = {id: string; label: string; command: string[]; state: string; output: string; exitCode: number | null};
const status = (action: Action) => action.state === 'running' ? 'Running' : action.state === 'idle' ? 'Ready' : action.exitCode === 0 ? 'Finished' : action.exitCode !== null ? `Exited ${action.exitCode}` : action.state;
export function ChangeActions(props: {connection: Connection; runId: string}) {
  const [state, setState] = createStore<{actions: Action[]}>({actions: []});
  const actions = () => state.actions;
  const setActions = (value: Action[] | ((rows: Action[]) => Action[])) => setState('actions', reconcile(typeof value === 'function' ? value(state.actions) : value, {key: 'id'}));
  const [error, setError] = createSignal(''), [loadError, setLoadError] = createSignal(''), [busy, setBusy] = createSignal('');
  let menu!: HTMLDetailsElement, root!: HTMLDivElement;
  createEffect(() => {
    const id = props.runId; let alive = true, loading = false;
    setActions([]); setError(''); setLoadError(''); setBusy('');
    if (menu) menu.open = false;
    const poll = async () => {
      if (loading) return; loading = true;
      try {
        const response = await fetch(`/api/changes/${id}/actions`, {headers: {'x-factory-token': props.connection.token}});
        const value = await response.json(); if (!response.ok) throw new Error(value.error);
        if (alive) {setActions(value); setLoadError('');}
      } catch (e) {if (alive) setLoadError((e as Error).message);} finally {loading = false;}
    };
    void poll(); const timer = setInterval(() => void poll(), 1500);
    const outside = (event: PointerEvent) => {if (!root.contains(event.target as Node) && menu) menu.open = false;};
    document.addEventListener('pointerdown', outside);
    onCleanup(() => {alive = false; clearInterval(timer); document.removeEventListener('pointerdown', outside);});
  });
  async function execute(action: Action, operation: 'start' | 'stop') {
    const id = props.runId; setBusy(action.id); setError('');
    try {
      const result = await sessionAction(props.connection, `/api/changes/${id}/actions/${action.id}/${operation}`, {});
      if (props.runId === id && operation === 'start') setActions(rows => rows.map(row => row.id === action.id ? {...row, ...result} : row));
    } catch (e) {if (props.runId === id) setError((e as Error).message);} finally {if (props.runId === id) setBusy('');}
  }
  return <div class="change-actions" ref={root} onKeyDown={event => {
    if (event.key === 'Escape' && menu?.open) {menu.open = false; menu.querySelector('summary')?.focus(); event.stopPropagation();}
  }}>
    <Show when={actions()[0]}>{action => <button class="action-default" type="button" disabled={!!busy()} title="First action in factory.json · runs in this task’s worktree" onClick={() => execute(action(), action().state === 'running' ? 'stop' : 'start')}>
      <span aria-hidden="true" classList={{'review-spinner': action().state === 'running'}}>{action().state === 'running' ? '' : '▷'}</span>
      {busy() === action().id ? 'Working…' : action().state === 'running' ? `Stop ${action().label}` : action().label}
    </button>}</Show>
    <Show when={actions().length || error() || loadError()}>
      <details class="action-dropdown" ref={menu}>
        <summary aria-label="Repository actions and output" title="More actions and output">⌄</summary>
        <div class="action-popover">
          <header><strong>Repository actions</strong><span>Runs in this task’s worktree</span></header>
          <For each={actions()}>{action => <div class="action-item">
            <div class="action-item-row"><div><strong>{action.label}</strong><span classList={{'action-state': true, failed: action.exitCode !== null && action.exitCode !== 0}}>{status(action)}</span></div><button class="button" type="button" disabled={!!busy()} onClick={() => execute(action, action.state === 'running' ? 'stop' : 'start')}>{busy() === action.id ? 'Working…' : action.state === 'running' ? 'Stop' : 'Run'}</button></div>
            <details class="action-output"><summary>Command & output</summary><code>{action.command.join(' ')}</code><pre aria-label={`${action.label} output`}>{action.output || 'No output yet.'}</pre></details>
          </div>}</For>
        </div>
      </details>
    </Show>
    <Show when={error() || loadError()}><p class="action-error" role="alert">{error() || loadError()}</p></Show>
  </div>;
}
