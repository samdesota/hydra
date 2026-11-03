import {For, createSignal, onMount} from 'solid-js';

export function TablePicker(props: {onInsert(columns: number, rows: number): void; onBack(): void}) {
  const [size, setSize] = createSignal({columns: 3, rows: 3});
  let grid!: HTMLDivElement;
  const indices = Array.from({length: 8}, (_, i) => i + 1);
  onMount(() => grid.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus());
  return <div class="wb-table-picker">
    <button class="wb-table-back" onClick={props.onBack}>← Insert Markdown</button>
    <div class="wb-table-size" aria-live="polite">{size().columns} columns × {size().rows} {size().rows === 1 ? 'row' : 'rows'}</div>
    <p>First row is a header</p>
    <div ref={grid} class="wb-table-grid" role="grid" aria-label="Table size" onKeyDown={event => {
      const button = event.target as HTMLButtonElement;
      const current = {columns: Number(button.dataset.columns), rows: Number(button.dataset.rows)};
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); event.stopPropagation();
        props.onInsert(current.columns, current.rows);
        return;
      }
      const deltas: Record<string, [number, number]> = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
      const delta = deltas[event.key];
      if (!delta) return;
      event.preventDefault(); event.stopPropagation();
      const next = {columns: Math.max(1, Math.min(8, current.columns + delta[0])), rows: Math.max(1, Math.min(8, current.rows + delta[1]))};
      setSize(next);
      grid.querySelector<HTMLButtonElement>(`[data-columns="${next.columns}"][data-rows="${next.rows}"]`)?.focus();
    }}>
      <For each={indices}>{rows => <div role="row"><For each={indices}>{columns => <button type="button" role="gridcell"
        data-columns={columns} data-rows={rows} aria-label={`${columns} columns, ${rows} ${rows === 1 ? 'row' : 'rows'}`}
        aria-selected={columns <= size().columns && rows <= size().rows}
        tabindex={columns === size().columns && rows === size().rows ? 0 : -1}
        onPointerEnter={() => setSize({columns, rows})} onFocus={() => setSize({columns, rows})}
        onClick={() => props.onInsert(columns, rows)}/>}</For></div>}</For>
    </div>
    <p>Click a square to insert · Up to 8 × 8</p>
  </div>;
}
