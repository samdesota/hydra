import {TabName} from './tab-name';
import {For, createEffect, createMemo, createSignal, onCleanup, type JSX} from 'solid-js';
import {SplitTabButton} from './split-tab-button';
import type {ItemDrag} from './item-drag';
import type {SavedTab} from './model';
import {Icon, IconButton} from './design-system';

export function SubtabBar(props: {
  drag: ItemDrag;
  realTitle: (tab: SavedTab) => string; rename: (tab: SavedTab, name: string) => Promise<void>; report: (error: unknown) => void;
  pane?: number; parentId?: string; focused?: boolean; split: (id: string, direction: 'left' | 'right') => void;
  tabs: SavedTab[]; selectedId: string; title: (tab: SavedTab) => string; renderIcon: (tab: SavedTab) => JSX.Element;
  select: (id: string) => void; close: (id: string) => void; create: () => void;
}) {
  const drag = props.drag;
  let list: HTMLDivElement | undefined;
  const selectedId = createMemo(() => props.selectedId);
  createEffect(() => {
    const selected = selectedId();
    if (drag.active()) return;
    queueMicrotask(() => {
      if (!list || drag.active() || props.selectedId !== selected) return;
      const tab = list.querySelector<HTMLElement>(`[data-subtab-id="${selected}"]`);
      if (!tab) return;
      const bounds = list.getBoundingClientRect(), item = tab.getBoundingClientRect();
      if (item.left < bounds.left) list.scrollLeft += item.left - bounds.left;
      else if (item.right > bounds.right) list.scrollLeft += item.right - bounds.right;
    });
  });
  return <div class="subtab-bar" data-pane-id={props.pane} data-parent-id={props.parentId} classList={{"pane-focused": props.focused}} onClick={event => {
    if (!drag.active() && !drag.suppress() && (event.target === event.currentTarget || event.target === list)) props.select(props.selectedId);
  }}>
    <div ref={list} onDragStart={event => event.preventDefault()} class="subtab-list" role="tablist" aria-label="Subtabs">
      <For each={props.tabs.map(tab=>tab.id)}>{id => {const tab=()=>props.tabs.find(tab=>tab.id===id)!;
        const [hoverIntent, setHoverIntent] = createSignal(false);
        let hoverTimer: ReturnType<typeof setTimeout> | undefined;
        const endHover = () => {clearTimeout(hoverTimer); setHoverIntent(false);};
        onCleanup(() => clearTimeout(hoverTimer));
        return <div onPointerEnter={() => {clearTimeout(hoverTimer); hoverTimer = setTimeout(() => setHoverIntent(true), 180);}} onPointerLeave={endHover} class="subtab" data-subtab-id={tab().id} data-drag-id={tab().id} data-drag-surface="bar" onContextMenu={event=>{event.preventDefault();drag.openKeyboard(tab().id);}} onPointerDown={event => drag.start(event, tab().id)} classList={{'actions-hover': hoverIntent(), active: props.selectedId === tab().id, 'subtab-home': !tab().parentTabId, 'item-drag-source': drag.moving().includes(tab().id)}}>
        <TabName name={props.title(tab())} realTitle={props.realTitle(tab())} save={name => props.rename(tab(), name)} report={props.report}>{edit => <button type="button" role="tab" aria-keyshortcuts="Alt+Shift+M" aria-selected={props.selectedId === tab().id} tabindex={props.selectedId === tab().id ? 0 : -1}
          title={tab().parentTabId ? props.title(tab()) : `${props.title(tab())} (Home tab)`} onClick={event => {if (event.detail > 0) event.currentTarget.blur(); if (!drag.suppress()) props.select(tab().id);}} onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const index = props.tabs.findIndex(row => row.id === tab().id), count = props.tabs.length;
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (index + (event.key === 'ArrowLeft' ? -1 : 1) + count) % count;
            props.select(props.tabs[next].id);
            const list = event.currentTarget.closest('[role="tablist"]');
            (list?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next])?.focus();
          }}><span class="subtab-icon" aria-hidden="true">{props.renderIcon(tab())}</span><span class="subtab-title" onDblClick={event => {event.preventDefault(); if (!drag.suppress()) edit();}}>{props.title(tab())}</span></button>}</TabName>
        <SplitTabButton title={props.title(tab())} disabled={props.tabs.length < 2} split={direction => props.split(tab().id, direction)}/>
        {tab().parentTabId ? <button type="button" class="subtab-close" aria-label={`Close ${props.title(tab())}`} title={`Close ${props.title(tab())}`} onClick={() => props.close(tab().id)}><Icon name="close" size={10}/></button> : <span class="subtab-close-slot" aria-hidden="true"/>}
      </div>;}}</For>
    </div>
    <IconButton icon="plus" variant="ghost" size="sm" label="New subtab" onClick={props.create}/>
  </div>;
}
