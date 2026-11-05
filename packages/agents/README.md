# Hydra agents

Agent sessions are internal Hydra tabs (`hydra-agent://<id>` is a saved identity,
not a navigable URL). Their Solid UI renders directly in the browser shell using
the same pattern as whiteboards. There is no web page or address bar.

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
passes `--hydra-agent-runtime`. Building the `chrome` target packages the worker,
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

Provider setup:

- **Codex:** installed Codex app-server and existing authentication; `HYDRA_CODEX_BIN`
  optionally overrides its executable. Item snapshots stream in real time.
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
are omitted. The connection panel explains how to sign in and refreshes this
list. No credentials or account details are returned to the renderer.

Credentials, provider checkpoints, and filesystem access stay in the worker.
The same worker now hosts the whiteboard HyDB store under `Agents/whiteboards`;
whiteboard commands and synchronization use `/whiteboards/*` requests on the
existing private bridge. See `packages/whiteboard/README.md` for migration.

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
