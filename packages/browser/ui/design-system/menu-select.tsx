import {For, Show, createSignal, createUniqueId, onCleanup, type JSX} from 'solid-js';
import {Icon, type IconName} from './icons';
export type SelectOption = {value: string; label: string; description?: string; group?: string; icon?: IconName};
export function MenuSelect(props: {
  label: string; value?: string; values?: string[]; options: SelectOption[];
  onChange: (value: string) => void; placeholder?: string; caption?: string; icon?: IconName; leading?: JSX.Element;
  iconOnly?: boolean; hideCaret?: boolean; align?: 'start' | 'end'; disabled?: boolean; searchPlaceholder?: string;
  /** False for short menus: the search field stays focusable for keyboard handling but is not shown. */
  searchable?: boolean;
  action?: {label: string; icon?: IconName; onSelect: () => void};
}) {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false), [query, setQuery] = createSignal(''), [active, setActive] = createSignal(0);
  const [position, setPosition] = createSignal<JSX.CSSProperties>({});
  let trigger!: HTMLButtonElement, panel!: HTMLDivElement, search!: HTMLInputElement;
  const options = () => props.options.filter(option => `${option.label} ${option.description || ''} ${option.group || ''}`.toLocaleLowerCase().includes(query().toLocaleLowerCase()));
  const selected = (value: string) => props.values ? props.values.includes(value) : props.value === value;
  const caption = () => props.caption || props.options.find(option => option.value === props.value)?.label || props.placeholder || 'Select…';
  function place() {
    const r = trigger.getBoundingClientRect(), width = Math.min(310, window.innerWidth - 24);
    const above = r.top > window.innerHeight - r.bottom;
    const room = Math.max(120, (above ? r.top : window.innerHeight - r.bottom) - 20);
    setPosition({width: `${width}px`, left: `${Math.max(12, Math.min(props.align === 'end' ? r.right - width : r.left, window.innerWidth - width - 12))}px`,
      top: above ? 'auto' : `${r.bottom + 6}px`, bottom: above ? `${window.innerHeight - r.top + 6}px` : 'auto', 'max-height': `${Math.min(380, room)}px`});
  }
  function close(focus = true) {panel.hidePopover(); setOpen(false); if (focus) trigger.focus();}
  function show() {
    if (props.disabled) return;
    setQuery(''); setActive(Math.max(0, props.options.findIndex(option => selected(option.value))));
    place(); panel.showPopover(); setOpen(true); search.focus(); scroll();
  }
  function scroll() {panel.querySelector(`#${id}-option-${active()}`)?.scrollIntoView({block: 'nearest'});}
  function choose(value: string) {close(); props.onChange(value);}
  function keys(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); close();}
    else if (event.key === 'Tab') {
      if (!event.shiftKey && props.action) {event.preventDefault(); panel.querySelector<HTMLButtonElement>('.ds-menu-select-action')?.focus();}
      else close();
    }
    else if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      event.preventDefault();
      setActive(index => event.key === 'Home' ? 0 : event.key === 'End' ? options().length - 1 : Math.max(0, Math.min(options().length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))); scroll();
    } else if (event.key === 'Enter') {event.preventDefault(); const option = options()[active()]; if (option) choose(option.value);}
  }
  const reposition = () => {if (open()) place();};
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', reposition, true);
  onCleanup(() => {window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true);});
  return <span class="ds-menu-select">
    <button ref={trigger} type="button" class={`ds-menu-select-trigger ${props.iconOnly ? 'ds-menu-select-icon' : ''}`} data-select-trigger title={props.label} aria-label={props.label} aria-haspopup="listbox" aria-expanded={open()} aria-controls={`${id}-list`} disabled={props.disabled}
      onClick={() => open() ? close() : show()} onKeyDown={event => {if (['ArrowDown','ArrowUp'].includes(event.key)) {event.preventDefault(); show();}}}>
      {props.leading}<Show when={props.icon}><Icon name={props.icon!} size={14}/></Show><Show when={!props.iconOnly}><span>{caption()}</span><Show when={!props.hideCaret}><Icon name="chevron" class="ds-select-chevron" size={12}/></Show></Show>
    </button>
    <div ref={panel} popover="auto" class="ds-menu-select-panel" style={position()} onToggle={event => {setOpen(event.newState === 'open');}}>
      <div class="ds-menu-select-search" classList={{'is-hidden': props.searchable === false}}><Icon name="search" size={14}/><input ref={search} role="combobox" aria-label={`Search ${props.label.toLowerCase()}`} aria-autocomplete="list" aria-expanded={open()} aria-controls={`${id}-list`} aria-activedescendant={options()[active()] ? `${id}-option-${active()}` : undefined}
        value={query()} placeholder={props.searchPlaceholder || 'Search…'} onInput={event => {setQuery(event.currentTarget.value); setActive(0);}} onKeyDown={keys}/></div>
      <div class="ds-menu-select-options" role="listbox" id={`${id}-list`} aria-label={props.label} aria-multiselectable={props.values ? true : undefined}>
        <For each={options()}>{(option, index) => <>
          <Show when={option.group && (index() === 0 || options()[index() - 1]?.group !== option.group)}><div class="ds-menu-select-group" role="presentation">{option.group}</div></Show>
          <div id={`${id}-option-${index()}`} role="option" aria-selected={selected(option.value)} class="ds-menu-select-option" classList={{'is-active': active() === index()}} onMouseMove={() => setActive(index())} onMouseDown={event => event.preventDefault()} onClick={() => choose(option.value)}>
            <Show when={option.icon}><Icon name={option.icon!} size={14}/></Show><div><span>{option.label}</span><Show when={option.description}><small>{option.description}</small></Show></div><Show when={selected(option.value)}><Icon name="check" size={14}/></Show>
          </div>
        </>}</For>
        <Show when={!options().length}><div class="ds-menu-select-empty">{query() ? 'No matches' : 'No options available'}</div></Show>
      </div>
      <Show when={props.action}><button type="button" class="ds-menu-select-action" onKeyDown={event => {if (event.key === 'Escape') {event.preventDefault(); close();} else if (event.key === 'Tab') {if (event.shiftKey) {event.preventDefault(); search.focus();} else close();}}} onClick={() => {close(); props.action!.onSelect();}}><Icon name={props.action!.icon || 'plus'} size={14}/>{props.action!.label}</button></Show>
    </div>
  </span>;
}
