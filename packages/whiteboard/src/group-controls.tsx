import {Show, createSignal, onMount} from 'solid-js';

export function GroupDeleteDialog(props: {title: string; onClose(): void; onRemove(all: boolean): Promise<void>}) {
  let dialog!: HTMLDialogElement;
  const [pending, setPending] = createSignal(false);
  onMount(() => dialog.showModal());
  async function remove(all: boolean) {
    if (pending()) return;
    setPending(true);
    try {await props.onRemove(all); props.onClose();}
    finally {setPending(false);}
  }
  return <dialog ref={dialog} class="wb-group-dialog" aria-label="Delete group" onCancel={event => {event.preventDefault(); if (!pending()) props.onClose();}}>
    <h2>Delete “{props.title}”?</h2>
    <p>Keep the items on the canvas, or delete them along with the group.</p>
    <div class="wb-group-dialog-actions">
      <button disabled={pending()} onClick={() => void remove(false)}>Remove group, keep items</button>
      <button disabled={pending()} onClick={() => void remove(true)}>Delete group and items</button>
      <button autofocus disabled={pending()} onClick={props.onClose}>Cancel</button>
    </div>
  </dialog>;
}

export function CardMenu(props: {target: {id: string; x: number; y: number}; grouped: boolean; onClose(): void; onAction(remove: boolean): void}) {
  let menu!: HTMLDivElement;
  onMount(() => {
    menu.showPopover();
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(props.target.x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(props.target.y, window.innerHeight - rect.height - 8))}px`;
    menu.querySelector('button')?.focus();
  });
  const action = (remove: boolean) => {props.onAction(remove); props.onClose();};
  return <div ref={menu} popover="auto" class="wb-context-menu" role="menu" aria-label="Card options" on:toggle={event => {if (event.newState === 'closed') props.onClose();}} onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Escape') {event.preventDefault(); props.onClose();}
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); const items = [...menu.querySelectorAll('button')];
      const index = items.findIndex(item => item.matches(':focus'));
      items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }
  }}>
    <button role="menuitem" onClick={() => action(false)}>Delete card</button>
    <Show when={props.grouped}><button role="menuitem" onClick={() => action(true)}>Remove from group</button></Show>
  </div>;
}
