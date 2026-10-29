import {Show, createSignal, createUniqueId} from 'solid-js';
import {Button, Icon, IconButton} from './design-system';
import type {Workspace} from './model';

export function WorkspaceTab(props: {
  workspace: Workspace; selected: boolean; canRemove: boolean;
  onSelect: () => void; onRename: () => void; onRemove: () => void;
}) {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  let menu!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  const items = () => [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
  const close = (action: () => void) => { menu.hidePopover(); trigger.focus(); action(); };
  function menuKey(event: KeyboardEvent) {
    event.stopPropagation();
    const buttons = items();
    const index = buttons.indexOf(menu.getRootNode() instanceof ShadowRoot
      ? (menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement : document.activeElement as HTMLButtonElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (event.key === 'Tab') menu.hidePopover();
    else if (event.key === 'Escape' || event.key === 'ArrowLeft') { event.preventDefault(); menu.hidePopover(); trigger.focus(); }
  }
  return <div class="workspace-tab-group" classList={{'menu-open': open()}}>
    <Button class="workspace-tab" variant="ghost" role="menuitemradio" aria-checked={props.selected}
      tabindex={-1} title={props.workspace.name} data-workspace-id={props.workspace.id}
      onClick={props.onSelect}>
      <Show when={props.workspace.emoji} fallback={<span class="workspace-initial" aria-hidden="true">{props.workspace.name.slice(0, 1).toUpperCase()}</span>}><span class="workspace-emoji" aria-hidden="true">{props.workspace.emoji}</span></Show><span class="workspace-row-name">{props.workspace.name}</span>
      <Show when={props.selected}><span class="workspace-check"><Icon name="check" size={14}/></span></Show>
    </Button>
    <IconButton ref={trigger} class="workspace-caret" icon="more" variant="ghost" size="sm"
      role="menuitem" tabindex={-1} label={`Actions for ${props.workspace.name}`} aria-haspopup="menu" aria-expanded={open()} popovertarget={id}
      onKeyDown={event => {
        if (event.key === 'ArrowRight') {
          event.stopPropagation(); event.preventDefault(); menu.showPopover();
          queueMicrotask(() => items()[0]?.focus());
        }
      }}/>
    <div ref={menu} id={id} class="workspace-menu" popover="auto" role="menu" aria-label={`${props.workspace.name} workspace actions`}
      onKeyDown={menuKey} onToggle={() => { const visible = menu.matches(':popover-open'); setOpen(visible); if (visible && !(menu.contains((menu.getRootNode() as ShadowRoot).activeElement))) items()[0]?.focus(); }}>
      <button type="button" role="menuitem" onClick={() => close(props.onRename)}><Icon name="edit" size={15}/><span>Edit workspace…</span></button>
      <button type="button" role="menuitem" class="workspace-remove" disabled={!props.canRemove}
        title={props.canRemove ? 'Move its tabs to another workspace' : 'Keep at least one workspace'} onClick={() => close(props.onRemove)}>
        <Icon name="trash" size={15}/><span>Remove workspace…</span>
      </button>
    </div>
  </div>;
}
