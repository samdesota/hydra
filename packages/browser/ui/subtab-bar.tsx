import {For, type JSX} from 'solid-js';
import type {ItemDrag} from './item-drag';
import type {SavedTab} from './model';
import {Icon, IconButton} from './design-system';

export function SubtabBar(props: {
  drag: ItemDrag;
  tabs: SavedTab[]; selectedId: string; title: (tab: SavedTab) => string; renderIcon: (tab: SavedTab) => JSX.Element;
  select: (id: string) => void; close: (id: string) => void; create: () => void;
}) {
  const drag = props.drag;
  return <div class="subtab-bar">
    <div onDragStart={event => event.preventDefault()} class="subtab-list" role="tablist" aria-label="Subtabs">
      <For each={props.tabs.map(tab=>tab.id)}>{id => {const tab=()=>props.tabs.find(tab=>tab.id===id)!;return <div class="subtab" data-subtab-id={tab().id} data-drag-id={tab().id} data-drag-surface="bar" onContextMenu={event=>{event.preventDefault();drag.openKeyboard(tab().id);}} onPointerDown={event => drag.start(event, tab().id)} classList={{active: props.selectedId === tab().id, 'subtab-home': !tab().parentTabId, 'item-drag-source': drag.moving().includes(tab().id)}}>
        <button type="button" role="tab" aria-keyshortcuts="Alt+Shift+M" aria-selected={props.selectedId === tab().id} tabindex={props.selectedId === tab().id ? 0 : -1}
          title={tab().parentTabId ? props.title(tab()) : `${props.title(tab())} (Home tab)`} onClick={() => {if (!drag.suppress()) props.select(tab().id);}} onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const index = props.tabs.findIndex(row => row.id === tab().id), count = props.tabs.length;
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (index + (event.key === 'ArrowLeft' ? -1 : 1) + count) % count;
            props.select(props.tabs[next].id);
            const list = event.currentTarget.closest('[role="tablist"]');
            (list?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next])?.focus();
          }}><span class="subtab-icon" aria-hidden="true">{props.renderIcon(tab())}</span><span class="subtab-title">{props.title(tab())}</span></button>
        {tab().parentTabId ? <button type="button" class="subtab-close" aria-label={`Close ${props.title(tab())}`} title={`Close ${props.title(tab())}`} onClick={() => props.close(tab().id)}><Icon name="close" size={10}/></button> : <span class="subtab-close-slot" aria-hidden="true"/>}
      </div>;}}</For>
    </div>
    <IconButton icon="plus" variant="ghost" size="sm" label="New subtab" onClick={props.create}/>
  </div>;
}
