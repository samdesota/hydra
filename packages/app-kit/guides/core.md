# Hydra AppKit: framework and development guide

## App kits

An app kit is a way of building Hydra apps: a frontend framework, a UI component
library, a CSS pipeline and a starter. Every kit uses the same host runtime
(gateway, server definition, functions, assets, routing in the tab or card URL,
theme sync), so everything in this core guide applies to all of them.

`apps_create({app, name, kit})` copies the kit's starter and records the kit in
`app.json` (`"kit": "<id>"`). The kit's guide then follows in this context (or
in the `apps_create`/`apps_checkout` result). Choose the kit when creating an app:
the one the user asks for, otherwise the default. Do not change an existing
app's kit; build within it. The kits this Hydra provides are listed below.

## File responsibilities

Read these files before changing the app:

- `app.json`: stable app ID, display name, version, kit and frontend/server entry points.
- `model.ts`: HyDB schema, queries, named reads, Zod inputs and shared command
  and function contracts. Keep Node-only imports and implementations out of it.
- `server.ts`: `defineApp`, schema/migrations, command handlers, server
  function handlers, read/write policies and asset authorization. Reuse AppKit's
  exported `appPrincipal`.
- `main.tsx` and other components: the kit's framework and UI. Keep server code
  out of the browser bundle.

## npm packages

Apps may use other npm packages in frontend and server code. Run
`npm install <package>` (or `npm uninstall <package>`) in the working copy, as in
any project; use `--save-dev` for test-only packages. Keep both `package.json`
and `package-lock.json`: they are part of the app source and are published,
checked out and updated with it. Prefer packages that ship TypeScript types.
If `npm` is not on your PATH, use the command returned by `apps_create` or
`apps_checkout`. Network access may need approval in sandboxed sessions.

- Never install `zod`, `@438d/hydb`, `@438d/hyapp`, `@hydra/app-kit` or the
  packages your kit's guide lists as host-supplied (its framework, router and
  UI libraries); validation rejects them because a second copy breaks the app.
  Do not add another CSS framework: each kit has its own styling pipeline.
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

## Gateway access in AppKit

HyDB's attached guide describes its general database API. In an AppKit app,
Hydra owns opening and closing the database, storage, migrations and gateway.
Do not create a second database in the frontend or open storage in server.ts.
Export a definition through `defineApp` and let the host manage its lifecycle.
Use the existing starter's contracts and policy patterns as executable examples.

The frontend connects once with `connectApp({commands, reads})` from
`@hydra/app-kit`. Use your kit's live query helper (see its guide) for live
queries; the query must be registered in `reads`.
Dispatch validated named commands through `app.client.dispatch(name, input)`.
Reads and writes go through a principal-bound HyApp gateway. Do not substitute
raw database reads or direct storage writes for user-facing access. Show loading,
empty, pending and error states; do not poll for changes. The kit's query helper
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
the handler's `signal`; pass it to `fetch` and other cancellable work. Each kit
has a stream helper that follows chunks and cancels on unmount (see its guide). Streams return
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
   working copies. For a new app use `apps_create({app, name, kit?})`; for an existing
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
   Validation and `apps_eval` execute app code, so they need approval, as does
   every `apps_apply`. The user or their automatic reviewer decides during the
   call: do not ask separately in chat. If it is declined, stop and say so; retry
   only when the user asks.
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
