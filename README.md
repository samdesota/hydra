# Hydra

An npm-workspaces monorepo for the Hydra browser and Factory development tools.

## Packages

| Package | Purpose |
| --- | --- |
| [`@hydra/browser`](packages/browser/README.md) | macOS Chromium fork with a SolidJS browser shell, native integration, build tools, and tests. |
| [`@hydra/factory`](packages/factory/README.md) | Local task board, editor, and interactive Codex planning sessions; build and review workflows will follow. |

Browser sources, overlays, patches, documentation, and scripts live in `packages/browser/`. Factory owns its application under `packages/factory/`. Each package declares its own dependencies; npm manages them through one root lockfile.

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

The browser build CLI is available through `npm run browser -- <command>`:

```sh
npm run browser -- doctor
npm run browser -- build
npm run browser:dev
npm run test:browser
npm run test:smoke
```

`npm run browser:dev` opens your stable everyday app with the existing `.local/profile` (tabs, history, and settings). Its native runtime, UI, Node executable, and agent dependencies are frozen under `.local/everyday/`, so shared builds and checkout edits cannot change the running app. The first launch installs a snapshot if none exists; subsequent launches do not build or update it.

Run `npm run browser:update` to prepare a new version from this checkout. It waits for existing native builds, uses the normal automatic build budget, and leaves the previous version installed if anything fails. For a large rebuild, use `npm run browser:update -- --allow-large-build`. An already running everyday app stays on its old version; quit and run `npm run browser:dev` when ready to switch. Old versions are retained; remove them only after their apps are closed. First-time signing and macOS validation can take a few minutes.

For live UI development, Factory's Run app continues to use the task's UI, or use `npm run browser -- run --dev` for the legacy shared-output launcher. The legacy launcher must be closed before rebuilding shared native code. `ui:reload` does not replace the everyday app's frozen UI; install an update to change it.

For a first Chromium checkout and build, see the [browser setup guide](packages/browser/README.md#local-build). You can also run package scripts directly with `npm run <script> --workspace=@hydra/browser`, or use `python3 packages/browser/tools/hydra.py <command>`.

## Local data

The ignored `.local/` and `.logs/` directories remain at the repository root. Existing Chromium checkouts, compiled binaries, profiles, and test artifacts are reused without moving or rebuilding them. Browser scripts resolve these paths independently of your working directory.

The former root `ui/`, `tools/`, `tests/`, `overlay/`, `patches/`, and `config/` directories now live under `packages/browser/`. Existing root npm commands remain available; direct file commands should use the new path or run from the browser package directory.
