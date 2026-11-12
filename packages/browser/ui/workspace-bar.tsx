import {For, Show, createEffect, createSignal, on} from 'solid-js';
import {Icon, IconButton} from './design-system';
import type {Workspace} from './model';
import type {SwipeState} from './workspace-swipe';

// Pill names are shortened in code, not with CSS text-overflow: an ellipsis would be
// redrawn at every width while the name animates open.
const NAME_MAX = 120;
let measure: CanvasRenderingContext2D | null = null;
function fitName(name: string, font: string) {
  measure ||= document.createElement('canvas').getContext('2d');
  if (!measure) return name;
  measure.font = font;
  if (measure.measureText(name).width <= NAME_MAX) return name;
  let low = 0, high = name.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure.measureText(name.slice(0, mid).trimEnd() + '…').width <= NAME_MAX) low = mid; else high = mid - 1;
  }
  return name.slice(0, low).trimEnd() + '…';
}

// Workspaces as pills along the bottom of the sidebar. The current workspace shows
// its name; the others show their emoji or initial. Pills accept item drops
// (`data-workspace-id`) and open edit/remove actions from the context menu.
export function WorkspaceBar(props: {
  workspaces: Workspace[]; currentId: string;
  /** While a swipe is in progress, pills open and close with its progress instead of CSS transitions. */
  swipe?: SwipeState;
  select: (id: string) => void; create: () => void; edit: (workspace: Workspace) => void; remove: (workspace: Workspace) => void;
}) {
  let menu!: HTMLDivElement, pills!: HTMLDivElement, focusAfter: HTMLElement | null = null;
  const [target, setTarget] = createSignal<Workspace | null>(null);
  // The pill name's font (550 weight, 12px, the design system's family) for measuring.
  const nameFont = () => `550 12px ${(pills && getComputedStyle(pills).fontFamily) || '-apple-system, BlinkMacSystemFont, sans-serif'}`;
  function open(event: MouseEvent | KeyboardEvent, workspace: Workspace) {
    event.preventDefault();
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    focusAfter = event.currentTarget as HTMLElement; setTarget(workspace);
    const x = event instanceof MouseEvent && event.detail ? event.clientX : box.left;
    menu.style.left = `${Math.min(x, innerWidth - 230)}px`;
    menu.showPopover();
    menu.style.top = `${Math.max(8, box.top - menu.getBoundingClientRect().height - 6)}px`;
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }
  // Long lists scroll sideways; keep the current workspace in view.
  createEffect(on(() => [props.currentId, props.workspaces.length], () => requestAnimationFrame(() =>
    pills.querySelector<HTMLElement>('.workspace-pill[aria-current="true"]')?.scrollIntoView({block: 'nearest', inline: 'nearest'}))));
  const act = (action: (workspace: Workspace) => void) => {const workspace = target(); menu.hidePopover(); focusAfter?.focus(); if (workspace) action(workspace);};
  return <div class="workspace-bar" classList={{swiping: !!props.swipe}} role="toolbar" aria-label="Workspaces">
    <div ref={pills} class="workspace-pills">
      {/* Keyed by id: queries return fresh workspace objects on every database write,
          and re-creating pills would cut their animations short. */}
      <For each={props.workspaces.map(row => row.id)}>{id => {
        const workspace = () => props.workspaces.find(row => row.id === id)!;
        const current = () => id === props.currentId;
        let text!: HTMLSpanElement;
        // How open this pill is mid-swipe: the one the swipe started from closes as the
        // target opens. Not "current": that flips to the target as soon as the switch lands.
        const openness = () => {
          const swipe = props.swipe;
          if (!swipe) return undefined;
          return workspace().id === swipe.fromId ? 1 - swipe.progress : workspace().id === swipe.targetId ? swipe.progress : 0;
        };
        const pillStyle = () => {
          const open = openness();
          if (open === undefined) return {'--pill-hue': String(workspace().hue)};
          return {'--pill-hue': String(workspace().hue), 'padding-right': `${4 + 6 * open}px`,
            background: `color-mix(in oklch, var(--ds-accent-soft) ${open * 100}%, transparent)`,
            color: `color-mix(in oklch, var(--ds-text) ${open * 100}%, var(--ds-text-secondary))`};
        };
        const nameStyle = () => {
          const open = openness();
          return open === undefined ? {} : {width: `${text.offsetWidth * open}px`, 'margin-left': `${6 * open}px`, opacity: String(open)};
        };
        return <button type="button" class="workspace-pill" data-workspace-id={workspace().id} aria-label={workspace().name}
          aria-current={current() ? 'true' : undefined} aria-haspopup="menu" style={pillStyle()}
          data-tooltip={current() ? '' : workspace().name} data-tooltip-side="top"
          onClick={() => props.select(workspace().id)} onContextMenu={event => open(event, workspace())}
          onKeyDown={event => {if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event, workspace());}}>
          <span class="workspace-pill-icon" classList={{emoji: !!workspace().emoji}} aria-hidden="true">{workspace().emoji || workspace().name.slice(0, 1).toUpperCase()}</span>
          <span class="workspace-pill-name" style={nameStyle()}><span ref={text}>{fitName(workspace().name, nameFont())}</span></span>
        </button>;
      }}</For>
    </div>
    <IconButton class="workspace-add" variant="ghost" size="sm" icon="plus" label="New workspace" data-tooltip-side="top" onClick={() => props.create()}/>
    <div ref={menu} class="workspace-menu workspace-pill-menu" popover="auto" role="menu" aria-label={`${target()?.name || 'Workspace'} actions`}
      onKeyDown={event => {
        if (event.key === 'Escape') {event.preventDefault(); menu.hidePopover(); focusAfter?.focus();}
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault();
          const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
          const index = buttons.indexOf((menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement);
          buttons[(index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
        }
      }}>
      <button type="button" role="menuitem" onClick={() => act(props.edit)}><Icon name="edit" size={15}/><span>Edit workspace…</span></button>
      <Show when={target()}>
        <button type="button" role="menuitem" class="workspace-remove" disabled={props.workspaces.length < 2}
          title={props.workspaces.length < 2 ? 'Keep at least one workspace' : 'Move its tabs to another workspace'} onClick={() => act(props.remove)}>
          <Icon name="trash" size={15}/><span>Remove workspace…</span>
        </button>
      </Show>
    </div>
  </div>;
}
