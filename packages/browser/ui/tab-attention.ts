import {createEffect, createSignal, untrack} from 'solid-js';
import {hasUnreadTurn, updateReadTurns, type ReadTurns} from './tab-attention-state';
import type {SavedTab} from './model';

const key = 'hydra.tab-read-turns';
function load(): ReadTurns {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const valid = Object.values(value).every(row => row && typeof row === 'object' && !Array.isArray(row) &&
      Object.values(row).every(number => Number.isSafeInteger(number) && Number(number) >= 0));
    return valid ? value : {};
  } catch {return {};}
}

export function createTabAttention(props: {tabs: () => SavedTab[]; selected: () => string; sessions: (tab: SavedTab) => string[];
  completed: () => Record<string, number>; ready: () => boolean}) {
  const [read, setRead] = createSignal<ReadTurns>(load());
  const tabs = () => props.tabs().map(tab => ({id: tab.id, sessions: props.sessions(tab)}));
  createEffect(() => {
    if (!props.ready()) return;
    const current = tabs();
    if (!current.length) return; // Wait for the initial tab query before pruning saved state.
    const next = updateReadTurns(untrack(read), current, props.completed(), props.selected());
    if (JSON.stringify(next) === JSON.stringify(untrack(read))) return;
    setRead(next);
    try {localStorage.setItem(key, JSON.stringify(next));} catch {}
  });
  return (id: string) => {
    if (id === props.selected()) return false;
    const tab = tabs().find(tab => tab.id === id);
    return !!tab && hasUnreadTurn(read(), tab, props.completed());
  };
}
