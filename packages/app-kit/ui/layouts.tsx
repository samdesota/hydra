import {For, Show, createEffect, splitProps, type JSX} from 'solid-js';
import {Icon, type IconName} from './foundation/icons.tsx';
import {IconButton} from './components.tsx';

// Layouts respond to the app's own width (container queries), not the window:
// apps usually live in a sidebar pane or a whiteboard card, around 320–800px.
// Widths: compact < 480px, regular 480–719px, wide ≥ 720px.

/** Root of an app: fills its frame, sets the background, and is the width container. */
export function AppShell(props: {children: JSX.Element; class?: string}) {
  return <div class={`ds-app ${props.class || ''}`}>{props.children}</div>;
}

/**
 * Screen title bar for sub-screens (a record, an editor, a step) with an optional
 * back button. Hydra already shows the app's name and icon above the app, so
 * never use it to repeat the app name.
 */
export function Toolbar(props: {title: JSX.Element; subtitle?: JSX.Element; leading?: JSX.Element; actions?: JSX.Element; onBack?: () => void; backLabel?: string}) {
  return <header class="ds-toolbar">
    <Show when={props.onBack}><IconButton variant="ghost" size="sm" icon="back" label={props.backLabel || 'Back'} onClick={() => props.onBack?.()}/></Show>
    {props.leading}
    <div class="ds-toolbar-title"><h1>{props.title}</h1><Show when={props.subtitle}><p>{props.subtitle}</p></Show></div>
    <Show when={props.actions}><div class="ds-toolbar-actions">{props.actions}</div></Show>
  </header>;
}

export type NavBarItem = {value: string; label: string; icon?: IconName; count?: number; href?: string};
/**
 * Horizontal page navigation at the top of an app (Hydra's title bar sits above
 * it). Items scroll sideways when they don't fit; `actions` stay pinned right.
 * Give items an `href` to render router links (HydraRouter turns clicks on app
 * paths into route changes); otherwise `onChange` receives the value.
 */
export function NavBar(props: {label: string; items: NavBarItem[]; value: string; onChange?: (value: string) => void; actions?: JSX.Element}) {
  let bar!: HTMLDivElement;
  // Keep the current page visible when the bar overflows.
  createEffect(() => {
    const value = props.value;
    bar.querySelector<HTMLElement>(`[data-value="${CSS.escape(value)}"]`)?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  });
  return <nav class="ds-navbar" aria-label={props.label}>
    <div ref={bar} class="ds-navbar-items"><For each={props.items}>{item => {
      const body = () => <><Show when={item.icon}><Icon name={item.icon!} size={15}/></Show><span>{item.label}</span><Show when={item.count !== undefined}><span class="ds-navbar-count">{item.count}</span></Show></>;
      const current = () => props.value === item.value ? 'page' : undefined;
      return <Show when={item.href} fallback={<button type="button" class="ds-navbar-item" data-value={item.value} aria-current={current()} onClick={() => props.onChange?.(item.value)}>{body()}</button>}>
        <a class="ds-navbar-item" href={item.href} data-value={item.value} aria-current={current()} onClick={() => props.onChange?.(item.value)}>{body()}</a>
      </Show>;
    }}</For></div>
    <Show when={props.actions}><div class="ds-navbar-actions">{props.actions}</div></Show>
  </nav>;
}

/**
 * A row of screen controls at the top of a view: search, filters, view toggles
 * and the primary action. Inputs stretch; buttons keep their size.
 */
export function ActionBar(props: {children: JSX.Element; class?: string}) {
  return <div class={`ds-actionbar ${props.class || ''}`}>{props.children}</div>;
}

/** Spacer for Row/ActionBar: pushes the following items to the end. */
export function Spacer() { return <span class="ds-spacer"/>; }

/** Scrolling body under a toolbar. `readable` caps line length for documents and forms. */
export function Content(props: {children: JSX.Element; width?: 'readable' | 'full'; flush?: boolean; class?: string}) {
  return <div class={`ds-content ${props.class || ''}`}>
    <div class={`ds-content-inner ds-content-inner--${props.width || 'full'} ${props.flush ? 'ds-content-inner--flush' : ''}`}>{props.children}</div>
  </div>;
}

/** Vertical rhythm. */
export function Stack(props: {children: JSX.Element; gap?: 1 | 2 | 3 | 4 | 5 | 6 | 8; class?: string}) {
  return <div class={`ds-stack ${props.class || ''}`} style={{gap: `var(--ds-space-${props.gap ?? 4})`}}>{props.children}</div>;
}

/** Horizontal group that wraps when space runs out. */
export function Row(props: {children: JSX.Element; gap?: 1 | 2 | 3 | 4; justify?: 'start' | 'between' | 'end'; class?: string}) {
  return <div class={`ds-row ds-row--${props.justify || 'start'} ${props.class || ''}`} style={{gap: `var(--ds-space-${props.gap ?? 2})`}}>{props.children}</div>;
}

/** A titled block of content, with optional actions on the heading line. */
export function Section(props: {title: JSX.Element; description?: JSX.Element; actions?: JSX.Element; children: JSX.Element}) {
  return <section class="ds-section">
    <div class="ds-section-heading"><div><h2>{props.title}</h2><Show when={props.description}><p>{props.description}</p></Show></div>{props.actions}</div>
    {props.children}
  </section>;
}

/** Inset list card. Put ListRows inside. */
export function ListGroup(props: {children: JSX.Element; label?: string}) {
  return <div class="ds-list" role="list" aria-label={props.label}>{props.children}</div>;
}

type ListRowProps = {title: JSX.Element; subtitle?: JSX.Element; leading?: JSX.Element; icon?: IconName; trailing?: JSX.Element; meta?: JSX.Element;
  selected?: boolean; onClick?: () => void; href?: string; chevron?: boolean};
/** One row of a list or settings group. A link with `href` (in-app routes work with HydraRouter), a button with `onClick`. */
export function ListRow(props: ListRowProps) {
  const body = () => <>
    <Show when={props.icon}><span class="ds-list-icon"><Icon name={props.icon!} size={16}/></span></Show>
    {props.leading}
    <span class="ds-list-text"><span class="ds-list-title">{props.title}</span><Show when={props.subtitle}><span class="ds-list-subtitle">{props.subtitle}</span></Show></span>
    <Show when={props.meta}><span class="ds-list-meta">{props.meta}</span></Show>
    {props.trailing}
    <Show when={props.chevron}><Icon name="chevron" size={14} class="ds-list-chevron"/></Show>
  </>;
  return <div role="listitem" class="ds-list-item">
    <Show when={props.href} fallback={<Show when={props.onClick} fallback={<div class="ds-list-row">{body()}</div>}>
      <button type="button" class="ds-list-row ds-list-row--action" aria-current={props.selected ? 'true' : undefined} onClick={() => props.onClick?.()}>{body()}</button>
    </Show>}>
      <a class="ds-list-row ds-list-row--action" href={props.href} aria-current={props.selected ? 'page' : undefined} onClick={() => props.onClick?.()}>{body()}</a>
    </Show>
  </div>;
}

/**
 * List + detail. Side by side when the view is at least 600px wide; below that
 * only one pane shows (`detail` when `showDetail`), and the detail gets a back button.
 */
export function SplitView(props: {list: JSX.Element; detail: JSX.Element; showDetail: boolean; onBack: () => void; backLabel?: string}) {
  return <div class="ds-split"><div class="ds-split-inner" data-pane={props.showDetail ? 'detail' : 'list'}>
    <div class="ds-split-list">{props.list}</div>
    <div class="ds-split-detail">
      <div class="ds-split-back"><button type="button" class="ds-button ds-button--ghost ds-button--sm" onClick={() => props.onBack()}><Icon name="back" size={14}/>{props.backLabel || 'Back'}</button></div>
      {props.detail}
    </div>
  </div></div>;
}

/** Responsive tiles; columns fit the available width. */
export function CardGrid(props: {children: JSX.Element; min?: number}) {
  return <div class="ds-grid" style={{'--ds-grid-min': `${props.min ?? 160}px`}}>{props.children}</div>;
}

/** Tile for CardGrid: optional media area, title, description and footer. */
export function Tile(props: {title: JSX.Element; description?: JSX.Element; media?: JSX.Element; footer?: JSX.Element; onClick?: () => void}) {
  const inner = () => <>
    <Show when={props.media}><div class="ds-tile-media">{props.media}</div></Show>
    <div class="ds-tile-body"><h3>{props.title}</h3><Show when={props.description}><p>{props.description}</p></Show></div>
    <Show when={props.footer}><div class="ds-tile-footer">{props.footer}</div></Show>
  </>;
  return <Show when={props.onClick} fallback={<div class="ds-tile">{inner()}</div>}>
    <button type="button" class="ds-tile ds-tile--action" onClick={() => props.onClick?.()}>{inner()}</button>
  </Show>;
}

/** Form page: a readable column of fields with an action bar pinned to the bottom. */
export function FormSheet(props: JSX.FormHTMLAttributes<HTMLFormElement> & {heading?: JSX.Element; description?: JSX.Element; footer: JSX.Element}) {
  const [local, rest] = splitProps(props, ['heading', 'description', 'footer', 'children', 'class']);
  return <form {...rest} class={`ds-form ${local.class || ''}`}>
    <div class="ds-form-body">
      <Show when={local.heading}><div class="ds-form-heading"><h2>{local.heading}</h2><Show when={local.description}><p>{local.description}</p></Show></div></Show>
      {local.children}
    </div>
    <div class="ds-form-footer">{local.footer}</div>
  </form>;
}

/** Fields side by side when there is room, stacked when compact. */
export function FieldRow(props: {children: JSX.Element}) {
  return <div class="ds-field-row">{props.children}</div>;
}

/** Inline message for errors, warnings and notes. */
export function Banner(props: {tone?: 'neutral' | 'success' | 'warning' | 'danger'; title?: JSX.Element; children?: JSX.Element; actions?: JSX.Element}) {
  const icon = (): IconName => props.tone === 'success' ? 'check' : props.tone === 'warning' || props.tone === 'danger' ? 'warning' : 'bell';
  return <div class={`ds-banner ds-banner--${props.tone || 'neutral'}`} role={props.tone === 'danger' ? 'alert' : 'status'}>
    <Icon name={icon()} size={16}/>
    <div><Show when={props.title}><strong>{props.title}</strong></Show><Show when={props.children}><p>{props.children}</p></Show></div>
    {props.actions}
  </div>;
}
