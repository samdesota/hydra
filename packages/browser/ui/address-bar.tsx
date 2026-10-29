import {createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show} from 'solid-js';
import {addressDisplay} from './address-display';
import {Icon} from './design-system';
import {addressResults, type AddressResult, type AddressSearch} from './address-results';
import type {Suggestion} from './new-tab-model';

export function AddressBar(props: {
  display: 'url' | 'title-url'; identity?: string; url: string; title?: string; label: string; disabled?: boolean;
  search: AddressSearch; navigate: (url: string) => Promise<unknown>;
}) {
  let input!: HTMLInputElement, menu!: HTMLDivElement, control!: HTMLDivElement;
  let generation = 0, disposed = false, frame = 0, previousIdentity = props.identity;
  const id = createUniqueId();
  const [editing, setEditing] = createSignal(false), [draft, setDraft] = createSignal('');
  const [typed, setTyped] = createSignal(false), [active, setActive] = createSignal('');
  const [suggestions, setSuggestions] = createSignal<Suggestion[]>([]);
  const [loading, setLoading] = createSignal(false), [error, setError] = createSignal('');
  const rows = createMemo(() => addressResults(draft(), suggestions()));
  const selected = () => rows().find(row => row.id === active()) || rows()[0];
  const display = createMemo(() => addressDisplay(props.url));
  const title = () => props.display === 'title-url' && props.title && props.title !== 'about:blank' && props.title !== props.url ? props.title : '';
  const idleValue = () => [title(), display().text].filter(Boolean).join(' ');
  function close() {setEditing(false); setActive(''); input.blur();}
  createEffect(() => {
    if (props.identity !== previousIdentity || props.disabled) {previousIdentity = props.identity; close();}
  });
  createEffect(() => {
    const open = editing(), query = typed() ? draft().trim() : '', request = ++generation;
    setSuggestions([]); setLoading(open); setError('');
    if (!open) return;
    const timer = setTimeout(() => {
      void props.search(query).then(result => {if (!disposed && request === generation) setSuggestions(result);})
        .catch(() => {if (!disposed && request === generation) setError('History is unavailable. You can still enter a URL or search Google.');})
        .finally(() => {if (!disposed && request === generation) setLoading(false);});
    }, 120);
    onCleanup(() => clearTimeout(timer));
  });
  function position() {
    const r = control.getBoundingClientRect(), width = Math.min(Math.max(r.width, 320), innerWidth - 16);
    const below = innerHeight - r.bottom - 8, above = r.top - 8;
    const upward = below < 220 && above > below;
    menu.style.width = `${width}px`;
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px`;
    menu.style.maxHeight = `${Math.max(80, upward ? above : below)}px`;
    menu.style.top = upward ? 'auto' : `${r.bottom + 4}px`;
    menu.style.bottom = upward ? `${innerHeight - r.top + 4}px` : 'auto';
    frame = requestAnimationFrame(position);
  }
  createEffect(() => {
    cancelAnimationFrame(frame);
    if (editing()) {menu.showPopover(); position();} else if (menu.matches(':popover-open')) menu.hidePopover();
  });
  onCleanup(() => {disposed = true; generation++; cancelAnimationFrame(frame);});
  async function choose(row?: AddressResult) {
    if (!row || props.disabled) return;
    const identity = props.identity, request = generation;
    try {await props.navigate(row.url); if (!disposed && identity === props.identity && request === generation) close();}
    catch (cause) {if (!disposed && identity === props.identity && request === generation) setError(String(cause instanceof Error ? cause.message : cause));}
  }
  function key(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); close();}
    else if (event.key === 'Enter') {event.preventDefault(); event.stopPropagation(); void choose(selected());}
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); event.stopPropagation();
      const list = rows(), index = list.findIndex(row => row.id === selected()?.id);
      setActive(list[(index + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.id || '');
      menu.querySelector('[aria-selected="true"]')?.scrollIntoView({block: 'nearest'});
    }
  }
  return <div ref={control} class="address-control" classList={{'address-editing': editing()}}>
    <input ref={input} data-card-drag-input={props.display === 'title-url' && !editing() && !props.disabled ? 'true' : undefined} class="address-input" role="combobox" aria-label={props.label} aria-autocomplete="list"
      aria-expanded={editing()} aria-controls={`${id}-results`} aria-activedescendant={editing() && selected() ? `${id}-option-${rows().indexOf(selected()!)}` : undefined}
      title={editing() ? undefined : `${props.url === 'about:blank' ? '' : props.url + '\n'}Click to edit address or search`}
      placeholder="Search or enter URL" value={editing() ? draft() : idleValue()} disabled={props.disabled}
      spellcheck={false} autocomplete="off" autocapitalize="off" maxLength={8192}
      onFocus={() => {setDraft(props.url === 'about:blank' ? '' : props.url); setTyped(false); setActive(''); setEditing(true); input.select();}}
      onInput={event => {setDraft(event.currentTarget.value); setTyped(true); setActive('');}}
      onBlur={() => setEditing(false)} onKeyDown={key}/>
    <Show when={!editing() && idleValue()}>
      <span class="address-display" classList={{'address-with-title': !!title()}} aria-hidden="true">
        <Show when={title()}><span class="address-page-title">{title()}</span></Show>
        <span class="address-url"><span class="address-muted">{display().prefix}</span><span class="address-domain">{display().domain}</span><span class="address-muted">{display().suffix}</span></span>
      </span>
    </Show>
    <Show when={editing()}><span class="address-edit-icon"><Icon name="search" size={13}/></span></Show>
    <div ref={menu} popover="manual" class="address-suggestions" on:pointerdown={event => event.stopPropagation()} on:wheel={event => event.stopPropagation()}>
      <div class="address-suggestions-heading">{draft().trim() ? 'Go to a website or search' : 'Recent history'}</div>
      <div role="listbox" id={`${id}-results`} aria-label="Address suggestions" aria-busy={loading()}>
        <For each={rows()}>{(row, index) => <button type="button" tabindex="-1" role="option" id={`${id}-option-${index()}`} aria-selected={selected()?.id === row.id}
          class="address-suggestion" on:pointerdown={event => event.preventDefault()} onMouseMove={() => setActive(row.id)} onClick={() => void choose(row)}>
          <Icon name={row.kind === 'search' ? 'search' : row.kind === 'history' ? 'reload' : 'globe'} size={16}/>
          <span><strong>{row.title}</strong><small>{row.detail}</small></span><span class="address-enter">↵</span>
        </button>}</For>
      </div>
      <Show when={!rows().length}><p class="address-feedback">{loading() ? 'Loading recent history…' : 'No recent history. Type to search Google or open a website.'}</p></Show>
      <Show when={error()}><p class="address-feedback" role="status">{error()}</p></Show>
    </div>
  </div>;
}
