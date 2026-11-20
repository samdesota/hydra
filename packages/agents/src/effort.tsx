import {For, Show, createEffect, createSignal, createUniqueId, on, onCleanup, type JSX} from 'solid-js';
import {Icon, type IconName} from '../../browser/ui/design-system/icons';
import type {SelectOption} from '../../browser/ui/design-system/menu-select';
import {api} from './client';
import type {ProviderModel} from './model-choice';
const names: Record<string, string> = {none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max'};
export const effortName = (effort: string) => effort ? names[effort] || effort.charAt(0).toUpperCase() + effort.slice(1) : 'Default';
// New conversations start with the last effort picked in any composer. It is
// saved by the worker because the launcher and agent pages are separate origins.
// Read back through fetchAgentModelPreference().
export function rememberEffort(effort: string): void {
  void api('/providers/preference', {effort}).catch(() => {});
}
// The effort to keep after choosing a model: the wanted one when that model
// supports it, otherwise the model's default (empty when it has none).
export function effortFor(model: ProviderModel | undefined, wanted: string): string {
  if (!model?.efforts?.length) return '';
  return model.efforts.some(effort => effort.id === wanted) ? wanted : model.defaultEffort || '';
}
// Effort choices for a model. Claude names no default, so it gets an explicit "Default".
function effortChoices(model?: ProviderModel): string[] {
  const levels = model?.efforts?.map(effort => effort.id) || [];
  return levels.length && !model?.defaultEffort ? ['', ...levels] : levels;
}
type Column = 'model' | 'effort';
// One picker for the model and its reasoning effort: models on the left, the
// selected model's effort levels on the right. The trigger reads "Model Effort".
// Choosing a model keeps the menu open so its effort can be picked next.
export function ModelEffortSelect(props: {
  label: string; value: string; options: SelectOption[]; model?: ProviderModel; effort: string;
  onModel: (value: string) => void; onEffort: (value: string) => void;
  /** Whether a model offers effort levels, for parents that apply a model choice asynchronously. */
  hasEfforts?: (value: string) => boolean;
  disabled?: boolean; placeholder?: string; action?: {label: string; icon?: IconName; onSelect: () => void};
}) {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false), [query, setQuery] = createSignal(''), [column, setColumn] = createSignal<Column>('model');
  const [activeModel, setActiveModel] = createSignal(0), [activeEffort, setActiveEffort] = createSignal(0);
  const [position, setPosition] = createSignal<JSX.CSSProperties>({});
  let trigger!: HTMLButtonElement, panel!: HTMLDivElement, search!: HTMLInputElement;
  // Ungrouped models get a "Model" heading so both columns line up.
  const models = () => props.options.map(option => option.group ? option : {...option, group: 'Model'}).filter(option => `${option.label} ${option.group || ''}`.toLocaleLowerCase().includes(query().toLocaleLowerCase()));
  const efforts = () => effortChoices(props.model);
  const effort = () => props.effort || props.model?.defaultEffort || '';
  const name = () => props.options.find(option => option.value === props.value)?.label || props.placeholder || 'Select…';
  function place() {
    const r = trigger.getBoundingClientRect(), width = Math.min(efforts().length ? 400 : 280, window.innerWidth - 24);
    const above = r.top > window.innerHeight - r.bottom, room = Math.max(120, (above ? r.top : window.innerHeight - r.bottom) - 20);
    setPosition({width: `${width}px`, left: `${Math.max(12, Math.min(r.left, window.innerWidth - width - 12))}px`,
      top: above ? 'auto' : `${r.bottom + 6}px`, bottom: above ? `${window.innerHeight - r.top + 6}px` : 'auto', 'max-height': `${Math.min(380, room)}px`});
  }
  function close(focus = true) {panel.hidePopover(); setOpen(false); if (focus) trigger.focus();}
  function show() {
    if (props.disabled) return;
    setQuery(''); setColumn('model');
    setActiveModel(Math.max(0, props.options.findIndex(option => option.value === props.value)));
    setActiveEffort(Math.max(0, efforts().indexOf(effort())));
    place(); panel.showPopover(); setOpen(true); search.focus(); scroll();
  }
  function scroll() {panel.querySelector(`#${id}-${column()}-${column() === 'model' ? activeModel() : activeEffort()}`)?.scrollIntoView({block: 'nearest'});}
  function chooseModel(value: string) {
    props.onModel(value);
    // Stay open for the effort column; close when the new model has none.
    queueMicrotask(() => {
      if (!(props.hasEfforts ? props.hasEfforts(value) : efforts().length)) close();
      else {setColumn('effort'); setActiveEffort(Math.max(0, efforts().indexOf(effort())));}
    });
  }
  function chooseEffort(value: string) {close(); props.onEffort(value);}
  function keys(event: KeyboardEvent) {
    if (event.isComposing) return;
    const list = column() === 'model' ? models().length : efforts().length, setActive = column() === 'model' ? setActiveModel : setActiveEffort;
    if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); close();}
    else if (event.key === 'Tab') close(false);
    else if (event.key === 'ArrowRight' && column() === 'model' && efforts().length && search.selectionStart === query().length) {event.preventDefault(); setColumn('effort'); scroll();}
    else if (event.key === 'ArrowLeft' && column() === 'effort') {event.preventDefault(); setColumn('model'); scroll();}
    else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {event.preventDefault(); setActive(index => Math.max(0, Math.min(list - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))); scroll();}
    else if (event.key === 'Enter') {
      event.preventDefault();
      if (column() === 'effort') {const value = efforts()[activeEffort()]; if (value !== undefined) chooseEffort(value);}
      else {const option = models()[activeModel()]; if (option) chooseModel(option.value);}
    }
  }
  const reposition = () => {if (open()) place();};
  // The panel widens when a newly chosen model brings the effort column.
  createEffect(on(() => efforts().length > 0, reposition, {defer: true}));
  // Keep the highlighted level on the selected one when the effort arrives after a model change.
  createEffect(on(effort, value => setActiveEffort(Math.max(0, efforts().indexOf(value))), {defer: true}));
  window.addEventListener('resize', reposition); window.addEventListener('scroll', reposition, true);
  onCleanup(() => {window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true);});
  const activeId = () => column() === 'model' ? (models()[activeModel()] ? `${id}-model-${activeModel()}` : undefined) : `${id}-effort-${activeEffort()}`;
  return <span class="ds-menu-select model-effort-select">
    <button ref={trigger} type="button" class="ds-menu-select-trigger" data-select-trigger aria-label={props.label} title={efforts().length ? `${name()} · ${effortName(effort())} effort` : name()}
      aria-haspopup="listbox" aria-expanded={open()} aria-controls={`${id}-models`} disabled={props.disabled}
      onClick={() => open() ? close() : show()} onKeyDown={event => {if (['ArrowDown', 'ArrowUp'].includes(event.key)) {event.preventDefault(); show();}}}>
      <span class="model-effort-name">{name()}</span>
      <Show when={efforts().length}><span class="model-effort-level">{effortName(effort())}</span></Show>
      <Icon name="chevron" class="ds-select-chevron" size={12}/>
    </button>
    <div ref={panel} popover="auto" class="ds-menu-select-panel model-effort-panel" style={position()} onToggle={event => setOpen(event.newState === 'open')}>
      <div class="ds-menu-select-search"><Icon name="search" size={14}/><input ref={search} role="combobox" aria-label="Search models" aria-autocomplete="list" aria-expanded={open()} aria-controls={`${id}-models`} aria-activedescendant={activeId()}
        value={query()} placeholder="Search models…" onInput={event => {setQuery(event.currentTarget.value); setColumn('model'); setActiveModel(0);}} onKeyDown={keys}/></div>
      <div class="model-effort-columns">
        <div class="ds-menu-select-options model-effort-models" role="listbox" id={`${id}-models`} aria-label="Model">
          <For each={models()}>{(option, index) => <>
            <Show when={option.group && (index() === 0 || models()[index() - 1]?.group !== option.group)}><div class="ds-menu-select-group" role="presentation">{option.group}</div></Show>
            <div id={`${id}-model-${index()}`} role="option" aria-selected={option.value === props.value} class="ds-menu-select-option" classList={{'is-active': column() === 'model' && activeModel() === index()}}
              onMouseMove={() => {setColumn('model'); setActiveModel(index());}} onMouseDown={event => event.preventDefault()} onClick={() => chooseModel(option.value)}>
              <div><span>{option.label}</span></div><Show when={option.value === props.value}><Icon name="check" size={14}/></Show>
            </div>
          </>}</For>
          <Show when={!models().length}><div class="ds-menu-select-empty">{query() ? 'No matches' : 'No models available'}</div></Show>
        </div>
        <Show when={efforts().length}>
          <div class="ds-menu-select-options model-effort-efforts" role="listbox" aria-label="Effort">
            <div class="ds-menu-select-group" role="presentation">Effort</div>
            <For each={efforts()}>{(value, index) => <div id={`${id}-effort-${index()}`} role="option" aria-selected={value === effort()} class="ds-menu-select-option" classList={{'is-active': column() === 'effort' && activeEffort() === index()}}
              onMouseMove={() => {setColumn('effort'); setActiveEffort(index());}} onMouseDown={event => event.preventDefault()} onClick={() => chooseEffort(value)}>
              <div><span>{effortName(value)}</span></div><Show when={value === effort()}><Icon name="check" size={14}/></Show>
            </div>}</For>
          </div>
        </Show>
      </div>
      <Show when={props.action}><button type="button" class="ds-menu-select-action" onClick={() => {close(); props.action!.onSelect();}}><Icon name={props.action!.icon || 'plus'} size={14}/>{props.action!.label}</button></Show>
    </div>
  </span>;
}
