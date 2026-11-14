# Hydra AppKit: framework and development guide

## Framework choices

Build an ordinary SolidJS application in TypeScript/TSX. Build the UI with
`@hydra/app-kit/ui` and style it with `css()` from `@hydra/app-kit/css` (see
"UI kit" and "Styling" below) so apps look like Hydra, follow its
light/dark theme, and fit narrow sidebars and whiteboard cards. Start from the supplied
working starter rather than replacing its build/runtime setup. Solid components
run once; signals are accessor functions. Read signals inside JSX or reactive
computations, use `For`/`Show` for reactive lists/branches, and register cleanup
with `onCleanup`. Do not apply React hook or render-cycle assumptions to Solid.

The host supplies the compiler and core dependencies: SolidJS, `@solidjs/router`,
HyDB, HyApp, Zod, AppKit and Panda CSS. Always use those host versions. Do not start a dev server, launch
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

## npm packages

Apps may use other npm packages in frontend and server code. Run
`npm install <package>` (or `npm uninstall <package>`) in the working copy, as in
any project; use `--save-dev` for test-only packages. Keep both `package.json`
and `package-lock.json`: they are part of the app source and are published,
checked out and updated with it. Prefer packages that ship TypeScript types.
If `npm` is not on your PATH, use the command returned by `apps_create` or
`apps_checkout`. Network access may need approval in sandboxed sessions.

- Never install `solid-js`, `@solidjs/router`, `zod`, `@438d/hydb`, `@438d/hyapp` or `@hydra/app-kit`;
  validation rejects them because a second copy breaks the app. Do not install
  `@pandacss/*`, Tailwind or another CSS framework: `@hydra/app-kit/css` is Panda.
- On macOS, Hydra marks files its processes create as quarantined, and Gatekeeper
  blocks native addons (such as sharp's `.node` files) that npm installed in the
  working copy. `apps_validate` clears this flag. Before running code that loads
  a native package yourself, run `xattr -dr com.apple.quarantine node_modules`.
- `node_modules` is never part of the source. The starter's `.npmrc` disables
  install scripts in the working copy, which is enough for types and editing.
- `apps_validate` runs `npm ci` from the lockfile with scripts disabled, so a
  lockfile out of sync with `package.json` fails: run `npm install` again.
- Packages are bundled into the app. Hydra detects server packages with native
  code or install scripts (for example `sharp` or `better-sqlite3`), runs only
  their install scripts and installs them with the app. Native packages cannot be
  imported by frontend code. The validation result lists them under
  `checks.dependencies.native`, with warnings for `devDependencies` the server
  imports at runtime (move those to `dependencies`).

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

## Gateway access in AppKit

HyDB's attached guide describes its general database API. In an AppKit app,
Hydra owns opening and closing the database, storage, migrations and gateway.
Do not create a second database in the frontend or open storage in server.ts.
Export a definition through `defineApp` and let the host manage its lifecycle.
Use the existing starter's contracts and policy patterns as executable examples.

The frontend connects once with `connectApp({commands, reads})` from
`@hydra/app-kit`. Use `createGatewayQuery(app.client, query)` from
`@hydra/app-kit/solid` for live queries; the query must be registered in `reads`.
Dispatch validated named commands through `app.client.dispatch(name, input)`.
Reads and writes go through a principal-bound HyApp gateway. Do not substitute
raw database reads or direct storage writes for user-facing access. Show loading,
empty, pending and error states; do not poll for changes. The Solid query helper
manages its subscription lifetime; clean up other resources you create.

The host supplies `{appId, installationId, userId: 'local'}`. Reuse the same
`appPrincipal` schema instance for policies and command factories. Keep permission
checks on the server. Do not hardcode credentials or let frontend input choose
its principal. The local identity is not a hosted authentication system.

Use `app.assets.list()`, `upload(file)`, `read(id)` and `remove(id)` for files.
The server's `assets.authorize` governs access. Store returned asset IDs, not
local paths. Asset operations and database mutations are separate transactions;
handle reference cleanup and failure explicitly.

## Network access and backend functions

The renderer behaves like an ordinary sandboxed web page with an opaque origin.
`fetch`, images, media, fonts and stylesheets may load from `https:` URLs, but
only from services that allow cross-origin requests (CORS), and requests carry
no cookies. Script files cannot be loaded from the network; bundle code instead.

Make third-party API requests in the backend, not the renderer. Use a server
function for anything that needs credentials or API keys, services without CORS,
Node APIs, slow or multi-step work, or network calls before a database write.
Never put secrets in frontend code. Declare a shared contract in `model.ts`:

```ts
export const functions = defineFunctions({ // from '@hydra/app-kit'
  lookup: {input: z.object({query: z.string()}), output: z.object({title: z.string()})},
});
```

Implement it in `server.ts` with `functions: implementFunctions(functions, {...})`
from `@hydra/app-kit/server`. Each handler receives `({principal, gateway, assets, signal, ai}, input)`.
`gateway.fetch(query)` and `gateway.dispatch(command, input)` apply the app's
policies; `assets` reads and stores this installation's files. Handlers run
outside database transactions, so do network work first, then dispatch a command.
Call it from the frontend with `connectApp({commands, reads, functions})` and
`await app.call('lookup', {query})`. Inputs and declared outputs are validated
on the server. Calls time out after about 30 seconds. Commands remain the only
way to write data atomically; do not make network requests inside commands.

### Streaming functions

Give a contract a `chunk` schema to stream results while the work continues
(long generations, progress, partial results). Implement it as an async
generator: `yield` chunks, optionally `return` the declared `output`.

```ts
// model.ts
export const functions = defineFunctions({
  summarize: {input: z.object({text: z.string()}), chunk: z.string(), output: z.object({words: z.number()})},
});
// server.ts
async *summarize({signal}, {text}) {
  for (const word of text.split(' ')) {signal.throwIfAborted(); yield word;}
  return {words: text.split(' ').length};
},
```

In the frontend, `const run = app.stream('summarize', {text})` returns an async
iterable (`for await (const chunk of run)`) with `run.result` and `run.cancel()`.
Breaking out of the loop, `cancel()`, closing the view or updating the app aborts
the handler's `signal`; pass it to `fetch` and other cancellable work. In Solid,
`createFunctionStream()` from `@hydra/app-kit/solid` gives `chunks()`, `result()`,
`error()` and `running()` signals; call `.start(app.stream(...))`. Streams return
at once and have no 30-second limit (they stop after 15 minutes). Each view runs
at most 8; output the app is not reading is capped. Chunks are validated.
Use `call` for quick request/response functions.

### AI models

Server functions can use the AI models the user connected in Hydra (Claude,
Google Gemini, OpenRouter) through `ai.fetch`, an OpenAI Chat Completions
endpoint. Credentials never reach the app. Use the `openai` npm package
(`npm install openai` in the working copy) and stream into a streaming function:

```ts
import OpenAI from 'openai';
async *ask({ai, signal}, {question}) {
  const openai = new OpenAI({baseURL: 'https://hydra.invalid/v1', apiKey: 'unused', fetch: ai.fetch});
  const stream = await openai.chat.completions.create({model: 'default', stream: true,
    messages: [{role: 'system', content: 'Answer briefly.'}, {role: 'user', content: question}]}, {signal});
  for await (const part of stream) {const text = part.choices[0]?.delta?.content; if (text) yield text;}
},
```

Use `model: "default"` (the user's Apps model, chosen in Settings › Models)
unless the user asks for a specific model; `openai.models.list()` returns the
connected ids, such as `anthropic/haiku` or `openrouter/<vendor>/<model>`.
Supported fields: `messages` (system, developer, user and assistant with text
content), `stream`, `stream_options`, `max_tokens`/`max_completion_tokens`,
`temperature`, `top_p`, `stop`, `seed`, penalties and `response_format`
(`json_object`, `json_schema`). Tools, images and other fields are rejected with
a 400 error. Claude ignores sampling and stop fields and follows `response_format`
by instruction, so validate JSON output. Requests use the user's provider
accounts and may be billed: call models only for actions the user starts, never
in loops or on every render. Other OpenAI-compatible clients (for example the AI
SDK's `@ai-sdk/openai-compatible`) also work with `fetch: ai.fetch`.

When the user has connected OpenRouter, `ai.fetch` also passes requests for
OpenRouter's own API (`https://openrouter.ai/api/...`) through with their key, so
the official `@openrouter/sdk` works for everything OpenRouter offers apps:
chat, responses, embeddings, images and the Decisions API. Install it with
`npm install @openrouter/sdk` and give it `ai.fetch` as its fetcher; never ask
for or store an API key:

```ts
import {OpenRouter, HTTPClient} from '@openrouter/sdk';
async triage({ai, signal}, {ticket}) {
  const openRouter = new OpenRouter({apiKey: 'unused', httpClient: new HTTPClient({fetcher: ai.fetch})});
  const result = await openRouter.alpha.decisions.create({decisionsRequest: {
    model: 'typesafe/jev-1.13', state: {ticket},
    questions: {is_bug: {type: 'noul', instructions: 'Is the customer reporting a software defect?',
      criteria: {true: 'A defect in the product', false: 'A question or request'}}},
  }}, {signal});
  return result.answers.is_bug;
},
```

Model ids here are OpenRouter's own (`vendor/model`, without the `openrouter/`
prefix). List Decisions models with
`openRouter.models.list({outputModalities: 'decisions'})` rather than hard-coding
them. Account endpoints (API keys, credits, activity, organization, workspaces,
guardrails) answer 403 and presets are read-only. If OpenRouter is not
connected, requests fail with 401: tell the user to connect it in Settings ›
Models. The same billing rule applies: call models only for actions the user starts.

Links work normally: clicking an `http(s)` link or calling `window.open(url)`
opens it in a new Hydra browser tab. The app itself never navigates away.

## Development tools and clean changes

1. `apps_list` finds existing installations and this conversation's unfinished
   working copies. For a new app use `apps_create({app, name})`; for an existing
   installation use `apps_checkout({installationId})`. Resume an existing copy
   with `apps_checkout({workspaceId})`. Creation already returns a working copy:
   it does not require a separate checkout or install.
2. When a tool returns `restartRequired`, end the internal provider turn. Hydra
   resumes the same conversation automatically with the new tools or directory
   access. Do not ask the user to continue or invent another tool namespace.
3. Edit only the returned source directory with native file tools: Codex patches
   or Claude Read/Edit/Write. AppKit has no apps_read/apps_write wrappers. Keep
   patches focused; preserve unrelated behavior and the stable app ID.
4. `apps_status({workspaceId})` reports changed files and whether the base and
   validation are current. Read the changed code before publishing.
5. `apps_validate({workspaceId})` freezes source, typechecks, builds, runs discovered
   `*.test.ts/js/mjs` tests, checks fresh startup and, for upgrades, migrates a
   consistent copy of the existing database/assets. It returns a validation ID.
   Tests must leave source unchanged. Fix diagnostics in the working copy and
   validate again. No tests means none were run, not proof of behavior.
6. `apps_preview({workspaceId, validationId})` renders the candidate in Hydra's
   hidden preview renderer. The user never sees it and it is not placed on the
   whiteboard; each working copy keeps one preview that every validation updates
   in place (with fresh disposable data). Its route, size, theme and UI state (an
   open dialog, typed text) persist between calls, even while other previews run,
   until `reset: true`, a new validation reloads it, or a long idle period frees
   the renderer. If `apps_validate` fails, the preview stays so `apps_logs` can show
   the failure, but `apps_preview` needs a passing validation again.
   - `inspect` (default) returns the visible text, controls and UI errors.
   - `screenshot` returns a PNG of the app. **Look at screenshots** to check layout,
     spacing, clipping and both themes before publishing; pass `width`/`height`
     (starts at 900 × 760 and keeps the last size; try a narrow 360 too), `route` and `theme`.
   - `click` (`target`), `type` (`target`, `text`, `submit?`) and `press` (`key`)
     drive the running preview. `target` is a CSS selector or the control's visible
     text or label. Add `screenshot: true` to capture the result. `reset: true`
     reopens the app from scratch.
   - `fetch`, `dispatch`, `call` (`{name, input}` for server functions), `stream`
     (`{name, input}` for streaming functions; returns all chunks and the result)
     and the `assets.*` APIs exercise the backend with `input`.
   Preview writes never affect live data. Report what you verified visually; text
   reports alone are not visual verification.
   `apps_logs({workspaceId})` returns the preview's console output and errors;
   `apps_logs({installationId})` returns a live app's. Filter with `target`:
   `backend` (server code console, failed commands/functions, startup and
   migration errors), `frontend` (the app document's console and uncaught
   errors; a live app reports these only while a card or tab shows it) or `all`.
   Pass the returned `next` as `since` to read only new entries.
7. `apps_apply({workspaceId, validationId})` publishes the exact validated source,
   only if the source and installed base still match. Any edit needs revalidation.
   A stale base needs a fresh checkout, deliberate patch reconciliation and new
   validation; never force-overwrite another revision. Applying preserves current
   live data and installation/card identity. The host backs up data before live
   migration and restores it if publication fails.
8. `apps_discard({workspaceId})` removes working source and previews, not the live
   app. Working copies otherwise survive apply, later turns and host restarts.

Append ordered migrations for persistent schema changes. Do not rewrite published
migration history or reset user data to make a change pass. Test both fresh and
upgrade behavior; use two principals for authorization tests. Installed app cards
on different whiteboards share the same installation's database and assets.

Server modules and app tests currently run as trusted local Node code. Disposable
data and renderer isolation do not provide an OS sandbox for backend code.

## App name and icon

After installation, use `apps_update({installationId, name?, icon?})` to change
the name or icon everywhere that installation appears. This applies immediately
without rebuilding code or restarting app views. Code updates preserve these settings.
An emoji uses `icon: {type: "emoji", value: "🌱"}`. An image uses
`icon: {type: "image", imageFile: "/absolute/path/to/icon.png"}`; create or
place it in an authorized working folder (including your app working copy).
PNG, JPEG, WebP, GIF and AVIF are supported, up to 2 MiB. Hydra normalizes
images to a small PNG and stores them locally; remote image URLs are not accepted.
Use `icon: null` to restore the default icon. The user can also choose
**Manage app** in an app tab or on a whiteboard card.
