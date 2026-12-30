# Hydra agents

[Modular account connectors](CONNECTORS.md) describes the architecture and future
package contract. The first Google Workspace connector supports Gmail reads.

## Google Workspace pilot

For local builds, place the downloaded Desktop app OAuth JSON at
`.local/connectors/google-client.json` in the main checkout (already ignored by
Git). Rebuild/restart Hydra, then connect directly: no in-app client setup is
needed. Worktree builds reference the same file. Only its absolute path is stored
in the worker bundle; the credentials are neither bundled nor copied. An existing
profile configuration takes precedence. Missing files leave manual setup available;
malformed files show a configuration error. This is a local development convenience,
not a credential distribution mechanism for shipped builds. Release builds have no
client, so **Integrations** is hidden there unless the profile already has a client
or an account.

On macOS, open **Integrations** in a new or existing agent conversation. For this
pilot, create a Google Cloud OAuth **Desktop app** client, enable the Gmail API,
configure the consent screen/test users, and download its client JSON. Enter the
absolute file path in Integrations, then choose **Connect Google account** and follow
**Continue to Google sign-in**. After returning, explicitly check which account(s)
the conversation may access. Connecting alone does not grant an agent access.

Try “Find my recent receipts and summarize the latest one.” Codex, Claude and
open models receive only list/load/invoke tools. Gmail operation schemas come
from Google's discovery document when requested, with at most eight tools per
page. Message bodies include decoded text and message results include Gmail links.
Read-only calls need no confirmation. Sending, drafts, deletion and all other
writes are unavailable; they are not silently auto-approved.

Tokens live in a profile-specific macOS Keychain namespace. The worker handles
PKCE OAuth through a five-minute, loopback-only callback, refreshes credentials,
and checks account grants on every call. Account changes invalidate loaded
handles; start a new turn after changing access. Disconnect disables local use
before attempting Google revocation and credential cleanup. A cleanup failure
stays visible with a retry button. Existing conversation content remains saved.
Reconnect by using Connect Google account again with the same Google identity.
Linux/Windows credential vaults, a managed production OAuth client, other Workspace
services, write approvals, and third-party installation are subsequent slices.
Google may require app verification before a public rollout; see the linked design.

Checks: `npm run test --workspace=@hydra/agents` includes fake Google/OAuth fixtures
(no real mail or model billing). `node packages/agents/tests/browser.mjs --accounts`
checks account UI states using fixtures in isolated headless Hydra. The opt-in
`node packages/agents/tests/keychain-live.mjs` checks fake credentials in a disposable
macOS keychain and deletes it afterward. A real OAuth client/account is still
needed for the final live Google consent and mailbox smoke test.

Agent sessions are native pages, `chrome://hydra-agent/<id>`, served by their own
WebUI host (`browser/overlay/.../hydra/agent_page.cc`, `browser/ui/agent-page.tsx`).
Tabs, floating windows and whiteboard cards (`?board=&card=`) all embed the same
page, which runs in its own renderer apart from the shell. Switching away keeps
the document, so scroll position, drafts and loaded history survive. The page
reaches only the conversation routes of the worker. Its origin is not the
shell's, so it follows the window's theme and asks a window to open other
conversations or save pending whiteboard edits through the worker
(`server/agent-page.mjs`). Tabs saved by earlier builds as `hydra-agent://<id>`
are rewritten on startup.

## Storage

Sessions, turns, work and events live in HyDB's LMDB engine under
`<profile>/Agents/db/lmdb`, with a 500-commit history window collected every ten
minutes. A legacy `db/hydb.data` is migrated on first open (stop Hydra first; it
can take minutes for large profiles) and kept for rollback until removed by hand.
Payloads and attachments stay in sibling directories. Whiteboards
(`Agents/whiteboards/lmdb`) and installed apps (`Agents/apps/instances/<id>/db/lmdb`)
follow the same layout.

To avoid a slow first launch, migrate a profile ahead of time with Hydra closed:

```sh
node packages/agents/tools/migrate-storage.mjs --profile .local/profile
```

It clones each `hydb.data` (copy-on-write) with SHA-256 checksums into
`.local/backups/lmdb-cutover-<time>/` before migrating, and skips databases that
are already LMDB. `--dry-run <scratch>` migrates clones in `<scratch>` instead and
can run while Hydra is open.

## Browser-owned execution

The native `hydraAgentRequest` bridge lazily starts one Node worker per profile.
A private socket pair connects the browser and worker's stdin/stdout. There is
no localhost listener, fixed port, daemon, or manually started service. Closing
a tab leaves the worker and its turns alive. Browser/profile shutdown closes the
pipe; the worker cancels SDK runs, closes storage, and exits. Browser death also
closes the pipe. Restart marks unfinished turns interrupted and retains history
and provider resume IDs. Requests run off the UI thread.

`npm run ui` prepares `.local/agents-worker` alongside the shell bundle. The
native bridge locates it from `--hydra-ui-dir`; the normal browser launcher also
passes `--hydra-agent-runtime`. Builds with `hydra_dev_ui = false` ignore both
switches and use only the packaged worker. Building the `chrome` target packages the worker,
Node executable and dependencies into `Contents/Resources/hydra-agents` before
signing. A native rebuild/restart is required when introducing the bridge; a
shell-only reload cannot add a new native message handler. The UI checks the
native `hydraAgentWorker` capability before sending requests, so an older shared
binary shows a rebuild message instead of aborting on an unknown WebUI message.
Run the browser test with `--unsupported-native` against an older binary to
verify this compatibility path.

Codex conversations offer **Ask me** or **Automatic review**, selectable before
starting and between turns. Automatic review delegates eligible approvals to
Codex's separate safety reviewer and records outcomes and rationales in the
conversation. See [automatic approvals](docs/automatic-approvals.md) for runtime
requirements, fallback behavior, and decision criteria.

Hydra bundles Codex and Claude Code, and each version knows only the models that
existed when it was built. When your own installation is newer, Hydra uses it for
both model discovery and turns, so updating the CLI and refreshing models is
enough to get new models. Hydra looks on `PATH` and in the usual install folders.
It ignores prereleases and any different major version, and otherwise uses the
bundled copy. `HYDRA_CODEX_BIN` and `HYDRA_CLAUDE_BIN` always win; use them to
pin a version. See [`server/runtimes.mjs`](server/runtimes.mjs).

An agent can pause while its subagents keep working. The composer then shows
**Background work running** and accepts a message, which ends the current turn
with the reply so far and starts the next one in the same provider run, so the
subagents survive. Stop ends both. An adapter reports the pause with a `waiting`
event carrying `followUp({id, message})`, and `busy` when the foreground resumes.
Claude reads follow-ups from its open input. Codex receives them with `turn/steer`
while it waits inside a turn, or `turn/start` after one, and its process stays
open until its subagents finish. Codex reads their reports on its next turn; it
does not start one by itself. Open models have no background work. With
signed-in accounts, `node packages/agents/tests/background-live.mjs
claude|codex-wait|codex-after` checks the installed runtimes.

Provider setup:

- **Codex:** Codex app-server and existing authentication. Item snapshots stream in real time.
  Selected folders use `workspace-write`; no folder uses an empty working
  directory with read-only tools, except whiteboard sessions, which receive a
  private writable workspace. This is not filesystem read isolation.
  Network is disabled by default. In Ask me mode, requests for extra access or MCP tool approval appear in the conversation; choose an option and submit to continue. Decisions apply only to that request (permission grants last for the turn). Pending requests survive closing/reopening a tab, but expire when the turn stops or the worker restarts.
- **Claude:** Claude Agent SDK with its existing authentication or
  `ANTHROPIC_API_KEY`. Read/Glob/Grep/Edit/Write are available with folders, and
  tools are disabled without folders. Edits are accepted and additional
  additional permission requests denied with directions to use a Codex session or the Claude CLI. Exposed thinking and text deltas stream.
- **Open models:** Ollama (`HYDRA_OLLAMA_URL`, default `http://127.0.0.1:11434`),
  using a Hydra-owned tool loop. List/read/write tools are restricted to selected
  folders, with no tools without folders. No shell tool is exposed.

Whiteboard sessions supply their private workspace alongside selected folders to
all providers and authorize imports from the same roots. This enables file tools
even without a selected folder; saved folder selections remain unchanged. Codex
automatically approves only `import_whiteboard_file` on the Hydra whiteboard
server; other tools retain their approval policy.

The new-session screen inherits the active workspace theme and hue. Its folder
menu lists selected and recent folders, with Browse inside the menu and a +
control for adding more. Folder and model menus use the shared themed
MenuSelect component, with search, arrow navigation, Enter selection, and
Escape dismissal. Browse opens a keyboard-first dialog at
`~`: type to filter the current directory, Up/Down to highlight, Right to enter
a folder, Left (or Backspace with an empty search) to go to its parent, Enter
to select, and Escape to cancel. Search runs before the result cap so folders
beyond the first page remain discoverable.
`/providers` discovers connected providers and their model catalogs: Codex uses
its app-server account/model control requests, Claude uses SDK account/model
control requests with no prompt, and Ollama lists installed models. Discovery
is bounded and never starts a model turn; disconnected/unavailable providers
are omitted. The worker handles one request at a time, so `/providers` never
waits for discovery: it returns the last known list with `checking: true` while
one shared background refresh runs, and callers ask again. Lists are reused for
five minutes (15 seconds for providers that were unavailable or signed out).
`/providers/status` reports how those checks last ended without starting another:
it tells signed-out from unavailable providers and gives the
terminal command that signs in: the user's own CLI if installed, else the one
bundled with Hydra, so nothing has to be installed first. The connection panel and
the new-tab launcher show it, and their refresh actions always check again. No credentials or account details are returned to the renderer.

Settings › Models also chooses the **Default app model**. AppKit server functions
reach connected models through an in-process OpenAI Chat Completions `fetch`
(`server/model-client.mjs`); see `packages/app-kit/README.md`. Spelling and apps
share its provider request helper.

Credentials, provider checkpoints, and filesystem access stay in the worker.
The same worker now hosts the whiteboard HyDB store under `Agents/whiteboards`;
whiteboard commands and synchronization use `/whiteboards/*` requests on the
existing private bridge. See `packages/whiteboard/README.md` for migration.

## Attachments

The composer accepts images and files from the paperclip button, paste, or drag and
drop (up to 10 per message, 20 MB each). They appear as cards above the text. Each
card can be removed, and an image card opens a lightbox. Uploads start immediately,
as sequential 192 KiB base64 pages to `/attachments/upload`. The worker stages them
until a turn claims them; staged files left over from an earlier worker are deleted
at startup. A message may consist of attachments alone.

Claimed files live under `<store>/attachments/<attachmentId>/` and their metadata
in `agentTurnAttachments`, which is joined into turn summaries and events. Sent
messages show the same cards. Thumbnails come from `/sessions/:id/attachments/:aid/thumbnail`
and lightbox originals from 256 KiB pages of `/sessions/:id/attachments/:aid`.
Duplicated conversations reference the same immutable files. The shell's CSP allows
`data:` images only, so previews never use `blob:` URLs.

Providers receive every attachment's local path in the prompt, and earlier
attachments in the session remain readable. Claude gets read-only tools for
attachment folders, and open models get read-only file tools. PNG, JPEG, GIF and WebP
images are also sent as image input: to Codex as `localImage`, and to Claude and
Ollama as bounded viewing copies (`imagePreview`). `node packages/agents/tests/browser.mjs
--attachments` covers the composer, lightbox, sending, paste and reloading history.

## Images in responses

Agents show images with Markdown, `![alt](src)`. `src` may be an https URL, an
absolute path (or `file:` URL), or a `data:image/*` URL.

- **Web images** (http or https) are shown through `chrome://image/?url=…`,
  Chromium's `SanitizedImageSource`, registered by the agent page
  (`hydra/agent_page.cc`). WebUI renderers may not request web URLs themselves (a
  plain `<img src="https://…">` gets the renderer killed). The browser process
  fetches the image with its own network stack and no cookies, then serves a copy
  decoded and re-encoded in the sandboxed image decoder. Sites see an ordinary
  browser request, so bot protection that blocks server-side fetches lets them
  through. The worker never fetches web images. URLs over 2,000 characters fall
  back to their alt text.
- **Local files** are read by the worker (`/sessions/:id/images`,
  `server/response-images.mjs`) and shown as `data:` URLs. They must resolve,
  symlinks included, inside the conversation's folders, its managed workspace, its
  attachments, or Codex's `$CODEX_HOME/generated_images` (Codex sessions only), and
  sniff as PNG, JPEG, GIF or WebP (never SVG) within 10 MB. Large images are
  downscaled for display.

Images that fail to load fall back to their alt text (linked for web images).
Clicking an image opens the attachment lightbox.
`node packages/browser/tools/agent-images-smoke.mjs` covers rendering; it needs a
native build that includes the CSP change.

## Transport and history contract

`AgentTransport.request(path, body?)` is the frontend execution boundary. The
local implementation sends serialized requests through the native bridge. The
worker dispatches host-neutral requests; an authenticated remote implementation
can replace the transport without changing the conversation renderer or SDK
adapters. Remote execution is not enabled yet. A remote connector must supply
host identity/ownership, authentication, TLS, and host-side folder selection.

- `/sessions/:id?before=N`: 30 turn summaries, with prompt/final/status metadata.
- `/sessions/:id/work/:turnId?after=N`: 100 ordered work items, categorized as
  thinking, commentary, tool, or error. No tool bodies.
- `/sessions/:id/payload/:itemId?offset=N`: 64 KiB byte pages, fetched only when
  an individual tool is expanded.
- `/sessions/:id/events?after=N`: ordered durable event pages. The local client
  follows the cursor every 150 ms; reconnect never reruns the provider.
- Session creation and turns carry caller UUIDs for retry deduplication.

HyDB persists separate session, turn, work, and event tables. Large tool payloads
and open-model checkpoints live in private files outside summary tables. Opening
history fetches summaries only. Active turns load their work and follow new
events. Finishing a turn collapses work and releases its frontend details.
Historical work expands lazily; tool payloads remain independently collapsed.
Thinking is only the reasoning exposed by the provider.

A new session is titled by the first line of its first prompt, then by a short
generated title (`server/titles.mjs`) from the same small model as spelling
(Settings → Models; Claude Haiku by default). The prompt is sent as data in an
isolated, tool-free request; failures keep the first line. The title arrives as
a `session` event and renames the tab or whiteboard conversation card. Test
browsers set `HYDRA_AGENT_TITLES=off`, so they never call a live model.

Work renders as steps (`src/tool-activity.ts`): a step is one thought and the
tool calls it led to, titled by the thought's heading (Codex) or first sentence
(Claude) and summarized with counts and target chips ("Read 2 files, ran a
command"). Empty thinking never splits a step; consecutive thoughts merge;
commentary and reviews end a step; adjacent read/search/list-only steps merge.
Steps start collapsed; the live step's heading shimmers and updates in place. Adapters write tool text as a
label plus `verb\ttarget[\t+a -d]` detail lines (`adapters/tool-text.mjs`), so
steps are described without loading payloads; Codex shell commands use its
parsed command actions to count reads and searches as exploring.

## Verification

Run `npm run test --workspace=@hydra/agents`, `npm run test --workspace=@hydra/browser`,
`npm run typecheck`, and `npm run ui`. `node packages/agents/tests/browser.mjs`
uses an isolated headless Hydra with this worktree's native bridge, production
worker, and installed Codex SDK. A deterministic executable substitutes for the
model, so no live/billable requests occur. It checks native tab creation, absent
URL bar, automatic worker startup, tab close/reopen, lazy fetching and shutdown.
Use `HYDRA_TEST_BINARY` with a rebuilt compatible binary, following the browser's
headless automation documentation. Worker unit tests verify pipe EOF and restart.

The browser test’s `--setup-states` mode supplies discovery fixtures to verify
the empty/connected selector, connection panel, recent folders, and hue changes.

## Whiteboard conversations

The same `AgentView` mounts in a bounded whiteboard card. The session remains in
agent storage, while geometry/session ID live in the board. `agentSessionBoards`
persists the board/card association without changing existing session rows.
The service resolves that association from storage on every turn and validates
that the card still references the session. The transcript retains the user's
original prompt; the spatial overview is added only at the provider boundary.

`whiteboard-context.mjs` provides a nearest-first overview (24 cards), a searchable
index (40 cards/page), card text (12,000 characters/page), and image content.
Tools take no board argument and reread the saved document on each call. Other
conversation cards expose titles only. Image understanding depends on the model.

Codex and Claude receive `hydra_whiteboard` via a stdio MCP bridge. Each active
turn owns a temporary authenticated Unix socket to the worker, closed when the
turn finishes, fails or is cancelled. There is no TCP listener. The bridge is
packaged alongside `worker.mjs`. Open models call the same read implementation
in their tool loop; image results become image-bearing user messages. Board
access is independent of filesystem folder permissions.

`node packages/browser/tools/whiteboard-conversations.mjs` runs the installed
Codex SDK with a deterministic model executable against the production worker,
MCP bridge and durable board store. It verifies card creation/resize, activation,
wheel routing, current context after edits, and browser restart without billing.

Approval implementation uses the [Codex app-server protocol](https://learn.chatgpt.com/docs/app-server).
The previous SDK adapter forced `approvalPolicy: never`; exposing destructive
whiteboard tools did not authorize them, and the exec fixtures bypassed the
runtime approval gate. Codex now uses `on-request` with the user as reviewer,
including when resuming old sessions. Hydra handles command/file/permission
approvals and choice-based tool input (including MCP approvals) and empty MCP confirmation forms. Secret or
free-text input and MCP forms requiring data/URL flows are not supported yet; the
turn fails with instructions to continue in the Codex CLI instead of hanging.
The board binding and server-side mutation validation remain authoritative.

A single yes/no approval has one-click Approve and Decline actions, with a
compact before/after preview for whiteboard text edits when current card content
is available. Multiple requests start with Approve all; Review changes reveals
checkboxes for selecting a subset. Batch actions snapshot the currently
listed requests; later arrivals and unselected requests remain pending. Each
decision still uses the session-scoped, single-use endpoint. Partial failures
remain visible for retry, and past decisions collapse into their own section.
Choice-based questions without explicit approval metadata retain their individual
answer controls and are never inferred to mean consent by their option labels.
If the runtime emits requests sequentially, only already-pending requests can be
listed or approved; Approve all does not authorize future requests.

## Browser control

Agents can operate the user's web tabs through the `browser` toolset
(`server/browser-control.mjs`). `browser_control_tab({tabId})` grants control:
tabs in the conversation's own stack (IDs from `read_tab_layout`) and browser cards
on the conversation's own whiteboard (the card ID is the tab ID) are granted
immediately. Any other tab, or one another conversation controls, needs
`browser_request_tab({tabId, title, url, takeover?})`. That tool is marked
`requiresApproval`, so unlike other Hydra tools it is not pre-approved: Codex and
Claude ask in the conversation, or send it to their reviewer under Automatic review.
Hydra then refuses the call unless the title and URL that were approved match the
tab. Open models have no approvals, so for them the shell shows a dialog. The page tools are
[Playwright MCP](https://github.com/microsoft/playwright-mcp)'s
(`browser_snapshot`, `browser_click`, `browser_type`, `browser_fill_form`,
`browser_navigate`, `browser_take_screenshot`, …), each with a required `tabId`.
Code evaluation, file upload, closing tabs and the browser are not exposed.
`browser_release_tab` gives a tab back. Grants last until released, stopped by
the user, the tab closes, or the worker restarts.

Hydra gives the worker browser-wide DevTools over a private socket (`HYDRA_CDP_FD`,
NUL-framed JSON; `browser/overlay/.../hydra/agent_devtools.h`); there is no
debugging port. Its `Hydra.listTabs` method maps Hydra tab UUIDs to page target IDs.
Each conversation's Playwright connects to its own relay (`server/browser-relay.mjs`)
on a loopback WebSocket with an unguessable path. The relay uses a separate
browser session, shows only granted pages, releases every other page immediately,
never pauses the user's new tabs, and ignores focus changes. Browser and page
sessions accept only allowlisted DevTools methods, so profile-wide operations
(cookies, downloads, permissions, windows, closing), request interception
(`Fetch.*`) and local file access are refused, and pages can only be sent to
http(s) URLs and `about:blank`, including through history. A new browser tool or
Playwright upgrade may need another method: the worker logs `relay refused` with
its name; add it to `pageAllowed` only if it stays within the page. Popups from
a controlled page join the same grant; new tabs Playwright asks for open beside the
conversation via the shell.

The shell (`browser/ui/agent-browser.ts`) answers the worker's `browserTabs`,
`browserTab`, `browserPermission`, `browserLoad` and `browserOpen` commands over the
tab-layout queue, and reads `/browser-control/state` when the worker emits
`{browserControl: true}`. Controlled tabs show a badge in the sidebar and a pill in
their toolbar (pulsing while an agent acts) whose **Stop** posts
`/browser-control/release`. Controlled browser cards show the pill in the card's toolbar.

Reading a browser card's text needs no control: `read_whiteboard_browser_page` evaluates
one read-only script in the live page (`readText`), without Playwright. It reads only
browser cards on the conversation's own board, and only `http(s)` pages that are loaded.
`npm run test:whiteboard-agent-pages --workspace=@hydra/browser` covers reading,
controlling and stopping a card end to end.

App tabs (`hydra-app://…`) are not browser pages: each app runs in a sandboxed
frame inside the shell, so Playwright cannot reach it. `browser_control_tab` grants
them like web tabs (`kind: "app"` in `browser_list_tabs`), and the page tools run
through the shell's `browserApp` command instead (`server/browser-app.mjs`):
snapshots are a compact outline of the visible page (headings, text runs and each
control once, with refs like `e12` that click, type, hover and fill accept;
about 6,000 characters at most, or one section via `target`), and actions return a
short result rather than a new snapshot. These run in Hydra's current app
bootstrap, which every installed app gets whenever it was published
(`app-kit/src/contract.ts`); `browser_navigate` takes an in-app route; screenshots crop
the shell window to the app frame, or use the hidden preview renderer when the tab
is off screen; `browser_console_messages` reads the app's frontend log. An app tab
the user never opened starts parked off screen. Agents query an app's stored data
with `apps_eval` (app-kit), not by reading the screen. `npm run test:agent-app
--workspace=@hydra/browser` covers this end to end.

The worker loads Playwright only when an agent first uses a tab, so it never
delays startup; tool definitions are stored in `server/browser-tools.json`.
After upgrading `@playwright/mcp`, regenerate it with
`node packages/agents/tools/browser-tools.mjs` (a test fails while it is stale).

`node --test tests/browser-control.test.mjs` covers the relay's scoping against a
fake Chromium. `node tests/tab-approval-live.mjs codex|claude ask|auto [--deny]` checks
the approval gate against the installed, authenticated runtime (it uses model credits). `npm run test:agent-browser --workspace=@hydra/browser` runs a
fixture agent end to end in headless Hydra; it needs a native build that includes
`agent_devtools.h`.

## Tab conversations and split panes

Conversations open in a tab (not on a whiteboard) get `read_tab_layout`,
`open_in_pane`, `navigate_pane_tab` and `close_pane_tab` (`server/tab-layout.mjs`)
for the panes of their own tab stack. Layout lives in the browser shell, so the
worker queues commands and emits `{layoutHost: true}` on the app event pipe; the
shell pulls them from `/layout-host/next`, runs them against its workspace
controller (`browser/ui/agent-layout.ts`) and posts `/layout-host/result`.

Each turn's prompt ends with the current layout, which counts as a read. Opening
and closing tabs must name the structural fingerprint (stack members, pane columns
and order, not URLs, titles or selection) the agent last saw, from a read or its
own change; otherwise they are rejected until it calls `read_tab_layout`.
Navigating a tab is exempt. `open_in_pane` defaults to the pane right of the
conversation, creating one if needed, and keeps the user's focus unless asked.
`npm run test:agent-panes --workspace=@hydra/browser` exercises the round trip.
