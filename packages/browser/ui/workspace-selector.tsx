import {For, Show, createSignal, createUniqueId} from 'solid-js';
import {Button, Icon} from './design-system';
import {WorkspaceTab} from './workspace-tab';
import type {Workspace} from './model';

export function WorkspaceSelector(props: {
  workspaces: Workspace[]; current?: Workspace;
  onSelect: (id: string) => void; onCreate: () => void;
  onRename: (workspace: Workspace) => void; onRemove: (workspace: Workspace) => void;
}) {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  let trigger!: HTMLButtonElement;
  let menu!: HTMLDivElement;
  const items = () => [...menu.querySelectorAll<HTMLButtonElement>('.workspace-tab, .workspace-caret, .workspace-create')];
  const close = (action: () => void) => {menu.hidePopover(); trigger.focus(); action();};
  function key(event: KeyboardEvent) {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const buttons = items();
      const index = buttons.indexOf((menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (event.key === 'Escape') {event.preventDefault(); close(() => {});}
    else if (event.key === 'Tab') menu.hidePopover();
  }
  return <div class="workspace-selector">
    <Button ref={trigger} class="workspace-selector-trigger" variant="ghost" aria-label={`Switch workspace: ${props.current?.name || 'Workspaces'}`}
      aria-haspopup="menu" aria-expanded={open()} popovertarget={id} onKeyDown={event => {
        if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
          event.preventDefault(); menu.showPopover();
          (event.key === 'ArrowUp' ? items().at(-1) : items()[0])?.focus();
        }
      }}>
      <Show when={props.current?.emoji} fallback={<span class="workspace-trigger-initial" aria-hidden="true">{props.current?.name.slice(0, 1).toUpperCase() || 'W'}</span>}><span class="workspace-emoji">{props.current?.emoji}</span></Show>
      <span class="workspace-selector-name">{props.current?.name || 'Workspaces'}</span><Icon name="chevron" size={14}/>
    </Button>
    <div ref={menu} id={id} class="workspace-selector-menu" popover="auto" role="menu" aria-label="Workspaces"
      onKeyDown={key} onToggle={() => setOpen(menu.matches(':popover-open'))}>
      <div class="workspace-options" role="group" aria-label="Workspaces">
        <For each={props.workspaces}>{workspace => <WorkspaceTab workspace={workspace}
          selected={workspace.id === props.current?.id} canRemove={props.workspaces.length > 1}
          onSelect={() => close(() => props.onSelect(workspace.id))}
          onRename={() => close(() => props.onRename(workspace))} onRemove={() => close(() => props.onRemove(workspace))}/>}</For>
      </div>
      <div class="ds-divider" role="separator"/>
      <Button class="workspace-create" variant="ghost" role="menuitem" aria-label="New workspace" onClick={() => close(props.onCreate)}>
        <Icon name="plus" size={15}/>New workspace
      </Button>
    </div>
  </div>;
}
