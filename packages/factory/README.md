# Factory

A local task board for Hydra. Supports task definitions, interactive Codex and Claude Code planning and implementation sessions, change reviews, and merging to origin/main.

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

### macOS background service

Use launchd for the shared Factory instance so closing Hydra does not stop it:

```sh
npm run factory:service -- start
npm run factory:service -- restart
npm run factory:service -- status
npm run factory:service -- stop
```

The tracked `tools/service.py` generates `.local/factory/launchd/dev.hydra.factory.plist` with this checkout's paths and the Node executable on PATH. It loads the `dev.hydra.factory` service in your GUI login session, rebuilds/watches the frontend, and checks HTTP readiness. Logs go to `.logs/factory-launchd.log`. The generated plist and logs stay Git-ignored. No files are installed into `~/Library/LaunchAgents`; run `start` again after logging in. Launchd restarts the service if it exits until you use `stop`.

After updating the checkout and installing any changed dependencies, use `restart`. It unloads the existing service, waits for shutdown, regenerates its configuration, and starts it again. It captures PATH and the documented `FACTORY_*` overrides from the invoking shell, so supply any custom overrides again when restarting. Detached agent sessions survive service restarts. Stop any foreground Factory process before using `start`; the service does not take over arbitrary processes on its port.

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

Screenshots are stored under `FACTORY_DATA_DIR/screenshots/` and should be included in backups. Captures are retained even if generation fails, so retries can reuse the image. The shell shortcut is excluded from packaged builds; its localhost connection is allowed only when the native development loader is compiled in (`hydra_dev_ui`) and enabled with `--hydra-ui-dir`. The everyday app does both. The initial native change requires rebuilding/relaunching Hydra; later widget edits use the normal UI reload.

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

Open a saved task and click **Start Session**, then choose **Codex** or **Claude** in the modal. **Create task and start session** opens the same choice after saving the task. Cancelling the modal starts no agent. Factory saves pending edits, creates a dedicated Git worktree, starts the selected CLI there, and opens an interactive terminal tab labelled with its provider. The agent receives the task snapshot, captured screenshots, and the repository-owned `skills/factory-plan/SKILL.md`. Codex planning runs use a read-only sandbox; Claude planning exposes only read/search, questions, skills, and Factory's `create_task` tool, with shell, edit, and other MCP tools unavailable. Both produce a short plan for discussion. Continue with /implement, then review and merge from Change Summary.

Claude implementation sessions use auto permission mode. When a browser test cannot run inside Claude's command sandbox, an unsandboxed retry asks for approval in the session terminal and Factory shows the session as waiting. Factory adds the [ask rule](https://code.claude.com/docs/en/sandboxing.md#the-unsandboxed-retry-escape-hatch) `Bash(dangerouslyDisableSandbox:true)` to its session settings so these retries reach you instead of the automatic classifier. Review the command and approve or deny it there. This does not disable the sandbox or override deny rules or managed restrictions. New Factory sessions receive this rule and retain it on resume. For a session created before this update, add the same ask rule through Claude’s `/permissions`.

Sessions are separate HyDB records linked to tasks. Starting planning moves a To Do task to Planning. Badges show actual agent activity: Working during a turn, Waiting for approval or input, and Idle when ready for another prompt. Starting, Stopped, and Failed still identify session lifecycle; Unknown means activity is unavailable. Codex terminals connect to their own app-server, whose structured runtime status Factory polls every 750 ms. Claude terminals use session-scoped lifecycle hooks, with events retained alongside the session and polled every 200 ms. Terminal text is never used to infer activity or authorize implementation. Working badges use a spinner. A blue dot on the task and session tab marks a completed agent response as unread. Unread state persists across reloads and is cleared only when that session’s latest terminal output is visible in the focused app; opening Details or Change Summary does not clear it. If you scroll up in a session, it remains unread until you return to the latest output. Read state is shared across local Factory windows.

Terminal output and an open process do not imply agent work. This requires a Codex CLI supporting `app-server --listen` and `--remote` (verified with bundled 0.153.0). Claude requires lifecycle hooks, session-local plugins, and structured JSON output (CLI integration verified with 2.1.258 against a local mock API). Multiple sessions are supported.

Tab switches, closing the task panel, and browser reloads do not stop a process. Use **Stop session** to end it. Each session runs in a detached local host, so Factory shutdowns and web-server restarts leave the agent and its terminal alive. On startup Factory reconnects to the same process and replays retained output (up to 4 MiB). Host control uses a user-only Unix socket. If the host itself exits, including after a machine reboot, **Resume session** reconnects the saved conversation in the same worktree without creating another implementation run. Legacy stopped sessions with a saved conversation also offer Resume session. Explicit Stop session remains available.

Factory uses `FACTORY_CODEX_BIN` when provided, otherwise the Codex executable bundled in `/Applications/ChatGPT.app` on macOS when available, otherwise `codex` on PATH. Claude uses `FACTORY_CLAUDE_BIN` or `claude` on PATH; install Claude Code and run `claude auth login` before starting a session. Existing CLI authentication and model configuration are used. The provider is retained for resume, implementation, revisions, walkthroughs, and commit-message generation. Existing sessions without provider metadata remain Codex sessions. Claude loads a session-local Factory plugin providing `/factory:implement`, which also accepts accompanying instructions; Factory’s `/implement` button and terminal shortcut work with either provider. Screenshot-to-task capture continues to use Codex independently of session selection. `npm install` repairs the executable permission on node-pty's Mac helper if necessary.

Terminal traffic uses same-origin, token-authenticated WebSockets. Session records and logs live alongside the existing local Factory database, and schema migration preserves existing tasks.

Each new session gets a `codex/factory-…` branch and a worktree under the database’s `worktrees/` directory. It fetches `origin/main` and starts clean from that commit, excluding local commits and staged, unstaged, or untracked checkout changes. If fetching fails or the remote branch is missing, session creation fails instead of using a stale fallback. The main checkout and index are left untouched. Worktrees remain after sessions stop for inspection and future build work. Existing sessions retain their original working directory; start a new session to use a worktree.


### Creating tasks from agent sessions

Every Codex and Claude session gets a `factory` MCP server (`server/task-tool.mjs`) with one tool, `create_task` (title and Markdown description). Ask the agent to file a follow-up and it appears as a To Do task, with a note naming the session's task (e.g. "Created by a Claude session in FAC-12"). The tool works in planning and implementation. It runs outside the agent's command sandbox and never touches the database: it writes the request into the session's task inbox (`sessions/<session>.tasks/` in the database directory), and Factory imports it within a second and returns the new task number. If Factory is not running, the request stays queued and is imported on the next start. Request IDs become task IDs, so a request is never imported twice.

Codex receives the server through app-server config with its tools auto-approved. Claude receives it through `--mcp-config` with an allow rule. Claude planning still loads no other MCP configuration; a session-scoped PreToolUse hook (`server/claude-mcp-guard.mjs`) denies every MCP tool except `mcp__factory__create_task`. The tool is annotated read-only because it does not modify the workspace, which lets Claude's plan mode call it. Sessions started before this update receive the tool on their next resume or implementation.

## Implementation and change review

When a plan is ready, type `/implement` or `/implement <instructions>` at the start of the idle Factory terminal prompt, or use the **/implement** button. Factory resumes the same provider conversation in its existing worktree with implementation permissions (Codex workspace-write or Claude auto mode, which approves routine commands automatically) and changes the task to **Ready to Build**. Accompanying instructions are preserved across the permission switch; without instructions, the agent implements the task as planned. You can request investigation or an access check without asking for implementation. The implementation skill is at `skills/implement/SKILL.md`. Stopped sessions can be resumed through the button. Only one implementation or pending walkthrough per task can run at a time.

Factory registers its skills with each session's Codex app-server. You can also invoke **`$implement`** (optionally followed by instructions) directly in Codex or select **implement** from **`/skills`**. The native skill ends its turn with a handoff; Factory verifies the explicit invocation in the structured conversation and activates the same implementation workflow as the button. `/implement` remains a Factory terminal shortcut, not a native Codex slash command. Restart Factory after upgrading the server; new or resumed runtimes receive the registered skills without changing your global Codex configuration.

The skill records checks through `skills/implement/scripts/verify.mjs` and submits an explicit completion request through `complete.mjs`. This local completion hook uses an atomic inbox file; merely ending a turn or closing a terminal does not complete a task. A blocked report remains visible without claiming the work is finished. Completion waits for the implementation turn to become idle before capturing its changes.

Factory freezes the full tracked/nonignored source and fetches `origin/main` for each new summary, comparing the merge base of fetched main and the task HEAD with the frozen source (GitHub-style three-dot comparison). Fetch failures stop generation rather than falling back to a stale reference. Saved reviews and retries retain their original comparison. It uses a temporary index, leaving the real index untouched. New task worktrees start clean from main. This includes committed and uncommitted task changes, without presenting unrelated upstream changes as deletions. No merge or rebase is performed. New files, deletions, renames, and binary patches are retained. Baselines and review snapshots are pinned under `refs/factory/` and detached review checkouts are retained for later inspection.

A separate session using the selected provider reads the frozen source and uses `skills/change-overview/SKILL.md` to generate a conceptual change overview: the system components and code threads the change adds, changes or removes; a per-file summary; platform APIs; potential weaknesses; and verification. Files are referenced by exact manifest path, and Factory renders them with a shortened path, status and +/- line counts that open the diff. Codex uses `@openai/codex-sdk`; Claude uses CLI structured JSON output with only read/search tools. Both use their configured executable and local sign-in, run read-only, and cannot invoke the implementation hook. The response is validated against the exact file manifest (every changed file appears once in the file table, and references stay inside the diff); the model never rewrites the raw patch.

Open **Change Summary** to view the overview. Every section collapses. Select weaknesses with their checkboxes (or select all) and click **Copy for agent** to copy them as numbered instructions for the implementing session. Jump from file references to the diff, inspect actual check exit codes/output and available screenshots, or download the displayed patch. The latest unmerged task’s **Diff** tab refreshes current worktree changes every five seconds while visible, independently of walkthrough generation. Older revisions and links from walkthrough excerpts show their saved diff. The task moves to **In Review** once generation succeeds for the current revision. Generation happens in the background; failed walkthroughs offer **Retry walkthrough**. Factory resumes queued/interrupted walkthrough jobs after restart, without restarting code edits. The implementation session stays open after completion. Ask for changes in the same session; discussion and idle turns do not complete revisions. Follow-up edits mark the summary outdated; click **Update summary** to freeze the current files and regenerate the walkthrough and commit message. Manual updates do not reuse older verification evidence. The agent submits fresh screenshots when possible after each ordinary implementation revision using `--revision UUID --screenshots-only`, or records why screenshots are unavailable. These rounds do not regenerate the summary. The screenshot gallery opens the newest round and offers previous/next round arrows independently of summary selection; expanded images retain their own navigation. Screenshot history survives summary updates and restarts. For summary regeneration, when explicitly asked to regenerate the summary, it calls the completion helper with a new `--revision UUID`. Each submission freezes its source tree immediately, records separate checks, and generates a fresh walkthrough and commit message for the task diff against the merge base with fetched main. Previous review versions remain available. Later worktree edits mark their summary outdated. Merge the current revision using **Merge changes** in the Change Summary toolbar.

Run/session IDs, review revisions, generation state, reviewer conversation ID, and evidence metadata persist through HyDB/HyApp. Source snapshots, patches, completion inboxes, and screenshots live below the Factory database's `implementations/` directory. Do not remove that directory independently of the database.


## Merge and push

On the latest Change Summary, click **Merge changes**. An outdated or failed walkthrough does not block merging: the modal warns and opens the current branch diff for review. Factory fetches `origin/main` and opens a confirmation modal. The walkthrough generates and saves an editable commit message alongside its explanation, so the merge modal can prefill it without another model call. Outdated summaries and older summaries without a saved message generate a fresh message from current changes when opened; if that generation is unavailable, Factory supplies a task-title suggestion and says so. Clean worktrees keep their existing commits. The modal includes the complete branch diff, including inherited changes or earlier commits beyond the summary.

**Commit, merge and push** commits all uncommitted, nonignored worktree changes, merges the task branch into the fetched `origin/main` in an isolated checkout, and performs a normal push to `origin/main`. Your current checkout and local `main` branch are left untouched. Factory requires the original task branch, an idle agent, and files matching the reviewed snapshot. Changes to the branch or remote after preview require a fresh confirmation. Git identity, signing, hooks, remote authentication, and branch protections still apply.

Conflicts stop the merge without changing remote main; any task commit already created is retained. Resolve conflicts in the task branch and generate a new summary. Failed pushes retain the local merge and offer **Retry push**, including after restart. If remote main has diverged from a pending merge, Factory asks for manual reconciliation instead of overwriting it. The task moves to **Done** only after a successful push. A successful merge is recorded persistently to prevent duplicate merges. Only a successful merge and push automatically closes the task’s sessions; conflicts and failed pushes leave them available for revisions.

## Cleanup

Factory removes checkouts for tasks that are **Done** or archived once the task has been unchanged for 24 hours. It sweeps a minute after startup and then hourly. Tasks with a running session, implementation, summary generation, pending merge, or running action are skipped until the next sweep. Removed are the task worktrees under `worktrees/` and the frozen review copies under `implementations/<run>/source`. Task branches, `refs/factory/*`, and saved summaries, patches and screenshots are kept, so Change Summaries stay readable. A cleaned session cannot be resumed and runs no actions; unarchiving a task means starting a new session, which creates a fresh worktree from `origin/main`.

After each sweep Factory runs the optional `cleanup.command` from `factory.json` in the main checkout. `{repo}` expands as for actions. The command receives `{"worktrees": [...]}` on stdin, listing every checkout Factory has cleaned up. Hydra's hook (`packages/browser/tools/task_build_cleanup.py`) deletes those tasks' `.local/task-builds/` pointers. It then removes a shared runtime from `.local/task-runtimes/builds/` only when no pointer references it, no running process uses it, and it is not among the four most recently published runtimes. Anything locked by an in-progress build is left for the next sweep.

```json
{"cleanup": {"command": ["python3", "{repo}/packages/browser/tools/task_build_cleanup.py", "--repository", "{repo}"]}}
```

## Repository actions

Define actions in the repository root's `factory.json`. Factory reads this file from its main checkout on each request, so existing task worktrees can use new actions without copying configuration. Other top-level settings may be added later; an absent file or absent `actions` section means no actions.

```json
{
  "actions": [
    {"id": "run-app", "label": "Run app", "command": ["npm", "run", "dev"]},
    {"id": "test", "label": "Test", "command": ["npm", "test"], "cwd": "."}
  ]
}
```

Open an action on **Change Summary**, then click **Run**. Output, exit status, and **Stop** are available there. Commands run in the latest task's actual worktree, not its frozen review copy. They are argument arrays, with no implicit shell. `cwd` is optional and must resolve inside the worktree. `{repo}` and `{worktree}` in command arguments expand to the main checkout and task checkout respectively; both are also provided as `FACTORY_REPO_ROOT` and `FACTORY_WORKTREE` environment variables. Only configured action IDs can be invoked; the browser cannot supply a command.

Actions are explicit local code execution and may modify task files. One instance of each action runs per task session. Output is capped at 200,000 characters and retained in memory; Factory shutdown stops action process groups and clears their history. An action is finished when its process exits, even if detached descendants still hold its output pipes; output arriving within a second of exit is kept. Agent sessions retain their separate persistence behavior.

Hydra's included **Run app** builds the task's development UI, prepares native code in one shared build workspace, then launches an immutable native runtime with a separate browser profile for each task. Tasks with identical native inputs and signing identities share the same published runtime, even if another branch has since rebuilt the shared workspace. UI-only edits and matching new tasks need no runtime copy or re-signing. Each process still loads its own task UI and agent resources. Different native versions use separate runtimes.

Native builds queue behind the same lock used by the normal Hydra build command. Run app prints a waiting message when another build owns it. The lock covers source synchronization, compilation, and runtime copying, then releases before launch. Cancelling a queued action does not cancel the existing build.

Runtimes under `.local/task-runtimes/builds/` contain Chromium's GN-declared runtime dependencies (app bundles, libraries, and resources), with copy-on-write files independent of mutable build output on macOS/APFS. Per-task pointers remain under `.local/task-builds/`. A generation lock ensures concurrent matching tasks publish only one runtime. Runtimes contain no full Chromium source tree or compiled object cache. Rebuilding for another branch cannot overwrite a published runtime. Existing per-task snapshots are left intact; the first request after migration creates a shared runtime. Remove a shared runtime only after all task apps using it have closed; Factory's [cleanup](#cleanup) prunes unused ones automatically.

Run app generates the build graph before estimating compilation. Small, recognized plans (at most 12 C++ compilations, 60 preview steps, and an estimated three minutes including a relink allowance) build automatically. Larger or uncertain plans show an explicit build command. Compilation stops after the automatic time limit; explicit retries reuse partial work. Estimates cannot predict every downstream relink.

Preparation is rolled back if an estimate is declined, a preview finishes with pending work, or the action fails or is cancelled before compilation starts. The previous native files, timestamps, and applied-patch metadata are restored, and the build graph is regenerated for those sources. A previously valid success record is restored only if the compiled outputs are unchanged. Once compilation starts, failed or cancelled builds retain partial work without a reusable success record.

Apps sharing a runtime (or using different native runtimes) can run simultaneously with separate task profiles while subsequent builds queue. Close the same task's existing app before launching its replacement because it uses the same profile. Legacy apps launched directly from shared output, including the older signed development app with shared library links, must be closed before rebuilding. Failed or interrupted snapshots are never published. Signing keeps the configured development identity, or the existing ad-hoc fallback when none is configured. New native runtimes reuse unchanged signed component libraries from `.local/signed-library-cache/`, keyed by input bytes, filename, mode, extended attributes, and signer. Cache receipts are checked before reuse; corrupt entries are regenerated. Cached libraries are cloned into the new runtime, never hard-linked or loaded from mutable build output. Changed libraries and app bundles are still signed, and the first launch of a new native runtime may still take time for macOS validation.

Build logs live in the repository's `.logs/`, build receipts in `.local/shared-build/`, and signing logs inside each snapshot's `.logs/`. A configured shared Chromium checkout is required. Changed Chromium revisions or build settings require manually preparing a compatible shared workspace.

Run app writes the launched browser's output to the task's `.local/factory-app.log`, so daemonized helpers such as crashpad cannot hold the action open after the app quits.

To preview a task, run `python3 packages/browser/tools/task_build.py --repository "$PWD" --worktree /absolute/task/path --estimate`. To explicitly allow a larger build, replace `--estimate` with `--allow-large-build`, then click Run app again. Factory Run app uses `task_build.py`; the existing `shared_build.py` command remains available for shared-output maintenance. **Typecheck** runs the repository typecheck script.
