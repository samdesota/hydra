# Hydra

**A browser for thinking and building alongside AI agents.**

![Hydra: a whiteboard with notes, a mindmap, a live web page and an agent conversation](docs/images/hero.png)

Hydra is a macOS browser built on Chromium, with its interface rewritten in JavaScript (SolidJS). Tabs, whiteboards, agent conversations and small apps sit side by side in workspaces. Tabs, boards, conversations and app data are stored locally. Agents can read what you have open, arrange it and build things for you.

## Features

### Workspaces, subtabs and split panes

![Subtabs above a split view: a trail guide beside the weather forecast](docs/images/tabs.png)

Each workspace keeps its own vertical tab sidebar. A tab can hold **subtabs**, shown as a strip across the top, and any tab can open pages **side by side** in split panes. Press ⌘B to collapse the sidebar; it slides back in from the window's left edge. → [Browser](packages/browser/README.md)

### Whiteboards

The hero image above is a whiteboard: an infinite canvas of Markdown notes, mindmaps, images, PDFs, live web panes, link previews, HTML widgets and agent conversations. Boards save locally and export to a portable JSON file. → [Whiteboards](packages/whiteboard/README.md)

### Agents in tabs and on boards

![An agent conversation summarising the article open in the pane beside it](docs/images/agents.png)

Start a conversation in its own tab or drop one onto a whiteboard. Agents run with Codex or Claude, can see the panes beside them and the cards on their board, open pages, control the browser, and connect to accounts such as Gmail when you allow it. → [Agents](packages/agents/README.md)

### Apps built with App Kit

![A notebook app running in a Hydra app tab](docs/images/apps.png)

Ask an agent to build an app and it appears as an app tab or a whiteboard card. There is no localhost server to run. Apps use Hydra's UI kit and theme, keep their data in an isolated local database, and can be edited further by an agent. → [App Kit](packages/app-kit/README.md)

### Factory: how Hydra is built

![The Factory task board with tasks from To Do to Done](docs/images/factory.png)

Factory is the local task board used to develop Hydra. Each task moves from planning to implementation to review: an agent plans it in a conversation, implements it in its own git worktree with screenshots as evidence, and a separate agent writes a walkthrough of the change before it is merged. → [Factory](packages/factory/README.md)

## Packages

An npm-workspaces monorepo. Each package declares its own dependencies; npm manages them through one root lockfile.

| Package | Purpose |
| --- | --- |
| [`@hydra/browser`](packages/browser/README.md) | macOS Chromium fork with a SolidJS browser shell, native integration, build tools, and tests. |
| [`@hydra/whiteboard`](packages/whiteboard/README.md) | Whiteboard editor and read-only renderer, independent of Chromium. |
| [`@hydra/agents`](packages/agents/README.md) | Agent conversations, the browser-owned agent worker, and account connectors. |
| [`@hydra/app-kit`](packages/app-kit/README.md) | Framework, UI kit and build tools for apps that run in Hydra app tabs and cards. |
| [`@hydra/integrations`](packages/integrations/README.md) | Bundled account connectors (such as Google Workspace) and local features available to agents. |
| [`@hydra/factory`](packages/factory/README.md) | Local task board with planning, implementation and review sessions for Codex and Claude Code. |

Browser sources, overlays, patches, documentation, and scripts live in `packages/browser/`. Factory owns its application under `packages/factory/`.

## Development

Requires Node 24.11+. Native browser builds also require an Apple Silicon Mac, Xcode, and Python 3.9+.

Run these commands from the repository root:

```sh
npm ci
npm run factory            # Local task board at http://127.0.0.1:4310
npm run ui                 # Build the browser's development UI
npm run ui:watch           # Rebuild UI changes
npm run ui:reload          # Reload a running development browser
npm run design            # Standalone design-system sandbox
npm run typecheck         # Check workspaces that define a typecheck script
npm test                  # Run workspace unit tests
npm run test:templates
npm run test:patches
```

To refresh the README screenshots in `docs/images/`, run `npm run docs:screenshots`. It builds this checkout's UI and launches a headless Hydra with an isolated demo profile, local demo websites, a scripted agent and a throwaway Factory database (`packages/browser/tools/readme-screenshots.mjs`).

The browser build CLI is available through `npm run browser -- <command>`:

```sh
npm run browser -- doctor
npm run browser -- build
npm run browser:dev
npm run test:browser
npm run test:smoke
```

`npm run browser:dev` opens your stable everyday app with the existing `.local/profile` (tabs, history, and settings). Its native runtime, UI, Node executable, and agent dependencies are frozen under `.local/everyday/`, so shared builds and checkout edits cannot change the running app. The first launch installs a snapshot if none exists; subsequent launches do not build or update it.

Run `npm run browser:update` to prepare a new version from this checkout. It waits for existing native builds, uses the normal automatic build budget, and leaves the previous version installed if anything fails. For a large rebuild, use `npm run browser:update -- --allow-large-build`. An already running everyday app stays on its old version; quit it and open Hydra again (or run `npm run browser:dev`) when ready to switch. Old versions are retained; remove them only after their apps are closed. First-time signing and macOS validation can take a few minutes.

For live UI development, Factory's Run app continues to use the task's UI, or use `npm run browser -- run --dev` for the legacy shared-output launcher. The legacy launcher must be closed before rebuilding shared native code. `ui:reload` does not replace the everyday app's frozen UI; install an update to change it.

For a first Chromium checkout and build, see the [browser setup guide](packages/browser/README.md#local-build). You can also run package scripts directly with `npm run <script> --workspace=@hydra/browser`, or use `python3 packages/browser/tools/hydra.py <command>`.

### Hydra launcher

`browser:update` also installs `~/Applications/Hydra.app`, a small launcher (bundle ID `dev.hydra.Hydra.launcher`, Hydra icon) that Spotlight and Raycast find as **Hydra**. Opening it brings the running everyday Hydra to the front — restoring a minimized window, or opening one if none is open — and otherwise starts the snapshot selected by `.local/everyday/current.json` with the same profile, UI, agent runtime, and flags as `browser:dev`. It reads that pointer on every open, so updates never require reinstalling it, and it never builds; with no valid snapshot it shows an error asking you to run `browser:update`. Factory task browsers share the browser's bundle ID but not its `.local/profile`, so the launcher never activates them. It runs through `/usr/bin/python3` (Xcode Command Line Tools) without your shell, PATH, or npm; launch output goes to `.local/everyday/launcher.log`.

Run `npm run browser:launcher` from the main checkout to install or repair it without rebuilding. It is idempotent, only replaces a bundle with the launcher's own ID, and re-registers it with Launch Services and Spotlight.

Raycast lists applications from `~/Applications` by default. If **Hydra** does not appear, open Raycast Settings → Extensions → Applications, make sure `~/Applications` is among the search folders (or add it), and run **Reload Applications**. Raycast may also list the browser bundles inside `.local/everyday/builds/` or task snapshots; they open without the everyday profile flags, so disable those entries in the same settings page and use the launcher.

## Local data

The ignored `.local/` and `.logs/` directories remain at the repository root. Existing Chromium checkouts, compiled binaries, profiles, and test artifacts are reused without moving or rebuilding them. Browser scripts resolve these paths independently of your working directory.

The former root `ui/`, `tools/`, `tests/`, `overlay/`, `patches/`, and `config/` directories now live under `packages/browser/`. Existing root npm commands remain available; direct file commands should use the new path or run from the browser package directory.
