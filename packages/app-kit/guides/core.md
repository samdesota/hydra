# Hydra AppKit: framework and development guide

## Framework choices

Build an ordinary SolidJS application in TypeScript/TSX with CSS. Build the UI
with `@hydra/app-kit/ui` (see "UI kit" below) so apps look like Hydra, follow its
light/dark theme, and fit narrow sidebars and whiteboard cards. Start from the supplied
working starter rather than replacing its build/runtime setup. Solid components
run once; signals are accessor functions. Read signals inside JSX or reactive
computations, use `For`/`Show` for reactive lists/branches, and register cleanup
with `onCleanup`. Do not apply React hook or render-cycle assumptions to Solid.

The host supplies the compiler and core dependencies: SolidJS, `@solidjs/router`,
HyDB, HyApp, Zod and AppKit. Always use those host versions. Do not start a dev server, launch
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
  validation rejects them because a second copy breaks the app.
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
- `main.tsx` and styles: Solid components and presentation. Keep server code out
  of the browser bundle. Compose `@hydra/app-kit/ui` components and layouts; keep
  `style.css` for app-specific styling built on the kit's `--ds-*` tokens.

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
- Several pages: `NavBar` + `Content`. Give `NavBar` items `href` routes so
  HydraRouter restores the page; put page-independent actions in its `actions`.
- List and detail: `SplitView` (side by side from 600px, otherwise one pane with
  a back button; drive `showDetail` from the route). Put search and New in an
  `ActionBar` at the top of the list pane.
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
  <ActionBar><Input leadingIcon="search" placeholder="Search projects" aria-label="Search projects"/>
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
| `AppShell`, `NavBar`, `ActionBar`, `Spacer`, `Content`, `Stack`, `Row`, `Section`, `Toolbar` | Screen frame, page tabs (`actions`), screen controls, scrolling body, spacing; `Toolbar` only for sub-screens (`onBack`, `actions`) |
| `SplitView`, `CardGrid`, `Tile`, `FormSheet`, `FieldRow` | Responsive layouts |
| `ListGroup`, `ListRow` | Lists and settings rows (no frame or dividers; rows shade on hover/selection); rows take `href`, `onClick`, `icon`, `leading`, `trailing`, `meta`, `selected`, `chevron` |
| `Table`, `TableColumn` | Banded rows, sorting, selection, clickable rows, `density`, `fill`, `footer`, `empty`. Columns: `cell`, `sortValue`, `align`, `width`, `truncate`, `hideBelow: 480 \| 720`. Below 480px `narrow="scroll"` (first column pinned) or `"stack"` (rows become cards) |
| `Button`, `IconButton`, `Badge`, `Avatar`, `Icon` | `variant: primary \| secondary \| ghost \| danger`, `size: sm \| md \| lg`, badge `tone`; `IconName` lists icons |
| `Field`, `Input`, `Textarea`, `Select`, `Checkbox`, `Switch`, `Segmented` | Forms. `Field` passes `id`/aria props to its child function: `<Field label="Name">{field => <Input {...field}/>}</Field>` |
| `Banner`, `Toast`, `Dialog`, `EmptyState`, `Card`, `Divider`, `NavItem` | Feedback, overlays, empty/error states, surfaces |

Rules: follow the paper rules above; keep the default spacing (do not tighten
rows or margins); prefer `ghost` buttons in toolbars and one
`primary` action per view; give icon-only controls a `label`; show loading,
empty and error states (`EmptyState`, `Banner tone="danger"`); avoid fixed
widths over 320px and horizontal page scrolling; check compact widths (a
whiteboard card starts narrow).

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
6. `apps_preview({workspaceId, validationId})` exposes a disposable app view and
   visible UI diagnostics. Its `operation` can also exercise `fetch`, `dispatch`,
   `call` (`{name, input}` for server functions), `stream` (`{name, input}` for
   streaming functions; returns all chunks and the result) and the `assets.*` APIs with `input`. Preview writes never affect live data.
   Do not claim visual verification when no preview is visible; these diagnostics
   are not screenshots or a complete interaction test.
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
