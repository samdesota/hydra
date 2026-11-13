import {For, Show, createEffect, createUniqueId, onCleanup, splitProps, type JSX} from 'solid-js';
import {Icon, type IconName} from './foundation/icons.tsx';

type ButtonProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md' | 'lg'; loading?: boolean;
};
export function Button(props: ButtonProps) {
  const [local, rest] = splitProps(props, ['variant', 'size', 'loading', 'children', 'class', 'disabled']);
  return <button type="button" {...rest} class={`ds-button ds-button--${local.variant || 'secondary'} ds-button--${local.size || 'md'} ${local.class || ''}`}
    disabled={local.disabled || local.loading} aria-busy={local.loading || undefined}>
    <Show when={local.loading}><span class="ds-spinner" aria-hidden="true"/></Show>{local.children}
  </button>;
}
export function IconButton(props: Omit<ButtonProps, 'children'> & {label: string; icon: IconName}) {
  const [local, rest] = splitProps(props, ['label', 'icon']);
  return <Button {...rest} class={`ds-icon-button ${rest.class || ''}`} aria-label={local.label} title={local.label}><Icon name={local.icon}/></Button>;
}
export function Badge(props: {children: JSX.Element; tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'; dot?: boolean}) {
  return <span class={`ds-badge ds-badge--${props.tone || 'neutral'}`}><Show when={props.dot}><span class="ds-status-dot"/></Show>{props.children}</span>;
}
export function Avatar(props: {name: string; size?: 'sm' | 'md'; tone?: 'sage' | 'peach' | 'lilac'}) {
  const initials = () => props.name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('');
  return <span class={`ds-avatar ds-avatar--${props.size || 'md'} ds-avatar--${props.tone || 'sage'}`} role="img" aria-label={props.name} title={props.name}>{initials()}</span>;
}
export function Field(props: {label: string; hint?: string; error?: string; children: (input: {id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean}) => JSX.Element}) {
  const id = createUniqueId();
  // Keep the control mounted as validation changes so typing retains focus.
  const control = props.children({
    id,
    get 'aria-describedby'() { return props.error || props.hint ? `${id}-help` : undefined; },
    get 'aria-invalid'() { return !!props.error; },
  });
  return <div class="ds-field"><label for={id}>{props.label}</label>
    {control}
    <Show when={props.error || props.hint}><p id={`${id}-help`} class={props.error ? 'ds-field-error' : 'ds-field-hint'}>{props.error || props.hint}</p></Show>
  </div>;
}
export function Input(props: JSX.InputHTMLAttributes<HTMLInputElement> & {
  leadingIcon?: IconName;
  /**
   * `filled` (default) sits on a wash, for form fields. `minimal` has no
   * background (a subtle outline while focused), for search and filter fields
   * in an ActionBar above a table, list or grid.
   */
  variant?: 'filled' | 'minimal';
}) {
  const [local, rest] = splitProps(props, ['leadingIcon', 'class', 'variant']);
  return <span class={`ds-input-wrap ${local.leadingIcon ? 'ds-input-wrap--icon' : ''}`}>
    <Show when={local.leadingIcon}><Icon name={local.leadingIcon!}/></Show>
    <input {...rest} class={`ds-input ${local.variant === 'minimal' ? 'ds-input--minimal' : ''} ${local.class || ''}`}/>
  </span>;
}
export function Textarea(props: JSX.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const [local, rest] = splitProps(props, ['class']);
  return <textarea {...rest} class={`ds-input ds-textarea ${local.class || ''}`}/>;
}
export function Select(props: JSX.SelectHTMLAttributes<HTMLSelectElement> & {
  /** `filled` (default) for form fields; `minimal` (no background) for filters in an ActionBar, like Input. */
  variant?: 'filled' | 'minimal';
}) {
  const [local, rest] = splitProps(props, ['class', 'children', 'variant']);
  return <span class="ds-select-wrap"><select {...rest} class={`ds-input ds-select ${local.variant === 'minimal' ? 'ds-input--minimal' : ''} ${local.class || ''}`}>{local.children}</select><Icon name="chevron" size={14}/></span>;
}
export function Checkbox(props: {checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; children: JSX.Element}) {
  return <label class="ds-check-label"><input class="ds-checkbox" type="checkbox" checked={props.checked} disabled={props.disabled} onChange={event => props.onChange(event.currentTarget.checked)}/><span>{props.children}</span></label>;
}
export function Switch(props: {checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; label: string; description?: string}) {
  const id = createUniqueId();
  return <div class="ds-switch-row"><div><label for={id}>{props.label}</label><Show when={props.description}><p id={`${id}-description`}>{props.description}</p></Show></div>
    <button id={id} type="button" class="ds-switch" role="switch" aria-checked={props.checked} disabled={props.disabled}
      aria-label={props.label} aria-describedby={props.description ? `${id}-description` : undefined} onClick={() => props.onChange(!props.checked)}><span/></button>
  </div>;
}
export type Choice = {value: string; label: string; icon?: IconName};
export function Segmented(props: {label: string; value: string; onChange: (value: string) => void; options: Choice[]; iconsOnly?: boolean}) {
  let group!: HTMLDivElement;
  const selectOffset = (event: KeyboardEvent) => {
    const index = props.options.findIndex(option => option.value === props.value);
    const key = event.key;
    if (!props.options.length) return;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const next = key === 'Home' ? 0 : key === 'End' ? props.options.length - 1 : (index + (key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1) + props.options.length) % props.options.length;
    props.onChange(props.options[next]!.value);
    group.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };
  return <div ref={group} class="ds-segmented" role="radiogroup" aria-label={props.label} onKeyDown={selectOffset}>
    <For each={props.options}>{option => <button type="button" role="radio" aria-checked={props.value === option.value} tabindex={props.value === option.value ? 0 : -1}
      aria-label={props.iconsOnly ? option.label : undefined} title={props.iconsOnly ? option.label : undefined} onClick={() => props.onChange(option.value)}>
      <Show when={option.icon}><Icon name={option.icon!} size={16}/></Show><Show when={!props.iconsOnly}>{option.label}</Show>
    </button>}</For>
  </div>;
}
export function NavItem(props: {active?: boolean; icon?: IconName; children: JSX.Element; count?: number; onClick: () => void}) {
  return <button type="button" class="ds-nav-item" aria-current={props.active ? 'page' : undefined} onClick={props.onClick}>
    <Show when={props.icon}><Icon name={props.icon!} size={17}/></Show><span>{props.children}</span><Show when={props.count !== undefined}><span class="ds-nav-count">{props.count}</span></Show>
  </button>;
}
export function Divider() { return <hr class="ds-divider"/>; }
export function Card(props: {children: JSX.Element; class?: string}) { return <div class={`ds-card ${props.class || ''}`}>{props.children}</div>; }
export function EmptyState(props: {icon?: IconName; title: string; description: string; children?: JSX.Element}) {
  return <div class="ds-empty"><span class="ds-empty-icon"><Icon name={props.icon || 'folder'} size={24}/></span><h3>{props.title}</h3><p>{props.description}</p>{props.children}</div>;
}
export function Dialog(props: {id?: string; open: boolean; onClose: () => void; title: JSX.Element; description?: string; children: JSX.Element}) {
  let dialog!: HTMLDialogElement;
  let trigger: HTMLElement | null = null;
  const id = createUniqueId();
  createEffect(() => {
    if (props.open && !dialog.open) { trigger = (dialog.getRootNode() as Document | ShadowRoot).activeElement as HTMLElement; dialog.showModal(); }
    else if (!props.open && dialog.open) dialog.close();
  });
  onCleanup(() => { if (dialog.open) dialog.close(); });
  return <dialog ref={dialog} id={props.id} class="ds-dialog" aria-labelledby={`${id}-title`} aria-describedby={props.description ? `${id}-description` : undefined}
    onClose={() => { props.onClose(); trigger?.focus(); }} onClick={event => {
      if (event.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
    }}>
    <div class="ds-dialog-heading"><h2 id={`${id}-title`}>{props.title}</h2><IconButton variant="ghost" label="Close dialog" icon="close" onClick={() => dialog.close()}/></div>
    <Show when={props.description}><p class="ds-dialog-description" id={`${id}-description`}>{props.description}</p></Show>{props.children}
  </dialog>;
}
export function Toast(props: {message: string; onDismiss: () => void}) {
  return <Show when={props.message}><div class="ds-toast" role="status"><span class="ds-toast-check"><Icon name="check" size={16}/></span><span>{props.message}</span><IconButton label="Dismiss notification" icon="close" size="sm" variant="ghost" onClick={props.onDismiss}/></div></Show>;
}
