# Factory

A local task board for Hydra. Supports task definitions, manual organization, and interactive Codex planning sessions. Agent execution, automated verification, and merging are future milestones.

## Run

From the monorepo root:

```sh
npm ci
npm run factory
```

Open [Factory](http://127.0.0.1:4310). The development command builds and watches frontend files; reload the page after edits. Restart the process after changing server code.

```sh
npm run factory:build
npm run start --workspace=@hydra/factory
npm run typecheck
npm test
```

Requires Node 24.11+. `FACTORY_PORT` overrides port 4310. `FACTORY_DATA_DIR` selects a different database directory, useful for an isolated test workspace. The server binds to `127.0.0.1` only.

## Board

- Board and list views, with search and a status filter.
- Create and edit tasks with a title and Markdown description, with Write/Preview tabs.
- Drag cards between To Do, Planning, Ready to Build, In Review, and Done. With a card focused, Alt + left/right arrow also changes its status. Statuses are manual, except starting a planning session moves a To Do task to Planning.
- Archive and restore tasks without deleting them.
- Press **C** to create a task, **/** to search, and **Escape** to close the editor. Unsaved edits prompt before closing the editor.
- Saved updates stream to other open windows. Stale edits are rejected rather than overwriting newer changes.

A new workspace starts empty. Saving a task does not run commands or start an agent.

## Capture widget

Press **Hyper+T** (Control+Option+Shift+Command+T), select an area (or press Space to select a window), describe the change, and click **Create task**. Factory generates a title and Markdown description using the screenshot and notes, creates a To Do task, and attaches the screenshot. The modal closes during generation and a small progress indicator lets you keep working. Completion or failure appears as a notification; failed drafts can be reopened to retry. Original notes are preserved. Failed submissions retain the draft; retrying a submission cannot create a duplicate task.

The same Solid component lives in `widget/capture-widget.tsx` and is embedded in Hydra's development shell. Import its CSS alongside the component when embedding elsewhere. It accepts `endpoint` (default `http://127.0.0.1:4310`) and an optional `context` callback. Other host origins require an explicit server allowlist entry; arbitrary websites cannot call the local service.

Run Factory alongside the browser on port **4310**. Capture uses the macOS screenshot picker and may require Screen Recording permission for the process launching Factory. Generation requires a signed-in `codex` CLI on PATH (`codex login`); `FACTORY_CODEX_BIN` can override its path. The image and notes are sent to Codex for generation. The CLI runs an ephemeral, read-only session in a temporary directory with structured JSON output; it does not implement the task.

Screenshots are stored under `FACTORY_DATA_DIR/screenshots/` and should be included in backups. Captures are retained even if generation fails, so retries can reuse the image. The shell shortcut is excluded from packaged builds; its localhost connection is allowed only when the native development loader is enabled. The initial native change requires rebuilding/relaunching Hydra; later widget edits use the normal UI reload.

## Storage and application layout

HyDB's durable Node file engine stores the authoritative database in the ignored root `.local/factory/db/` directory. HyApp validates commands and exposes queries/live subscriptions to the SolidJS client. Large build assets live in `.local/factory/web/`. Browser preferences store only the board/list selection.

- `src/model.ts`: tables, queries, validation, and client command contracts.
- `src/`: Solid components and styles.
- `server/store.mjs`: durable storage and server command handlers.
- `server/http.mjs`: local HTTP gateway and static frontend.
- `server/start.mjs`: service lifecycle and database writer lock.
- `tools/dev.mjs`: build/watch entry point.
- `tests/`: real-database persistence, stale-edit protection, live subscriptions, and HTTP boundary tests.

Only one process may own a database directory. A stopped process releases its writer lock; a stale lock from a terminated process is reclaimed on next start. Back up the complete database directory while the server is stopped.

See the [product plan](PLAN.md) for subsequent milestones.

## Planning sessions

Open a saved task and click **Start Session**. Factory saves pending edits, creates a dedicated Git worktree and starts a local Codex CLI there, and opens an interactive terminal tab. Codex receives the task snapshot, captured screenshots, and the repository-owned `skills/factory-plan/SKILL.md`. Planning runs use a read-only sandbox and produce a short plan for discussion; build/merge automation remains future work.

Sessions are separate HyDB records linked to tasks. Starting planning moves a To Do task to Planning. Badges show process lifecycle: Starting, Running, Stopped, or Failed. Running includes waiting for user input; it does not claim the agent is actively thinking. Multiple sessions are supported, with a limit of four simultaneous processes.

Tab switches, closing the task panel, and browser reloads do not stop a process. Use **Stop session** to end it. Factory shutdown stops its sessions; after a crash/restart, interrupted records become Stopped. Stopped session tabs retain terminal history (up to 4 MiB per session) but are not automatically resumed. Start a new session to plan again.

Factory uses `FACTORY_CODEX_BIN` when provided, otherwise the Codex executable bundled in `/Applications/ChatGPT.app` on macOS when available, otherwise `codex` on PATH. Existing Codex authentication and model configuration are used. `npm install` repairs the executable permission on node-pty's Mac helper if necessary.

Terminal traffic uses same-origin, token-authenticated WebSockets. Session records and logs live alongside the existing local Factory database, and schema migration preserves existing tasks.

Each new session gets a `codex/factory-…` branch and a worktree under the database’s `worktrees/` directory. It starts from the current HEAD plus a copy of tracked and untracked, non-ignored changes. The main checkout and index are left untouched. Worktrees remain after sessions stop for inspection and future build work. Existing sessions retain their original working directory; start a new session to use a worktree.
