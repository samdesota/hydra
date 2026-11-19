# Kit solid-paper: SolidJS and Hydra's paper UI

Apps whose `app.json` has `"kit": "solid-paper"` (or no `kit`, which predates kits) use this guide.

## Framework

Build an ordinary SolidJS application in TypeScript/TSX. Build the UI with
`@hydra/app-kit/ui` and style it with `css()` from `@hydra/app-kit/css` (see
"UI kit" and "Styling" below) so apps look like Hydra, follow its
light/dark theme, and fit narrow sidebars and whiteboard cards. Start from the supplied
working starter rather than replacing its build/runtime setup. Solid components
run once; signals are accessor functions. Read signals inside JSX or reactive
computations, use `For`/`Show` for reactive lists/branches, and register cleanup
with `onCleanup`. Do not apply React hook or render-cycle assumptions to Solid.

The host supplies the compiler and core dependencies: SolidJS, `@solidjs/router`,
HyDB, HyApp, Zod, AppKit and Panda CSS. Always use those host versions; never
install `solid-js`, `@solidjs/router`, `@pandacss/*`, Tailwind or another CSS
framework (`@hydra/app-kit/css` is Panda). Do not start a dev server, launch
Hydra, or run Hydra repository/browser tests to build an app. Missing imports and
invalid API usage are reported by `apps_validate`. Apps run in dedicated Hydra
cards/tabs, without a localhost server. Use AppKit's gateway and asset APIs for
storage; the renderer has no cookies or `localStorage`.

## Routing

Give every distinct screen its own route with `@solidjs/router`, wrapped in
`HydraRouter` from `@hydra/app-kit/router`. Hydra saves the current route in the
app tab or whiteboard card URL (`hydra-app://<installation-id>/notes/42`). When
the user leaves and comes back, or restarts Hydra, the app reopens on that same
screen. Selections, open records, tabs and filters the user would expect to
return to belong in the path or query string. Signals do not survive the app
being closed. Transient UI state (hover, drafts, open menus) can stay in signals.

```tsx
import {Route, A, useParams, useNavigate, useSearchParams} from '@solidjs/router';
import {HydraRouter} from '@hydra/app-kit/router';

render(() => <HydraRouter root={Layout}>
  <Route path={['/', '/notes/:id']} component={Notes}/>
  <Route path="/files" component={Files}/>
  <Route path="*" component={NotFound}/>
</HydraRouter>, document.getElementById('root')!);
```

Use the ordinary Solid Router API inside it: `<A href="/notes/42">`, `useNavigate()`,
`useParams()` and `useSearchParams()`. Plain `<a href="/files">` links to the app's
own paths also navigate in-app; `http(s)` links still open browser tabs. Do not
use `Router` or `HashRouter`: the app document has no address bar, and those
routes would not be saved. Use one route definition with an array of paths when
a component must stay mounted while a parameter changes, as above. Handle
routes to records that no longer exist (deleted elsewhere) with a clear fallback.
A route is at most 2048 characters; keep large state in the database, not the URL.

## File responsibilities

Read these files before changing the app:

- `app.json`: stable app ID, display name, version and frontend/server entry points.
- `model.ts`: HyDB schema, queries, named reads, Zod inputs and shared command
  contracts. Keep Node-only imports and implementations out of this module.
- `server.ts`: `defineApp`, schema/migrations, command handlers, server
  function handlers, read/write policies and asset authorization. Reuse AppKit's
  exported `appPrincipal`.
- `main.tsx` and other components: Solid components and presentation. Keep server
  code out of the browser bundle. Compose `@hydra/app-kit/ui` components and
  layouts, and write app-specific styles with `css()` next to the markup.

## UI kit

Import components and layouts from `@hydra/app-kit/ui` (host-supplied, like
`solid-js`; importing it also loads its CSS). Apps usually run in a sidebar pane
or a whiteboard card, 320–800px wide, and only sometimes full screen. Design for
that: kit layouts respond to the app's own width with container queries
(compact < 480px, regular 480–719px, wide ≥ 720px), not the window width.

**Theme.** Hydra sets `data-theme="light|dark"` and the workspace hue
(`--ds-hue`) on the app's `<html>`, and updates them live. The tokens are the
same ones Hydra itself uses, so kit components match the browser. In app CSS,
use tokens, never fixed colours:

- Paper: `--ds-app-bg` (the sheet; the whole app background), `--ds-wash` and
  `--ds-wash-strong` (soft shading for shapes, hover and selection).
- Text: `--ds-text`, `--ds-text-secondary`, `--ds-text-muted`; accent
  `--ds-accent`, `--ds-accent-text`, `--ds-on-accent`, `--ds-accent-soft`;
  status `--ds-success|warning|danger` with `-soft` backgrounds.
- Layout: `--ds-edge` (the page's edge line), `--ds-inset` (12px text inset),
  spacing `--ds-space-1…12` (4px steps), radii `--ds-radius-sm|md|lg|xl`.
- Type: `--ds-font`, `--ds-serif` (display headings), `--ds-mono`,
  `--ds-text-xs|sm|md|lg`.

For canvas or chart code, read `document.documentElement.dataset.theme`.

**Design language: paper.** An app is one sheet of paper. There are no borders,
dividers or differently coloured regions; structure comes from whitespace,
type and soft washes:

- Never paint sidebars, headers, toolbars, footers or panes a different colour,
  and do not add rules between them. Hydra already frames the app.
- Shapes that need a surface (inputs, cards, stat tiles, selected or hovered
  rows, the current nav item) use a wash, not an outline or shadow.
- Alignment has two lines. Every shape with a background starts on the edge
  line (`--ds-edge` from the app side); text sits `--ds-inset` (12px) in, both
  inside shapes and for plain text such as section labels and row titles. Kit
  components already follow this; in custom CSS use `padding-inline:
  var(--ds-edge)` for regions and `var(--ds-inset)` for text inside shapes.
- Hierarchy: `.ds-title` and form/toolbar titles use the serif; `Section`
  titles are small tracked labels; body text stays sans.
- Tables are banded (a faint tint on alternate rows). Do not add borders.

**Hydra's title bar.** Hydra always shows the app's name and icon in a title bar
directly above the app (the tab toolbar or the whiteboard card header). Do not
repeat the app name or add an app-level header: start with the app's own
navigation or content. Rename the app with `apps_update`, not in the UI.

**Screen layouts.** Root every screen in `AppShell`, then:

- One page: `Content` (`width="readable"` for documents and forms), with an
  `ActionBar` on top for search, filters and the primary action.
- Search and filter fields in an `ActionBar` (above a table, list, grid or
  list pane) use `<Input variant="minimal">` and `<Select variant="minimal">`:
  no background, so the bar stays quiet. Keep the default `filled` variant for
  form fields.
- Several pages: `NavBar` + `Content`. Give `NavBar` items `href` routes so
  HydraRouter restores the page; put page-independent actions in its `actions`.
- List and detail: `SplitView` (side by side from 600px, otherwise one pane with
  a back button; drive `showDetail` from the route). Put search and New in an
  `ActionBar` at the top of the list pane.
- Inside a page: `Stack` for vertical flow, `Row` for a line of controls, `Box`
  for padding or a washed surface, `CardGrid` for responsive cells (see "Layout
  components").
- Records: `Table` (`fill` under an `ActionBar` for a full-height data view).
- Forms: `FormSheet` with `Field`s, `FieldRow` for side-by-side fields, and the
  actions in `footer` (pinned).
- Settings or grouped content: `Section` + `ListGroup` of `ListRow`s.
- Galleries: `CardGrid` of `Tile`s.
- Sub-screens (an opened record, an editor, a wizard step): `Toolbar` with
  `onBack` and that screen's own title, never the app name.

```tsx
import {AppShell, NavBar, ActionBar, Spacer, Content, Section, ListGroup, ListRow, Input, Button, Icon} from '@hydra/app-kit/ui';
<AppShell>
  <NavBar label="Pages" value={page()} items={[{value: 'active', label: 'Active', href: '/'}, {value: 'archive', label: 'Archive', href: '/archive'}]}/>
  <ActionBar><Input variant="minimal" leadingIcon="search" placeholder="Search projects" aria-label="Search projects"/>
    <Button variant="primary" size="sm"><Icon name="plus" size={14}/>New</Button></ActionBar>
  <Content><Section title="Active"><ListGroup>
    <For each={projects()}>{project => <ListRow href={`/projects/${project.id}`} title={project.name} subtitle={project.owner} chevron/>}</For>
  </ListGroup></Section></Content>
</AppShell>
```

**Catalog.** Props are typed; read the types in your editor or let
`apps_validate` report misuse.

| Export | Use |
| --- | --- |
| `AppShell`, `NavBar`, `ActionBar`, `Spacer`, `Content`, `Section`, `Toolbar` | Screen frame, page tabs (`actions`), screen controls, scrolling body; `Toolbar` only for sub-screens (`onBack`, `actions`) |
| `Box`, `Stack`, `Row`, `CardGrid` | Padding and spacing (see "Layout components") |
| `SplitView`, `CardGrid`, `Tile`, `FormSheet`, `FieldRow` | Responsive layouts |
| `ListGroup`, `ListRow` | Lists and settings rows (no frame or dividers; rows shade on hover/selection); rows take `href`, `onClick`, `icon`, `leading`, `trailing`, `meta`, `selected`, `chevron` |
| `Table`, `TableColumn` | Banded rows, sorting, selection, clickable rows, `density`, `fill`, `footer`, `empty`. Columns: `cell`, `sortValue`, `align`, `width`, `truncate`, `hideBelow: 480 \| 720`. Below 480px `narrow="scroll"` (first column pinned) or `"stack"` (rows become cards) |
| `Button`, `IconButton`, `Badge`, `Avatar`, `Icon` | `variant: primary \| secondary \| ghost \| danger`, `size: sm \| md \| lg`, badge `tone`; `IconName` lists icons |
| `Field`, `Input`, `Textarea`, `Select`, `Checkbox`, `Switch`, `Segmented` | Forms. `Field` passes `id`/aria props to its child function: `<Field label="Name">{field => <Input {...field}/>}</Field>`. `Input` and `Select` take `variant: filled \| minimal` (`filled`); `minimal` (no background) for search/filter fields in an `ActionBar` |
| `Banner`, `Toast`, `Dialog`, `EmptyState`, `Card`, `Divider`, `NavItem` | Feedback, overlays, empty/error states, surfaces |

Rules: follow the paper rules above; keep the default spacing (do not tighten
rows or margins); let layout components own spacing; prefer `ghost` buttons in toolbars and one
`primary` action per view; give icon-only controls a `label`; show loading,
empty and error states (`EmptyState`, `Banner tone="danger"`); avoid fixed
widths over 320px and horizontal page scrolling; check compact widths (a
whiteboard card starts narrow).

### Layout components

Spacing belongs to layout components, never to margins on their children. Pad
content with `Box`; put space between siblings with `Stack`, `Row` or `CardGrid`.
Kit components (`Content`, `Section`, `ListGroup`, `FormSheet`…) already carry
their own padding: do not add more around them. All spacing props take a
`Space`: a scale step `0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 12` (4px steps: 1 = 4px,
3 = 12px, 4 = 16px, 6 = 24px), `"edge"` (the paper edge line, 16px, 24px from
480px wide) or `"inset"` (12px text inset). Every layout takes `class` too.

| Component | Props (default) |
| --- | --- |
| `Box` | `padding` (none), `paddingInline` (= `padding`), `paddingBlock` (= `padding`), `surface: "none" \| "wash"` (`"none"`; `wash` adds the wash and a large radius) |
| `Stack` | `space` (4 = 16px), `align: "stretch" \| "start" \| "center" \| "end"` (`"stretch"`) |
| `Row` | `space` (2 = 8px), `align: "center" \| "start" \| "end" \| "baseline" \| "stretch"` (`"center"`), `justify: "start" \| "center" \| "between" \| "end"` (`"start"`), `wrap` (true) |
| `CardGrid` | `min` column width in px (160), `space` (5 between rows, 4 between columns) |

Typical spacing: 1–2 inside a control group, 3 between related items (a label and
its value, fields in a card), 4–5 between blocks, 6 between page sections.

```tsx
<Content><Stack space={6}>
  <Section title="Overview">
    <CardGrid min={140}><For each={stats()}>{stat =>
      <Box padding="inset" surface="wash"><Stack space={1}>
        <span class={styles.value}>{stat.value}</span><span class={styles.label}>{stat.label}</span>
      </Stack></Box>}</For></CardGrid>
  </Section>
  <Row justify="between"><Badge>Draft</Badge><Row space={1}><Button variant="ghost">Cancel</Button><Button variant="primary">Publish</Button></Row></Row>
</Stack></Content>
```

### Styling with `css()`

Write the app's own styles with Panda CSS from `@hydra/app-kit/css`, next to the
component that uses them. `css()` returns a class name; the build extracts the
CSS. Values are Hydra's tokens (written as strings), so styles follow the theme:

```tsx
import {css, cx, cva} from '@hydra/app-kit/css';
const styles = {
  value: css({fontFamily: 'serif', fontSize: 'xl', lineHeight: 'tight'}),
  label: css({fontSize: 'sm', color: 'text-muted', _hover: {color: 'text'}}),
  panel: css({display: 'flex', flexDirection: 'column', gap: '3', _regular: {flexDirection: 'row'}}),
};
// Merge styles that set the same property in one css() call; later values win.
const item = css.raw({paddingInline: 'inset', color: 'text-secondary'});  // a style object, not a class
<li class={css(item, selected() && {color: 'accent-text'})}>…</li>
// cx() only joins class names: use it for classes that set different properties.
<p class={cx(styles.label, styles.panel)}>…</p>
const tone = cva({base: {borderRadius: 'md', paddingInline: 'inset'}, variants: {tone: {plain: {}, accent: {bg: 'accent-soft', color: 'accent-text'}}}});
```

| Kind | Tokens |
| --- | --- |
| Spacing (padding, margin, gap, inset) | `'0'`–`'12'` (scale steps, as strings), `'edge'`, `'inset'`; margins also `'auto'` |
| Sizes (width, height, min/max) | spacing steps, `'full'`, `'min'`, `'max'`, `'fit'`, `'readable'` (680px), `'sidebar'` (320px), fractions such as `'1/2'` |
| Colours | `text`, `text-secondary`, `text-muted`, `accent`, `accent-text`, `accent-soft`, `on-accent`, `success`/`warning`/`danger` and `-soft`, `wash`, `wash-strong`, `app-bg`, `transparent`, `current` |
| Type | `fontSize`: `xs` 11px, `sm` 12px, `md` 13px, `lg` 15px, `xl` 20px, `2xl` 26px; `fontFamily`: `sans`, `serif`, `mono`; `fontWeight`: `normal`, `medium`, `semibold`; `lineHeight`: `tight`, `normal`, `relaxed`; `letterSpacing`: `tight`, `normal`, `wide` |
| Radii | `sm`, `md`, `lg`, `xl`, `full` |
| Conditions | `_hover`, `_focusVisible`, `_disabled`, `_placeholder`…; app width `_regular` (≥ 480px), `_wide` (≥ 720px); theme `_dark`, `_light` |

A value outside the tokens (`padding: '16px'`, `color: 'red'`) is a type error.
For a genuine one-off, wrap it in brackets: `minHeight: '[40vh]'`. `css()` styles
win over kit defaults and over layout props, so `<Box padding={4}
class={css({paddingTop: '6'})}>` gets 24px on top and 16px elsewhere, and a
`class` on a kit component adjusts its outer element. Use props first; a class
replaces responsive kit defaults too. To combine styles that set the same
property, merge them in one call, `css(base, active() && override)` (with
`css.raw()` for shared objects): `cx()` only joins class names, and when two
classes set the same property the result does not follow their order. Avoid inline `style` for spacing and colour. A separate
`.css` file is only for what `css()` cannot express (global or third-party markup).

Do and don't:

```tsx
// Don't: margins on children, raw values           // Do: the parent owns spacing, tokens only
<div style={{padding: '16px'}}>                      <Box padding={4}>
<h3 style={{'margin-bottom': '8px'}}>…</h3><p>…</p>  <Stack space={2}><h3>…</h3><p>…</p></Stack>
<div class="card" /* .card { padding: 14px } */>     <Box padding="inset" surface="wash">
<span style={{color: '#888', 'font-size': '12px'}}>  <span class={css({color: 'text-muted', fontSize: 'sm'})}>
<Content><div style={{padding: '24px'}}>…            <Content>…  {/* Content already pads */}
```

## Live data and streams in Solid

`createGatewayQuery(app.client, query)` from `@hydra/app-kit/solid` returns
`data()`, `loading()`, `error()` signals and `refetch()`; it manages its
subscription for the owning component. `createCommandDispatcher(app.client)`
tracks pending commands. `createFunctionStream()` gives `chunks()`, `result()`,
`error()` and `running()` signals; call `.start(app.stream(name, input))`.
