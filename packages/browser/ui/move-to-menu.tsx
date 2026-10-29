import {For, createSignal, createUniqueId, onCleanup} from 'solid-js';
import type {Workspace} from './model';
import {Icon} from './design-system';

export function MoveToMenu(props: {workspaces: Workspace[]; workspaceId: string; onMove: (id: string) => void}) {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  let trigger!: HTMLButtonElement, menu!: HTMLDivElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => clearTimeout(timer);
  const close = () => {cancel(); menu.hidePopover();};
  const buttons = () => [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  function show(focus = false) {
    cancel();
    menu.showPopover();
    const parent = trigger.closest('.sidebar-menu')!.getBoundingClientRect();
    const bounds = menu.getBoundingClientRect(), row = trigger.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(parent.right + bounds.width > innerWidth - 8 ? parent.left - bounds.width : parent.right, innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(row.top, innerHeight - bounds.height - 8))}px`;
    if (focus) buttons()[0]?.focus();
  }
  onCleanup(cancel);
  return <div class="sidebar-move" onPointerEnter={cancel} onPointerLeave={() => {timer = setTimeout(close, 180);}}>
    <button ref={trigger} type="button" role="menuitem" class="sidebar-move-trigger" aria-haspopup="menu"
      aria-expanded={open()} aria-controls={id} onPointerEnter={() => show()} onClick={() => show(true)}
      onBlur={event => {if (!menu.contains(event.relatedTarget as Node | null)) close();}}
      onKeyDown={event => {
        if (event.key === 'ArrowRight') {event.preventDefault(); event.stopPropagation(); show(true);}
      }}><Icon name="arrow" size={15}/><span>Move to</span><Icon name="chevron" size={14}/></button>
    <div ref={menu} id={id} class="workspace-menu sidebar-move-menu" popover="auto" role="menu" aria-label="Move to workspace"
      onToggle={() => setOpen(menu.matches(':popover-open'))} onPointerEnter={cancel} onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape' || event.key === 'ArrowLeft') {event.preventDefault(); close(); trigger.focus();}
        else if (event.key === 'Tab') {close(); trigger.closest<HTMLElement>('.sidebar-menu')?.hidePopover();}
        else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const items = buttons(), index = items.indexOf((menu.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement);
          items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus();
        }
      }}>
      <For each={props.workspaces}>{workspace => <button type="button" role="menuitem"
        data-move-workspace-id={workspace.id} disabled={workspace.id === props.workspaceId}
        onClick={() => {close(); props.onMove(workspace.id);}}>
        <span aria-hidden="true">{workspace.emoji || workspace.name.slice(0, 1).toUpperCase()}</span>
        <span class="sidebar-move-name">{workspace.name}</span>
        {workspace.id === props.workspaceId && <Icon name="check" size={14}/>}
      </button>}</For>
    </div>
  </div>;
}
