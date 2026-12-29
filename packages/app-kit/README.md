# App Kit

Apps run in **dedicated Hydra app tabs and whiteboard app cards**. There
is no localhost server, port, web URL, or browser-pane wrapper. App identity is
`hydra-app://<installation-id>`; Hydra manages opening, closing and persistence.

## App kits

An app kit is a "way of building" apps: a frontend framework, a starter, UI
components, a CSS pipeline and the guide the agent follows. All kits share the
host runtime (bootstrap, `connectApp`, `@hydra/app-kit/server`, routing in the
tab or card URL, theme sync), so they differ only in the frontend.

| Kit | Frontend | UI and styling |
| --- | --- | --- |
| `react-shadcn` (default) | React 19, `react-router` | the full shadcn/ui library (copied into the app, which owns it), Tailwind CSS v4 |
| `solid-paper` | SolidJS, `@solidjs/router` | `@hydra/app-kit/ui` (paper design), Panda CSS `css()` |

Each kit is a descriptor, `kits/<id>/kit.json`, read by `tools/kits.mjs`:

* `framework`: `solid` (Babel Solid preset) or `react` (esbuild automatic JSX);
  sets the JSX compiler, `jsxImportSource` and the framework's host packages.
* `starter` and `guide`: the files `apps_create` copies and the agent guide.
* `imports`: the `@hydra/app-kit/*` modules apps of this kit may import. Others
  fail the build with a message naming the kit.
* `hostPackages`: extra npm packages Hydra supplies (linked into the app's
  `node_modules`, reserved from `package.json`).
* `declarable`: host packages an app may still declare (component CLIs add
  them). Validation installs the lockfile, links Hydra's copy over it and warns.
* `registry`: optional component library folder (`components/…`, `hooks/…`)
  that `apps_add_components` copies into working copies (`tools/registry.mjs`),
  following the files' `@/components/ui/*` and `@/hooks/*` imports.
* `css`: `panda` (extract `css()` calls) or `tailwind` (compile app stylesheets
  that `@import "tailwindcss"`, scanning the app's source; `tools/tailwind.mjs`).
* `appPaths`: app-relative import prefixes such as `@/` (shadcn's convention).
* `instructions`: kit-specific agent instructions.

An app records its kit in `app.json` (`"kit": "react-shadcn"`); apps without one
predate kits and build as `solid-paper`. `buildApp`, `checkApp` (typecheck,
tests, host packages) and the CLI all read the app's kit. To add a kit, add a
descriptor, starter and guide under `kits/<id>/`; the worker build ships `kits/`
and fails if a kit's guide is missing.

The React kit's registry is the whole shadcn/ui library (61 components),
generated with the official CLI (`shadcn add --all`, new-york style) and
committed unchanged except `sonner.tsx`, which follows Hydra's `data-theme`
instead of `next-themes`. Every package it imports is a host package. Its
starter carries the 16 common components. The shadcn CLI also works in a working
copy for anything else; the Tailwind build rejects the `@custom-variant dark`
and `.dark` blocks it appends to `app.css` (`themeOverrides` in
`tools/tailwind.mjs`), since Hydra sets the theme. To refresh the registry, run
`shadcn add --all -y --overwrite` in a copy of the starter, copy
`components/ui` and `hooks` into `kits/react-shadcn/registry`, reapply the
sonner change, and update the host packages to the versions it installed.

The React kit's bindings are `@hydra/app-kit/react` (`useGatewayQuery`,
`useCommandDispatcher`, `useFunctionStream`) and `@hydra/app-kit/router`
(`HydraRouter` over react-router's `MemoryRouter`). Its theme,
`kits/react-shadcn/theme.css` (imported as `@hydra/app-kit/shadcn.css`),
derives shadcn's variables from Hydra's `--ds-*` tokens and maps `dark:` to
`data-theme`, so apps follow Hydra's theme and hue live.

## Build with an agent

Ask the agent to build an app on your whiteboard. The prompt lists an `apps`
toolset. The generic `load_toolset({name: "apps"})` tool saves that selection for
the conversation. Hydra lets the provider finish its internal turn, restarts the
runtime with the expanded tool catalog, resumes the same conversation, and
continues automatically. Codex and Claude use this same handoff; the open-model
adapter resumes its saved history with a new tool list. The user sees one task,
not the intermediate handoff reply.

Loading `apps` also injects guides into the resumed provider context:
AppKit's core guide (app kits, gateway usage, native editing and lifecycle
tools, with the list of kits), the guides of the kits this conversation's
working copies use, and the installed `@438d/hydb` package's `skills/hydb/SKILL.md` with all its
Markdown references. The HyDB text is read directly from the runtime dependency,
with its package version identified; no copied or separately versioned guide is
maintained. This works for Codex, Claude and the open-model adapter.

When upgrading HyDB, update/install the dependency, rebuild the worker, and
restart Hydra so its code and documentation use the same runtime version. The build checks the guide in the resulting runtime; a missing guide fails
the build. New turns reload the installed guide even for previously loaded
conversations. Packaging carries the dependency's guide with the dependency.
The upgrade regression check verifies that changing the package version and
guide changes the injected content without a documentation edit.

The agent creates or checks out a durable working copy, then uses native Codex
patches or Claude Read/Edit/Write. Hydra grants that directory through the same
automatic restart/resume mechanism. Editing and testing do not publish changes.

| Tool | Arguments | Purpose |
| --- | --- | --- |
| `load_toolset` | `{name: "apps"}` | Load the normal app tool definitions. |
| `apps_update` | `{installationId, name?, icon?}` | Rename an app, set an emoji or a local image, or clear its icon with null; preserve code and data. |
| `apps_list` | `{}` | List installations and this conversation’s working copies. |
| `apps_create` | `{app, name, kit?}` | Create starter source from an app kit (default `react-shadcn`) and grant native directory access. The result carries the kit's guide when the context does not have it yet. |
| `apps_add_components` | `{workspaceId, components?, overwrite?}` | Copy components (and the library files they import) from the app's kit registry; omit `components` to list them. |
| `apps_checkout` | `{installationId}` or `{workspaceId}` | Check out versioned source or resume a working copy. |
| `apps_status` | `{workspaceId}` | Report changed files, base revision, and validation freshness. |
| `apps_validate` | `{workspaceId}` | Freeze, typecheck, build, run app tests, and check fresh/upgrade startup. Needs approval. |
| `apps_preview` | `{workspaceId, validationId, operation?, input?, route?, width?, height?, theme?, target?, text?, key?}` | Render the candidate in Hydra’s hidden preview renderer (never shown; one stable preview per working copy): inspect, screenshot, click/type/press, or exercise its gateway, functions and streams. |
| `apps_logs` | `{installationId \| workspaceId, target?, level?, since?, limit?}` | Recent console output and errors of a live app or a working copy’s preview; `target` is `frontend`, `backend` or `all`. |
| `apps_eval` | `{installationId \| workspaceId, code, timeoutMs?, maxChars?, saveTo?}` | Runs JavaScript (an async body or one expression) against a live app's or preview's server with `db`, `hydb`, `tables`, `gateway`, `reads`, `call`, `assets`, `ai` and a captured `console` in scope; returns JSON, optionally saving the full result to an authorized folder. Agents ask before changing live data. Needs approval. |
| `apps_apply` | `{workspaceId, validationId}` | Publish the unchanged validated candidate against its expected base. Needs approval. |
| `apps_discard` | `{workspaceId}` | Remove the copy/preview and revoke access; keep the installation. |

Preview operations: `inspect` (default), `screenshot`, `click`, `type`, `press`, `fetch`,
`dispatch`, `call`, `stream`, `assets.list`, `assets.upload`, `assets.read`, `assets.remove`.

### Hidden preview renderer

Previews are never shown to the user or placed on a whiteboard. Each working copy
keeps one preview installation; `apps_validate` updates it in place (fresh
disposable data, or a fresh copy of live data for an upgrade), so open preview
views reload rather than being removed and re-added. The preview belongs to the
working copy (`previewId` on its record), not to a validation: a failed validation
keeps it and its logs for `apps_logs` and only drops the stale validation; a
first validation that never starts reports its startup output in the error.
`apps_discard` and `apps_apply` remove it. The browser renders
previews in a per-profile, windowless WebContents
(`chrome://webui-browser/app-preview-host`, native code in
`browser/overlay/.../hydra/app_preview_host.cc`, patch 0033). No separate Chrome
process is launched.

1. `apps_preview` calls `renderPreview(command)` on the app service, which queues
   the command and emits a `{previewHost: true}` app event.
2. The browser's agent-worker bridge creates the hidden renderer on that event;
   the page (`browser/ui/app-preview-host.tsx`) pulls commands with
   `previewHost.next`, renders the app with `AppFrame` at the requested size
   (one mounted view per preview, each with its own route, size, theme and UI
   state; inactive views are parked outside the capture area, up to four),
   waits for the app document to report a quiet DOM (`settled`), performs
   `click`/`type`/`press` over the private host port, and captures the surface
   natively (`hydraPreviewCapture`).
3. It posts `previewHost.result`; screenshots return to the agent as an image.

The renderer is released after 10 idle minutes. Without a current native build,
UI operations report that the renderer is unavailable while backend operations
still work.

### Logs

Installed apps run Hydra's current bootstrap (`src/bootstrap.ts`: the app
connection, agent actions and snapshots, console capture, links, forms and theme
sync), not the copy in their package, so these update with Hydra. The worker
build compiles it (`kit/bootstrap.js`), and the app service serves it to every
package that records the same contract (`runtime.json`, written by the build).
`src/contract.ts` defines exactly what app bundles may rely on. A package
published before versioning has no `runtime.json`; it gets contract 1 stamped on
first launch and an info line in its frontend log. Packages that record a
different contract keep running their own bootstrap.

`apps_logs` reads per-installation ring buffers (1000 entries) in the app service.
Backend entries come from the app's server code: console output (attributed by
async context to the app request that produced it), failed reads, commands and
functions, and startup or migration errors. Frontend entries come from the app
document's console and uncaught errors, batched over the app port
(`logs.report`); a live app reports only while a card or tab shows it.

App tests are `*.test.ts/js/mjs`
files run with a host-owned toolchain; arbitrary package scripts are not invoked.

Working copies default to `~/.hydra/app-workspaces/<profile>/<session>/<workspace>`,
outside the Hydra repository. Only those source directories are added to native
editing access. Frozen candidates and installation records stay in the profile.
Default managed sessions suppress ancestor project instructions; an explicitly
placed workspace AGENTS.md is supplied. Attached project folders keep their
existing instruction behavior.

Apply compares source hashes and installation revisions, backs up current live
data/assets before migration, commits only after startup succeeds, and recovers
an interrupted publication from a journal. It never promotes preview data.
Updates preserve app identity, live data, and existing cards. Workspaces survive
apply and host restarts. A legacy compiled-only installation needs its original
source before checkout. Backend modules and app tests remain trusted local code,
not OS-sandboxed workloads.

The illustrated [HTML plan and guide](overview.html#agent) contains the detailed
agent development workflow, tool contracts, recovery behavior, and next steps.

## Build and install

Requires this repository's dependencies and Node 24.11+. From the repository root:

```sh
node packages/app-kit/tools/cli.mjs kits
node packages/app-kit/tools/cli.mjs create [--kit solid-paper] .local/my-app
node packages/app-kit/tools/cli.mjs build .local/my-app
```

On a Hydra whiteboard, right-click and choose **New app**, enter the absolute path to the generated `.hydra`
directory, and select **Install app**. Open the installed app as a tab or, while
a whiteboard is selected, choose **Add to whiteboard**. The whiteboard context
menu's **New app** command opens the same picker. App cards support fullscreen.
Agents create app cards with `kind: "app"`, `content: "hydra-app://<installation-id>"`,
and geometry, optionally with an in-app route (`hydra-app://<id>/notes/42`).
Ordinary browser cards remain for websites.

Rebuild after editing, then select **Update** in the whiteboard’s **New app** picker and supply the bundle path.
An update preserves the installation ID and data, revokes existing app views,
backs up data, applies migrations before publication, and refreshes open views.
Installing the same bundle again creates an independent installation.

## Modules

An app whose `app.json` declares `contributes` (launcher rows, whiteboard
add-card items) is a **module**. Modules are installed from a registry folder,
local or in a public Git repository, in Settings › Modules, and can define an `uninstall` hook. See
[modules](../../modules/README.md) and the terminal module there.

## App authoring

Each kit's starter is the same notebook (notes, a server function and workspace
files): the `solid-paper` one with Solid and the app UI kit below, the
`react-shadcn` one with React and shadcn/ui.

* `app.json`: stable package identity, version, kit, frontend and server entries.
* `model.ts`: tables, named read registry and client command contracts.
* `server.ts`: `defineApp({schema, migrations, commands, reads, readPolicies,
  assets})`. Use the exported `appPrincipal` in your policies.
* `connectApp`: typed gateway client, `call(name, input)` for server functions,
  plus `assets.list/upload/read/remove`.
* `defineFunctions` (shared `model.ts`) and `implementFunctions` (`server.ts`):
  typed backend functions for third-party APIs, secrets and other work outside a
  database transaction. Handlers receive `{principal, gateway, assets}`.
* Streaming functions: a contract with a `chunk` schema and an async-generator
  handler. `app.stream(name, input)` returns an async iterable with `result`
  and `cancel()`. Handlers receive an abort `signal`.
* `ai.fetch` in function handlers: an OpenAI Chat Completions endpoint over the
  user's connected models, plus a keyless pass-through to OpenRouter's API for
  `@openrouter/sdk` (see below).
* `@hydra/app-kit/solid`: `createGatewayQuery`, `createCommandDispatcher` and
  `createFunctionStream`.
* `@hydra/app-kit/ui`: Hydra's app design system (see below).
* `@hydra/app-kit/router`: `HydraRouter`, a `@solidjs/router` `MemoryRouter` whose
  route is saved in the tab or card URL (`hydra-app://<installation-id>/<route>`).

### UI kit

`@hydra/app-kit/ui` (sources in `ui/`) is the app design system: components,
layouts and a table in the "paper" design language (one sheet, no borders or
dividers, whitespace and soft washes for structure, a two-line alignment
system), sized for sidebar panes and whiteboard cards. Layouts use container
queries on the app's width.

Layout components own spacing: `Box` (padding, optional wash surface),
`Stack`, `Row` and `CardGrid` (`space` between children). Every prop documents
its default in JSDoc and in the guide.

`@hydra/app-kit/css` is [Panda CSS](https://panda-css.com) configured with
Hydra's tokens (`ui/css/panda.config.mjs`, `strictTokens` on). Apps call
`css()` next to their markup; `buildApp` extracts the used styles from the
app's source (`tools/css.mjs`) and appends them to `main.css`. Kit styles sit in
the `ds` cascade layer, below Panda's layers, so app styles override kit
defaults. The typed helpers in `ui/css/styled-system` are generated and
committed: after editing the config run `npm run css:codegen
--workspace=@hydra/app-kit` (a test fails when they are stale).

Tokens and icons are shared with the browser shell: `ui/foundation/tokens.css`
and `ui/foundation/icons.tsx` are the single source, and
`packages/browser/ui/design-system` imports them. Components stay separate:
the shell's are dense browser chrome; the kit's are what agent-built apps
depend on and must not change with shell refactors. `paper.css` layers the
paper look over the base components.

`AppFrame` sends the shell's resolved theme and workspace hue with the connect
message and again when they change; the bootstrap sets `data-theme` and
`--ds-hue` on the app document, so the kit (and app CSS using `--ds-*` tokens)
follows Hydra live.

Review it in the sandbox: `npm run design --workspace=@hydra/app-kit`
(http://127.0.0.1:4317/) renders every component and layout at 360–800px in
both themes, framed by a mock Hydra title bar. `node
packages/app-kit/tools/design-screenshots.mjs` (after `npm run design:build`)
captures it in headless Hydra and checks split view, nav bar, table, search
field and alignment behaviour.

### Routing

Apps use the ordinary `@solidjs/router` API (`Route`, `A`, `useNavigate`,
`useParams`, `useSearchParams`) inside `HydraRouter`. The host passes the saved
route in when the app opens; the app reports each route change over its
MessagePort; the host validates it as a bounded relative path and stores it in the
tab URL or card content (debounced, flushed when the view closes). Leaving and
returning to a tab or whiteboard, or restarting Hydra, reopens the same screen.
Host-initiated URL changes, such as an agent editing a card's URL, navigate the
running app without reloading it. App documents have an opaque, non-http origin,
so the bootstrap turns clicks on links to the app's own paths into route changes;
`http(s)` links still open browser tabs. `@solidjs/router` is host-supplied like
`solid-js`; apps must not install their own copy.

HyDB queries and commands always execute through a HyApp gateway in the
browser-owned worker. The host supplies `{appId, installationId, userId: 'local'}`.
The renderer cannot choose its principal, installation or database. Live queries use gateway subscriptions. Changes notify the shell over a private
event pipe and reach the app through its MessagePort, without polling.
Unsubscribing, closing a view, or updating an app releases its subscriptions.

Migrations use HyDB's ordered `defineMigration`, `ddl` and `data` APIs. The starter
includes a title-only-to-note-body migration with backfill. Do not rewrite
published migrations. Failed updates restore the pre-migration data and keep
the previous code revision; recovery journals cover interrupted publication.

## Streaming and AI models

A `stream` operation starts the function and returns at once, so a long
generation never holds the worker's serialized request pipe. The host buffers
validated chunks per view and uses the live-query path: it notifies the shell
over the event pipe, and the shell reads the batch accumulated since the last
read (`subscription.read`) and posts it to the app's port. The final batch
carries the result or error. Unsubscribing, closing the view, updating the app
or shutdown aborts the handler's signal. Limits (`streamLimits` in
`server/service.ts`): 8 running streams per view, 4 MiB of unread output, and
15 minutes per stream.

Function handlers get `ai.fetch`, supplied by the agent worker
(`packages/agents/server/model-client.mjs`). It implements
`POST /v1/chat/completions` (streaming and not) and `GET /v1/models` in-process;
there is no network listener. Model ids are `default` (Settings › Models ›
Default app model) or `<provider>/<model>` for any connected model. Gemini and
OpenRouter requests pass through with the stored API key; Claude requests use
the existing sign-in through the Agent SDK and are translated to the same
response format. Unsupported request fields fail with 400. Hosts without a
model client answer 503. The guide shows agents how to use the `openai` package.

`ai.fetch` also forwards requests for `https://openrouter.ai/api/v1/…` and
`/api/alpha/…` (Decisions, extractions) to OpenRouter unchanged, streaming
included, so apps can use `@openrouter/sdk` with
`httpClient: new HTTPClient({fetcher: ai.fetch})`. The worker drops the app's
`Authorization`, cookie and similar headers and adds the stored key. Account
endpoints that could create, reveal or manage keys, billing or the organization
(`keys`, `key`, `auth`, `oauth`, `credits`, `activity`, `analytics`,
`organization`, `workspaces`, `guardrails`, `byok`, `vault` and similar) answer
403, presets are read-only, and encoded separators in paths answer 400. Without an
OpenRouter key the answer is 401 (not 5xx, which the SDK would retry).

## Isolation and storage

Hydra's shell loads app code into an opaque-origin sandbox with scripts enabled.
Its own `chrome-untrusted://hydra-app` document has an ordinary web network
policy: `fetch`, WebSockets, images, media, fonts and stylesheets may use `http(s)`,
subject to CORS, without cookies or storage. Scripts stay inline-only; app code
arrives through the host. Whiteboard code cards keep their offline policy. It reuses the existing `chrome-untrusted`
isolated-document loader; app tabs and cards are distinct saved types and never
create website webviews. A private MessagePort connects each renderer to a
host-held capability. The capability token never enters app code. The host binds
it to one installation and only forwards named gateway and asset operations.
Closing a view or updating an app revokes it. Renderers cannot enumerate or
install apps, call agent APIs, access the parent DOM, or open database files.

Forms stay inside the app: the bootstrap dispatches validated `submit` events
for submit buttons, Enter, and `requestSubmit()` so Solid `onSubmit` handlers
work without enabling native form navigation. Links never navigate the app
document: the bootstrap sends `http(s)` link clicks and `window.open` to the host,
which re-validates the URL and opens a browser tab. Native downloads are not an
app capability.

Trackpad pinches arrive as `wheel` events with `ctrlKey` set. The bootstrap cancels
their default so they never zoom the browser shell, but still delivers them: a
canvas app handles them to zoom its own content, and must not skip events whose
`defaultPrevented` is already true.

The native browser communicates with its worker over its existing private pipe.
Large bundles and files use bounded chunked transfers. Nothing listens on a TCP
port. The client exposes a transport-neutral `AppConnection` boundary for future
authenticated remote hosting; network serving is not implemented.

App **server modules are trusted local code**, executing with the user's OS
permissions. Install only packages you trust. Renderer isolation does not sandbox
server code. Installing arbitrary untrusted server modules is out of scope.

### Consent to run code

App code is installed, updated or run only after a decision that it may run with
the user's permissions:

- **Apps panel and Settings › Modules** show a confirmation. The app service and
  module routes reject an install, update or automatic-update opt-in without
  `consent: true`, which only that confirmation sends.
- **Agents, Ask me mode** (and open models): `apps_apply` waits for the user on every
  publish. `apps_validate` and `apps_eval` also execute app code, so they ask once per
  app in each conversation, remembered in memory only. The working copy and base
  revision are rechecked after the answer.
- **Agents, Automatic review mode**: every call to those three tools goes to the
  provider's reviewer instead, and Hydra does not ask as well. The user sees a prompt
  only when the reviewer cannot decide or is unavailable. The tools are marked with
  `_meta['hydra/review']`; see `agents/adapters/reviewed-tools.mjs`.
- **Automatic module updates** are off until approved per module. Changing the
  registry turns them off again.

Consent is not isolation: approved code still shares the agent worker's process.

Installs copy built code and versioned source into `<profile>/Agents/apps/packages/<revision>`.
Registry records store stable installation IDs; data is separate under
`instances/<installation-id>/db` and `assets`. The database is HyDB's LMDB engine
in `db/lmdb` with a 500-commit history window, collected every ten minutes. A
legacy `db/hydb.data` is migrated (with the app's migrations) on first open and
kept for rollback. The worker links its installed Node
dependencies into each package.
package requires compatible Hydra/HyApp/HyDB versions; authentication, remote
hosting and multi-user permission management remain future work.

Files have UUIDs, names, MIME types, byte counts and SHA-256 digests. Names never
become filesystem paths. Upload publication is atomic; reads verify integrity.
Default limits are 20 MiB per file and 100 MiB per installation. Every operation
runs the required `assets.authorize(principal, action, asset?)` callback; listing
also filters unreadable files. Asset operations and database commands are
separate transactions, so apps manage attachment references and orphan cleanup.
The starter lets you inspect uploaded text files. Use `FileReader` data URLs for
image previews of stored files.

A clean worker shutdown releases installation locks. After a crash, confirm the
PID in `host.lock` is no longer running before removing that lock. No host lock
is automatically stolen.

## npm packages

Apps declare npm packages in their own `package.json` and `package-lock.json`,
which are versioned with the source; `node_modules` never is. Agents run
`npm install` in the working copy (the starter's `.npmrc` disables install
scripts there). Validation runs `npm ci --ignore-scripts` in the frozen copy
with Hydra's Node and npm (packaged runtimes ship npm beside Node), links host
packages (`solid-js`, `@solidjs/router`, `zod`, `@438d/*`) into `node_modules`, and rejects apps that
declare them.

Frontend and server code bundle their packages. A server-imported package that
has native code (`.node` files, `binding.gyp`) or install scripts, or depends on
one, stays external: validation runs only those install scripts (`npm rebuild`),
including for native packages that tests import. The build copies the external
packages and their dependencies into the bundle with a `native.json` record of
the Node ABI, platform and architecture. Installation copies them into the
revision and needs no npm or network; if Hydra's Node ABI later changes, the
packages are rebuilt on first open, or the app asks to be validated again.
Older versions of Hydra quarantined every file their processes created on macOS, and
Gatekeeper refuses ad-hoc signed addons such as sharp's while they are marked, so Hydra
clears `com.apple.quarantine` from npm package trees it installs, builds, copies or rebuilds (and from the working
copy's `node_modules` on validation). Development-only packages the server never imports are not installed. Native
packages imported by frontend code fail validation.

## Checks

```sh
npm run typecheck
npm test --workspace=@hydra/app-kit
HYDRA_TEST_BINARY=/path/to/Chromium npm run test:browser --workspace=@hydra/app-kit
```

The browser check builds this worktree's app and shell, opens an isolated
headless Hydra profile, and saves screenshots in `.logs/app-kit-*`.
