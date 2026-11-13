import {createEffect, createMemo, createSignal, For, Show, type JSX} from 'solid-js';
import {Icon} from './foundation/icons.tsx';

export type SortDirection = 'asc' | 'desc';
export type TableSort = {key: string; direction: SortDirection};
export type TableColumn<T> = {
  key: string;
  header: JSX.Element;
  /** Cell content. Defaults to `row[key]`. */
  cell?: (row: T) => JSX.Element;
  /** Value used for sorting. Defaults to `row[key]`. Setting it (or `sortable`) makes the column sortable. */
  sortValue?: (row: T) => string | number | Date | null | undefined;
  sortable?: boolean;
  align?: 'start' | 'center' | 'end';
  /** CSS width, e.g. '120px' or '30%'. */
  width?: string;
  /** Hide the column when the table is narrower than this (480 or 720). */
  hideBelow?: 480 | 720;
  /** Keep content on one line with an ellipsis; without a `width` the column takes the spare space. */
  truncate?: boolean;
  /** Label shown beside the value in stacked (card) mode; defaults to `header` when it is text. */
  label?: string;
};

export type TableProps<T> = {
  columns: TableColumn<T>[];
  rows: T[];
  /** Stable row identity, needed for selection. */
  rowKey: (row: T) => string;
  /** Accessible name for the table. */
  label: string;
  /** Controlled sort; omit to let the table sort itself. */
  sort?: TableSort; onSortChange?: (sort: TableSort | undefined) => void; defaultSort?: TableSort;
  selection?: ReadonlySet<string>; onSelectionChange?: (selection: Set<string>) => void;
  onRowClick?: (row: T) => void; activeKey?: string;
  density?: 'comfortable' | 'compact';
  /**
   * Narrow behaviour below 480px: `scroll` keeps the grid and scrolls sideways
   * (first column pinned); `stack` turns each row into a labelled card.
   */
  narrow?: 'scroll' | 'stack';
  /** Fill the remaining height and scroll inside, keeping the header pinned. */
  fill?: boolean;
  /** Plain (borderless) or inset card frame. */
  variant?: 'card' | 'plain';
  empty?: JSX.Element;
  footer?: JSX.Element;
};

function compare(a: unknown, b: unknown) {
  if (a == null || a === '') return b == null || b === '' ? 0 : 1;
  if (b == null || b === '') return -1;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'});
}

/** Data table sized for app views: sorting, selection, density, sticky header, and narrow layouts. */
export function Table<T>(props: TableProps<T>) {
  const [ownSort, setOwnSort] = createSignal<TableSort | undefined>(props.defaultSort);
  const sort = () => props.onSortChange ? props.sort : ownSort();
  const value = (row: T, column: TableColumn<T>) => column.sortValue ? column.sortValue(row) : (row as Record<string, unknown>)[column.key];
  const sortable = (column: TableColumn<T>) => column.sortable ?? !!column.sortValue;
  const sorted = createMemo(() => {
    const current = sort(); const column = current && props.columns.find(item => item.key === current.key);
    if (!current || !column) return props.rows;
    const factor = current.direction === 'asc' ? 1 : -1;
    return props.rows.map((row, index) => ({row, index}))
      .sort((a, b) => factor * compare(value(a.row, column), value(b.row, column)) || a.index - b.index).map(item => item.row);
  });
  const toggleSort = (column: TableColumn<T>) => {
    const current = sort();
    // asc → desc → unsorted
    const next: TableSort | undefined = current?.key !== column.key ? {key: column.key, direction: 'asc'} : current.direction === 'asc' ? {key: column.key, direction: 'desc'} : undefined;
    if (props.onSortChange) props.onSortChange(next); else setOwnSort(next);
  };
  const selectable = () => !!props.onSelectionChange;
  const selected = () => props.selection ?? new Set<string>();
  const allSelected = () => sorted().length > 0 && sorted().every(row => selected().has(props.rowKey(row)));
  const someSelected = () => !allSelected() && sorted().some(row => selected().has(props.rowKey(row)));
  const setRow = (key: string, on: boolean) => {const next = new Set(selected()); if (on) next.add(key); else next.delete(key); props.onSelectionChange?.(next);};
  const setAll = (on: boolean) => {const next = new Set(selected()); for (const row of sorted()) on ? next.add(props.rowKey(row)) : next.delete(props.rowKey(row)); props.onSelectionChange?.(next);};
  const cellClass = (column: TableColumn<T>) => `ds-td--${column.align || 'start'} ${column.hideBelow ? `ds-hide-below-${column.hideBelow}` : ''} ${column.truncate ? 'ds-td--truncate' : ''}`;
  const label = (column: TableColumn<T>) => column.label ?? (typeof column.header === 'string' ? column.header : column.key);
  const ariaSort = (column: TableColumn<T>) => sort()?.key === column.key ? (sort()!.direction === 'asc' ? 'ascending' : 'descending') : sortable(column) ? 'none' : undefined;
  const classes = () => ['ds-table-wrap', `ds-table-wrap--${props.variant || 'card'}`, `ds-table--${props.density || 'comfortable'}`,
    `ds-table--narrow-${props.narrow || 'scroll'}`, props.fill ? 'ds-table-wrap--fill' : '', selectable() ? 'ds-table--selectable' : '', props.onRowClick ? 'ds-table--clickable' : ''].join(' ');
  return <div class={classes()}>
    <div class="ds-table-scroll">
      <table class="ds-table" aria-label={props.label}>
        <colgroup><Show when={selectable()}><col style={{width: '40px'}}/></Show><For each={props.columns}>{column => <col class={column.hideBelow ? `ds-hide-below-${column.hideBelow}` : ''} style={{width: column.width ?? (column.truncate ? '100%' : undefined)}}/>}</For></colgroup>
        <thead><tr>
          <Show when={selectable()}><th class="ds-td--select" scope="col"><input type="checkbox" class="ds-checkbox" aria-label="Select all rows" checked={allSelected()} ref={input => createEffect(() => {input.indeterminate = someSelected();})} onChange={event => setAll(event.currentTarget.checked)}/></th></Show>
          <For each={props.columns}>{column => <th scope="col" class={cellClass(column)} aria-sort={ariaSort(column)}>
            <Show when={sortable(column)} fallback={<span class="ds-th-label">{column.header}</span>}>
              <button type="button" class="ds-th-sort" onClick={() => toggleSort(column)}>
                <span class="ds-th-label">{column.header}</span>
                <span class="ds-sort-icon" data-direction={sort()?.key === column.key ? sort()!.direction : undefined}><Icon name="chevron" size={12}/></span>
              </button>
            </Show>
          </th>}</For>
        </tr></thead>
        <tbody>
          <For each={sorted()}>{row => {
            const key = () => props.rowKey(row);
            return <tr aria-selected={selectable() ? selected().has(key()) : undefined} data-active={props.activeKey === key() || undefined}
              tabindex={props.onRowClick ? 0 : undefined}
              onKeyDown={event => {if (props.onRowClick && event.key === 'Enter' && event.target === event.currentTarget) props.onRowClick(row);}}
              onClick={event => {if (props.onRowClick && !(event.target as Element).closest('button, a, input, select, textarea, label')) props.onRowClick(row);}}>
              <Show when={selectable()}><td class="ds-td--select"><input type="checkbox" class="ds-checkbox" aria-label="Select row" checked={selected().has(key())} onChange={event => setRow(key(), event.currentTarget.checked)}/></td></Show>
              <For each={props.columns}>{column => <td class={cellClass(column)} data-label={label(column)}>
                <span class="ds-td-value">{column.cell ? column.cell(row) : String((row as Record<string, unknown>)[column.key] ?? '')}</span>
              </td>}</For>
            </tr>;
          }}</For>
        </tbody>
      </table>
      <Show when={!sorted().length}><div class="ds-table-empty">{props.empty ?? <span class="ds-muted">No rows</span>}</div></Show>
    </div>
    <Show when={props.footer}><div class="ds-table-footer">{props.footer}</div></Show>
  </div>;
}
