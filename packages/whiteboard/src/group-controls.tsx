import type {ColumnAction, RowAction, TableContext} from './markdown-table';
import {For, Show, createSignal, onCleanup, onMount} from 'solid-js';
import type {MarkdownElement, MarkdownInsertion} from './markdown-insert';
import {TablePicker} from './table-picker';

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

export function CardMenu(props: {target: {id: string; x: number; y: number}; grouped: boolean; column?: TableContext; onColumn?: (action: ColumnAction) => void; onRow?: (action: RowAction) => void; onInsert?: (value: MarkdownInsertion) => void; onClose(): void; onAction(remove: boolean): void}) {
  let menu!: HTMLDivElement;
  const [table, setTable] = createSignal(false);
  const elements: [MarkdownElement, string][] = [['paragraph', 'Paragraph'], ['heading', 'Heading 1'], ['subheading', 'Heading 2'], ['bullet_list', 'Bulleted list'], ['ordered_list', 'Numbered list'], ['blockquote', 'Quote'], ['code_block', 'Code block'], ['horizontal_rule', 'Divider']];
  onMount(() => {
    menu.showPopover();
    const position = () => {
      const rect = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(props.target.x, window.innerWidth - rect.width - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(props.target.y, window.innerHeight - rect.height - 8))}px`;
    };
    position();
    const observer = new ResizeObserver(position); observer.observe(menu);
    onCleanup(() => observer.disconnect());
    menu.querySelector('button')?.focus();
  });
  const action = (remove: boolean) => {props.onAction(remove); props.onClose();};
  return <div ref={menu} popover="auto" class="wb-context-menu" classList={{'wb-insert-menu': !!props.onInsert, 'wb-table-menu': table()}} role={table() ? 'dialog' : 'menu'} aria-label={table() ? 'Insert table' : 'Card options'} on:toggle={event => {if (event.newState === 'closed' && menu.isConnected) props.onClose();}} onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Escape') {event.preventDefault(); props.onClose();}
    if (!table() && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault(); const items = [...menu.querySelectorAll('button')].filter(button => !button.disabled);
      const index = items.findIndex(item => item.matches(':focus'));
      items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }
  }}>
    <Show when={table()} fallback={<>
    <Show when={props.column}>{column => <>
      <div class="wb-menu-label">Column {column().column + 1}</div>
      <button role="menuitem" onClick={() => props.onColumn?.('before')}>Add column before</button>
      <button role="menuitem" onClick={() => props.onColumn?.('after')}>Add column after</button>
      <button role="menuitem" disabled={column().columns === 1} title={column().columns === 1 ? 'Keep at least one column' : undefined} onClick={() => props.onColumn?.('remove')}>Remove column</button>
      <hr/>
      <div class="wb-menu-label">{column().row === null ? 'Header row' : `Row ${column().row! + 1}`}</div>
      <button role="menuitem" onClick={() => props.onRow?.('add')}>Add row below</button>
      <button role="menuitem" disabled={column().row === null} title={column().row === null ? 'Keep the header row' : undefined} onClick={() => props.onRow?.('remove')}>Remove row</button>
      <hr/>
    </>}</Show>
    <Show when={props.onInsert}>
      <div class="wb-menu-label">Insert Markdown</div>
      <For each={elements}>{([element, label]) => <button role="menuitem" onClick={() => props.onInsert?.({element})}>{label}</button>}</For>
      <button role="menuitem" aria-haspopup="dialog" onClick={() => setTable(true)}>Table…</button>
      <hr/>
    </Show>
    <button role="menuitem" onClick={() => action(false)}>Delete card</button>
    <Show when={props.grouped}><button role="menuitem" onClick={() => action(true)}>Remove from group</button></Show>
    </>}><TablePicker onInsert={(columns, rows) => props.onInsert?.({element: 'table', columns, rows})} onBack={() => {setTable(false); menu.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus();}}/></Show>
  </div>;
}
