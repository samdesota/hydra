# Hydra Browser

A macOS Chromium fork with a JavaScript browser shell and DOM-embedded browser tabs. Chromium owns profiles, real tabs, navigation, and the extension runtime. Hydra builds on upstream WebUI Browser and SurfaceEmbed.

The shell uses SolidJS for a top workspace bar and vertical tab sidebar. Workspace/tab records live in HyDB with local profile persistence; Chromium retains each tab’s native navigation history. See [validation results and limits](docs/validation.md).

Drag the sidebar’s right edge to resize it, or focus the separator and use the arrow keys, Home, or End. Each window keeps its own width. Finishing a resize saves the default for new windows in HyDB; existing windows keep their widths. The initial default is 224px, with a 200–480px range that also adapts to smaller windows. Escape cancels an active drag.

Press **⌘B** or the sidebar button beside the traffic lights to collapse the sidebar; content then takes the full window width and the traffic lights hide (patch 0037, `hydraSetWindowControls`), fading back in while the sidebar peeks. Rest the pointer at the window’s left edge for 50 ms to slide the sidebar in over the content (a pointer that crosses the edge on its way out does not reveal it). It slides away 250 ms after the pointer leaves, unless one of its menus or dialogs is open, a drag is in progress, or you are typing in it. ⌘B, or the sidebar button while it is peeking, pins it open again. Collapsing is per window and is not saved. While collapsed, the sidebar is a fixed panel above the content (`ui/sidebar-collapse.ts`); only the edge strip is a top-layer popover.

Window dragging comes from CSS `app-region` (`-webkit-app-region`). In this Chromium it is inherited, and the browser combines the shell's regions in document order, with later rectangles winning. Two consequences: a top-layer popover's full-window `::backdrop` inherits its `app-region`, so a popover marked `no-drag` blocks window dragging everywhere while it is open; and an overlay meant to stay draggable (such as the peeking sidebar) must come after full-window `no-drag` content in the document. Launch with `--hydra-debug-drag-regions` to log the region list the browser actually uses (`HYDRA_DRAG_REGIONS` in the browser output).

## Keyboard shortcuts

Window-wide shortcuts are registered at runtime in `ui/shortcuts.ts`, each with a stable id (for future user configuration) and a binding of modifiers plus a physical key code, e.g. `Meta+Alt+KeyT`. Global shortcuts are sent to a native per-window table (patch 0036), which consumes the key before pages, apps or the shell receive it and reports it to the shell as a `hydra-shortcut` event, so adding or rebinding a shortcut needs no Chromium rebuild. Shell-scoped shortcuts (`scope: 'shell'`, such as ⌘F to filter tabs) apply only while the shell has focus, so pages keep the key. A DOM keydown listener handles those, and stands in for the native table in the design sandbox. `window.hydra.shortcuts` exposes `register`, `rebind`, `list`, and `display`.

| Shortcut | Action |
| --- | --- |
| ⌘T | New tab |
| ⌥⌘T | New subtab |
| ⌥⌘F | New floating window pinned to the focused tab |
| ⌘B | Collapse or expand the sidebar |
| ⌘F | Filter tabs (shell focused) |
| ⌃⌥⇧⌘T | Capture a Factory task (development builds) |

Headless DevTools key injection does not reliably pass through Chromium’s keyboard pre-handler, so headless tests dispatch `hydra-shortcut` events; the headed capture-shortcut check in `npm run test:browser -- --headed` exercises the native table end to end.

## Local build

Run the commands below from `packages/browser/` unless noted. Run `npm ci` once at the repository root to install all workspace dependencies. Root shortcuts are listed in the [monorepo README](../../README.md).

Requires an Apple Silicon Mac, Xcode, Git, Python 3.9+, and Node 24.11+ for the UI and smoke tests. The first checkout and build need substantial SSD space. Remote execution is disabled.

```sh
python3 tools/hydra.py bootstrap
python3 tools/hydra.py sync
python3 tools/hydra.py apply
python3 tools/hydra.py configure
python3 tools/hydra.py build
python3 tools/hydra.py run --dev
```

`--dev` compiles Solid TSX and bundles the npm dependencies and loads it under the trusted WebUI origin. Run `python3 tools/hydra.py ui` after editing, then `node tools/reload-ui.mjs` to reload the shell without compiling C++. `node tools/ui.mjs --watch` automates transpilation. Omit `--dev` to use packaged resources. The development loader accepts only the named Hydra resources and is compiled only when the `hydra_dev_ui` GN flag is on; see [Development build flag](#development-build-flag).

Build output, profiles, and Chromium source live in ignored `.local/` at the monorepo root. The Chromium checkout itself is stored outside the repository, in `~/.hydra/chromium` (override with `HYDRA_CHROMIUM_DIR`), and `.local/chromium` links to it. Chromium's TypeScript build resolves packages from every parent `node_modules` folder, so a checkout inside the repository would compile against Hydra's npm dependencies. `bootstrap` creates the link; run `python3 tools/hydra.py relocate` once to move an older in-repository checkout (an instant rename on the same volume). `sync`, `configure`, and `build` refuse a checkout with a `node_modules` folder above it. Commands and browser diagnostics go to root `.logs/`. These locations stay the same when running commands from this package. Normal launches use a dedicated Hydra profile and request Chromium session restoration.

The build wrapper enables Siso's fast local mode and prepares Blink bindings with one outer job. Each generator already uses a CPU-sized worker pool; the prepass avoids multiplying those pools on a single Mac. The main C++ build retains normal parallelism.

Development launches use debugging port `9222`. If it is in use, set
`HYDRA_DEBUG_PORT` to another nonzero port for **both** commands:

```sh
HYDRA_DEBUG_PORT=9333 python3 tools/hydra.py run --dev
HYDRA_DEBUG_PORT=9333 node tools/reload-ui.mjs
```

Fully quit Hydra before changing its launch port.

## Development signing

Use a persistent Apple Development signing identity to retain Keychain approvals across native rebuilds:

```sh
security find-identity -v -p codesigning
python3 tools/hydra.py signing CERTIFICATE_SHA1
python3 tools/hydra.py sign
python3 tools/hydra.py run --dev
```

The identity fingerprint is saved only in ignored root `.local/signing.json`; its private key stays in your macOS Keychain. Full `build` and `run` commands automatically prepare and verify the signed app. Quit Hydra before replacing a signed native build. UI-only reloads require no re-signing.

The signed app lives in `~/Library/Caches/Hydra/Development/Hydra.app`, outside synced Documents folders whose Finder metadata can invalidate signatures. Component-build libraries are linked to the original build output. The existing root `.local/profile` is reused. This is local development signing, without distribution notarization or hardened-runtime changes. Choose **Always Allow** once if Keychain asks about the newly signed app.

## Code layout

- `ui/`: Solid components, HyDB schema, HyApp commands, profile persistence, and tab coordination.
- `overlay/chrome/browser/resources/webui_browser/hydra/`: styles, native API adapter, split-pane layout, and generated packaged shell.
- `overlay/chrome/browser/ui/webui_browser/hydra/`: development loading, crash recovery, and native tab identity bridge.
- `overlay/chrome/browser/sessions/hydra_tab_identity.h`: UUID storage and restoration on native tabs.
- `patches/`: ordered, purpose-specific changes to upstream files.
- `upstream.json`: pinned Chromium and depot_tools revisions.
- `config/args.gn`: local component-build configuration.
- `config/args.release.gn`, `config/release.json`: distribution build configuration, and Hydra's version, GitHub repository and signing team.
- `tests/extension/`: unpacked extension compatibility probe.

The trusted shell exposes `window.hydra`. `hydra.tabs` can list, create, activate, navigate, close, and retrieve the DOM surface of a real tab. `hydra.layout.split(leftId, rightId, ratio)` arranges two existing surfaces; `single()` restores ordinary tab switching. Website content cannot access this API.

The upstream `cr-tab-webview` element is our initial embedded-tab component. Its DOM node stays attached while CSS controls its position and visibility. Menus use ordinary HTML dialogs above the embedded surfaces.

## Development build flag

The GN flag `hydra_dev_ui` compiles the native development paths: `--hydra-ui-dir` (shell resources from disk, the local Factory connection and the `hydraTestExternalLink` test handler) and `--hydra-agent-runtime` (which `node` and `worker.mjs` run). It defaults to on, and to off when `is_official_build = true`. With it off, Hydra ignores both switches and uses only the UI and agent runtime inside the app bundle.

`config/args.gn` leaves it on, and one native build serves development, Factory tasks and the everyday app. The everyday launcher passes both switches, so **everyday builds include these paths**, and anyone who controls the app's launch arguments can use them. A build for distribution must turn the flag off: set `is_official_build = true` or `hydra_dev_ui = false`.

## Release build

A release is a self-contained `Hydra.app` that needs no repository, `.local/`, `node_modules` or launch switches. It builds in `out/Release` with `config/args.release.gn` (official, non-component, with symbols), so the development build in `out/Hydra` stays intact.

```sh
python3 tools/hydra.py apply                 # once, as for a development build
python3 tools/hydra.py configure --release
python3 tools/hydra.py build --release       # compiles, then packages; a first build takes hours
python3 tools/hydra.py package               # packages again without compiling
```

The result is `.local/release/<version>/`: `Hydra.app`, `symbols/` (dSYMs; keep them to symbolicate crashes) and `release.json`. This app is **not signed or notarized**, so Gatekeeper blocks a downloaded copy; `release` below signs its own copy.

- **Version:** set `version` in `config/release.json` for each release. It becomes `CFBundleShortVersionString`. `CFBundleVersion` is the number of commits in `HEAD`'s history, which grows with every commit to `main`; release from `main` only. `HydraCommit` holds the full SHA. The framework keeps Chromium's own version. A version already packaged from another commit is refused.
- **Uncommitted changes** are refused. `--allow-dirty` makes a test build and marks its commit `-dirty`.
- **Checks:** packaging fails if the app links outside itself or macOS, has a symlink that leaves the bundle, contains a path from this machine, or contains the development switches or Factory address.
- **Differences from development:** the profile is `~/Library/Application Support/Hydra`, Settings › Modules uses the `modules` folder on `main` of the public repository instead of this checkout, and Integrations is hidden unless the user set up their own Google client. It refuses a profile that a newer release last used.
- **PGO** is off (`chrome_pgo_phase = 0`), because `sync` does not fetch profiles.

Test the packaged app, not the one in `out/Release`:

```sh
export HYDRA_TEST_BINARY=/absolute/path/to/Hydra.app/Contents/MacOS/Hydra
node tools/smoke.mjs --packaged
node tools/smoke.mjs --release    # no feature flags, development switches ignored, agent worker starts, no repository features
npm run test:downgrade            # an older build leaves a newer profile untouched
```

## Publish a release

Releases are built, signed and notarized on this Mac. GitHub only hosts the result: `release` fills a **draft** release, then pushes the tag `v<version>`.

```sh
python3 tools/hydra.py release 0.1.0 --draft-only   # everything except the tag
python3 tools/hydra.py release 0.1.0                # finishes: checks the draft, then pushes the tag
```

Run it on a clean `main` that is pushed to origin, after committing the new `version` in `config/release.json`. Use `--draft-only` first to test the DMG from the draft, because pushing the tag publishes. Before building, it reports everything missing from the setup below.

Results are in `.local/release/<version>/dist/`: the signed app, `Hydra.dmg` for people (the same name in every release, so the [download link](https://github.com/samdesota/hydra/releases/latest/download/Hydra.dmg) never changes), `Hydra-<version>.zip` for Sparkle updates, and `release.json` with sizes, SHA-256s and the Sparkle signature. Every command logs to `.logs/`.

**After a failure, run the same command again.** Finished steps are recorded in `dist/state.json` and skipped while their outputs are intact. An interrupted notarization continues the same submission. The retry releases the commit that was packaged, even if `main` has moved. To start over from a newer commit, delete `.local/release/<version>` (this includes its symbols), and only if that version was never published.

Before notarizing, the signed app must pass `smoke.mjs --release` and start its bundled Node, Codex, Claude and native modules. The hardened runtime breaks code only when it runs, so a valid signature alone proves little. Chromium's own entitlements are used for the app and helpers, `config/node-entitlements.plist` for Node, and the vendor's for other tools.

### What GitHub does with the tag

`.github/workflows/release.yml` runs `tools/publish_release.py` for a pushed `v*` tag. It holds no signing secrets. It finds the draft, then checks that its `release.json` names the tagged commit and version, that the DMG and zip match their sizes and SHA-256s, that the zip carries a valid Sparkle signature, and that the build number is higher than every published one. Then it attaches a new `appcast.xml` and publishes the release as the latest. Any mismatch fails the run and leaves the draft unpublished.

**Release notes** are the draft's description on GitHub. Edit it before you push the tag.

### Updates in the app

A packaged Hydra checks `releases/latest/download/appcast.xml` daily with [Sparkle](https://sparkle-project.org) (`tools/sparkle.py` pins the version). It offers the highest build, asks before installing, and restarts. People can also use **Hydra › Check for Updates…** or Settings › Updates. Updates are off in development builds and with `--user-data-dir`, because Sparkle reopens the app without its arguments.

Hydra quits normally for an update: the agent worker gets up to six seconds to finish accepted writes, and running agent turns stop. `npm run test:update` proves this on a private copy with its own profile, a throwaway key and a local feed. It shows a Hydra window for under a minute.

### One-time setup

1. **Certificate:** create a *Developer ID Application* certificate in Xcode › Settings › Accounts › Manage Certificates. It must belong to `team_id` in `config/release.json`. If that team has several, set `HYDRA_DEVELOPER_ID` to the SHA-1 from `security find-identity -v -p codesigning`.
2. **Notarization:** create an [app-specific password](https://support.apple.com/102654), then store it in your Keychain (the command asks for it):
   ```sh
   xcrun notarytool store-credentials hydra-notary --apple-id YOUR_APPLE_ID --team-id U33G93KH8Y
   ```
3. **Sparkle key:** the private half of `sparkle_public_key` in `config/release.json` must be in your Keychain; `release` refuses any other key. It was created on the first release Mac. Back it up from there, move the file to a password manager and delete it: **without this key, installed copies can never accept another update.** `release` downloads Sparkle's tools on its first run.
   ```sh
   ../../.local/tools/sparkle-2.11.1/bin/generate_keys --account hydra -x /path/to/private-backup   # back up
   ../../.local/tools/sparkle-2.11.1/bin/generate_keys --account hydra -f /path/to/private-backup   # another Mac
   ```
4. **Tools:** `brew install create-dmg` and `gh auth login`. The first DMG asks to let your terminal control Finder, which arranges the window.

Choose **Always Allow** when Keychain asks about `codesign` or `sign_update`. The checks before the build trigger both prompts.

### Check on a clean Mac

Signing problems often hide on the Mac that built the app. In a macOS VM without Hydra, download the DMG from the draft in a browser, open it, drag Hydra to Applications and launch it. There must be no warning beyond the usual "downloaded from the Internet" question. Then:

```sh
spctl -a -vv /Applications/Hydra.app
spctl -a -vv -t open --context context:primary-signature ~/Downloads/Hydra.dmg
stapler validate /Applications/Hydra.app      # stapler needs Xcode's command line tools
stapler validate ~/Downloads/Hydra.dmg
```

## Development task capture

Run `npm run factory` from the repository root alongside Hydra in `--dev` mode. **Hyper+T** (Control+Option+Shift+Command+T) opens the macOS screenshot picker, then asks for a description. Factory generates a task using your signed-in Codex CLI and saves the screenshot with it. See [Factory setup](../factory/README.md#capture-widget). The development network permission is restricted by CSP to `http://127.0.0.1:4310` and is compiled only with [`hydra_dev_ui`](#development-build-flag).

After rebuilding the native changes, relaunch Hydra once. Widget-only changes can use the usual UI reload. With Factory running, `FACTORY_SMOKE=1 npm run test:browser` also checks the real shell-to-Factory connection.

## Design system sandbox

```sh
npm run design          # http://127.0.0.1:4173, rebuilds and reloads on edits
npm run design:build    # static output in .local/design-system-build/
npm run typecheck
```

The shared design system lives in `ui/design-system/`: semantic light/dark color tokens, typography and spacing tokens, shared Solid controls, icons, and persisted light/dark/system preferences. The default is slate blue. Each workspace stores its own emoji and hue; its tab retains that color even when inactive, and the selected workspace tints the shell. Use the workspace dropdown’s **Edit workspace…** action (or double-click its tab) to change its name, choose an emoji, and preview a 0–359° hue with five presets and reset. Save commits all three together; Cancel discards the preview. The emoji picker supports search, arrow-key navigation, and pasting any single emoji, including skin tones and joined sequences. Existing profiles inherit their previous global hue and retain the grid icon until customized. Surface, border, text, and accent tokens use a shared `--ds-hue` with OKLCH lightness/chroma; status and avatar colors keep their semantic meaning. `components.css` includes the tokens; import it once alongside components from `ui/design-system/index.ts`. Call `createTheme()` inside the root Solid component to initialize the theme and clean up its listeners on disposal. The native shell uses `createTheme(app, workspaceHue)` with its shadow host and selected workspace’s hue accessor; preferences also update across browser windows. The standalone sandbox still uses `hue()` and `setHue()` for its own component-preview preference.

`ui/sandbox/` presents interactive specimens and a miniature workspace preview. It includes button variants and states, labeled inputs and validation, selects, textareas, switches, checkboxes, segmented controls, sidebar items, badges, avatars, empty states, dialogs, and dismissible toasts. Dialogs use native modal focus handling, Escape dismissal, and focus restoration; segmented controls support arrow keys, Home, and End.

The native prototype uses the same components, tokens, dialogs, and appearance controls as the sandbox. The Settings button at the bottom of the sidebar controls global light/dark/system mode; workspace editors control emoji and hue, persisted in the Chromium profile across restarts. The sandbox remains a standalone visual review surface with demo workspace actions; its preferences belong to its localhost origin. The sandbox requires no Chromium rebuild, no new packages, and no external assets. Set `HYDRA_DESIGN_PORT` to use a different loopback port.

Verified in the browser: both themes and persistence after reload, live field validation without losing focus, switches/checkboxes, dialog validation/submission/Escape/focus restoration, keyboard segmented selection, toast dismissal, component filtering, workspace preview navigation, and a 390px layout without page overflow. Typechecking and the static build pass.

## Workspace state

Before changing anything saved, read [Saved data and upgrades](docs/migrations.md).

`ui/model.ts` defines `workspaces(id, name, position, emoji, hue)` and `tabs(id, workspaceId, url, title, position)`. IDs are UUIDs. Tab creation, renaming, moving between workspaces, closing, and navigation updates use HyApp commands; Solid reads through its gateway bindings. Drag a sidebar tab onto a workspace to move it. The URL bar is intentionally deferred; new tabs use Chromium’s new-tab page.

Workspace tabs form a contiguous strip along the bottom of the window, with an accent line marking the selection. The address bar sits at the top beside the native window controls. Hover or keyboard-focus a workspace tab to reveal its caret menu, which opens upward. Edit its name, emoji, and hue there or double-click the tab. Removing a workspace moves its tabs to a destination you choose, preserving native pages and history; the last workspace cannot be removed. The move and removal commit atomically under the profile lock, including tabs added concurrently from another window.

HyDB’s bundled persistent adapters require Node, which is not exposed to the shell. The local repository therefore stores a versioned snapshot in profile-scoped IndexedDB, uses HyDB for queries and transactional commands, and publishes only after the IndexedDB transaction completes. Web Locks serialize writes across windows, and BroadcastChannel refreshes their views. Each command materializes a fresh HyDB view; this is a simple first implementation, not an optimized large-dataset storage adapter. This does not yet provide cross-device transport or offline conflict resolution.

Chromium stores each UUID as `extra_data["hydra.tabId"]` in session records, including full session rebuilds and recently closed tabs. Restore hooks reattach that UUID before the shell reconnects. Live tab handles and selection remain local. Unloaded records are opened on demand; existing native tabs keep their back/forward history. Missing session history cannot be recovered from a URL alone.

`apply` and `build` automatically generate the packaged UI from the lockfile-installed dependencies. Generated bundles are ignored by Git. Edit `ui/`, not the generated `overlay/.../hydra/shell.ts` or `shell.css`. Shell layout lives in `ui/shell.css`, which bundles the shared component styles. `ui:watch` observes shared components recursively. The Solid compiler registers static templates with a single private Trusted Types policy shared across modules; dynamic HTML templates are rejected and Chromium’s CSP remains unchanged. For a packaged UI update after editing, run `python3 tools/hydra.py build`; it safely refreshes the generated resources in the applied checkout. Changes to native overlays or patch definitions still require:

```sh
python3 tools/hydra.py unapply
python3 tools/hydra.py apply
python3 tools/hydra.py build
```

## Validation

For custom agent screenshots and UI interaction, see [Headless browser automation](docs/headless-automation.md).

```sh
npm run typecheck
npm test
npm run test:templates
python3 -m unittest discover -s tests -v
node --test tests/devtools-endpoint.test.mjs
node tools/workspace-smoke.mjs
node tools/workspace-smoke.mjs --packaged
node tools/smoke.mjs
node tools/smoke.mjs --packaged
node tools/favicon-smoke.mjs
```

The sidebar retains the last real favicon while navigating within the same origin (scheme, hostname, and port), including pages that supply no replacement. Moving to a different origin clears the retained icon. This uses native favicon-validity metadata and requires rebuilding Chromium after applying the native overlay and patch. Retained icons stay in memory and are cleared when a tab closes.

The favicon smoke test checks same-origin retention with a delayed replacement, cross-origin clearing, live page icons, icon changes and navigation, broken-image and missing-icon fallbacks, live pages never borrowing an icon stored for a reused address, and extension manifest icons, then captures light/dark screenshots. Use `--binary /absolute/path/to/Chromium` to test a worktree UI against an existing native build, or `--one-password /absolute/path/to/extension/version` to check an installed 1Password extension in a fresh profile. `--package` tests the minified packaged UI bundle through the development loader; it does not verify the native packaged-resource loading path.

The smoke and workspace test harnesses run **headlessly by default**: the actual compiled Hydra browser renders its shell, embedded pages, and screenshots without displaying windows or activating the macOS app. Each run uses an isolated profile and local test pages; the smoke suite also loads the probe extension. The default tests the development loader; `--packaged` tests bundled resources and the normal resource-loading path. Results, screenshots, browser output, and DevTools events are saved in timestamped `.logs/smoke-*` and `.logs/workspaces-*` directories. Build timing records are in `.logs/commands.jsonl`.

To display test windows, explicitly pass `--headed` (commands below run from the repository root):

```sh
npm run test:smoke -- --headed
npm run test:browser -- --headed
npm run test:smoke -- --packaged --headed
```

The workspace suite skips the native capture-shortcut check in headless mode because it can open the macOS screenshot picker. The skip and reason are recorded in `results.json`; use `npm run test:browser -- --headed` for that desktop check. Packaged runs omit it because the shortcut is development-only. `--skip-capture-shortcut` remains available for headed runs.

Tests use Chromium's mock Keychain; ordinary launches use the real macOS Keychain and may request access. Extension popups, side panels, keyboard commands, and tab fullscreen are exercised headlessly. Headed smoke tests activate the test app for native focus checks. `--skip-native-focus` disables that activation and records a skipped popup check; it is not a full passing run. `--pause-on-failure` requires `--headed` and leaves a failed smoke-test browser open for inspection.

Test and automation browsers (`tools/test-browser.mjs`, `tools/app-icon.mjs`, the favicon smoke) never run from the shared `.local/chromium/src/out/Hydra`: a process there blocks shared rebuilds. `tools/test_runtime.py` copies the current shared build into an immutable copy-on-write snapshot under the main checkout's `.local/test-runtimes/` (after each shared rebuild: a few seconds to copy plus about a minute while macOS validates the new libraries once; reused otherwise; unused older snapshots are removed) and returns its executable, also from task worktrees. While a shared build is running, the newest existing snapshot is used. Set `HYDRA_TEST_BINARY` to an absolute executable path to test against a separately built Hydra binary; a path inside the shared output is mapped into the snapshot. Development runs still bundle this worktree's UI; packaged runs use the chosen binary's bundled UI. Rebuild native changes before treating those runs as verification of them.

Launch test browsers with `spawnBrowser(args, options)` from `tools/test-browser.mjs` rather than `spawn` directly. It starts a detached watchdog that terminates the browser when the launching process exits or is killed, so headless instances cannot outlive their harness.

## Updating Chromium

```sh
python3 tools/hydra.py check-update FULL_COMMIT_SHA
```

This fetches the candidate and tests the complete patch series against it without switching the checkout. It reports patch compatibility separately from build validation.

To promote a candidate: unapply Hydra, change `upstream.json`, sync, apply, configure, build, and run smoke tests. Keep the old pin until those checks pass. Changes to Chromium files should be captured as small patches; Hydra implementation belongs in `overlay/`.

`apply` and `unapply` preflight the complete series, refuse to overwrite existing overlay files, and preserve unrelated checkout edits. Unapply before changing patch definitions. If editing copied Hydra files directly in `.local/chromium/src`, preserve those edits in `overlay/` before reconciling the applied copy.

See [the architecture plan](PLAN.md) and [build research](docs/macos-build-research.md). WebUI Browser remains experimental upstream; compatibility is established by tests, not by enabling its feature flag.

## External links

On macOS, HTTP(S) links delivered by other applications open a frameless workspace chooser before creating a tab. Choose with a click or arrow keys and Enter; Escape/Cancel dismisses the current link. Repeated clicks queue in the same chooser, including duplicate URLs. Workspace names and theme come from the existing profile, with live workspace updates. Web notification clicks that open a page (service worker `clients.openWindow()`) use the same chooser; cancelling it makes the site's `openWindow()` call fail. Internal page links and non-web OS launches retain Chromium's handling.

The chooser commits a tab UUID and workspace to the profile repository before native insertion. Native routing reuses the most recently active Hydra window for that profile, including windows on another desktop; it creates a browser only if none exists. This avoids Chromium's `FindTabbedBrowser` filter, which misses Hydra because `WebUIBrowserWindow::IsOnCurrentWorkspace()` is currently unimplemented. Startup OS requests retain Chromium's existing profile-loading queue.

After rebuilding native patches, run `npm run test:external-links --workspace=@hydra/browser` from the repository root. The isolated headless test exercises the native chooser through a development-only bridge, checks cancellation, keyboard selection, workspace updates, queued duplicates, window reuse, and a service worker notification click (dispatched through the development-only `hydraTestNotificationClick` bridge), and captures light/dark screenshots. On macOS, add `-- --os-links` to send real URL Apple Events directly to the isolated test process; add `--cold-start` as well to start without a browser window and verify that choosing a workspace creates one. These tests do not change the system's default-browser registration.

## Measuring development build and startup time

To measure a **forced fresh runtime snapshot without C++ compilation**, run:

```sh
python3 packages/browser/tools/measure-task-startup.py --repository /absolute/path/to/hydra --packaged
```

This deliberately forces a new snapshot instead of taking the normal shared-runtime
reuse path. An existing signed-library cache can reduce its signing time. It uses
the real task runtime operations: acquire the shared build lock, APFS
clone the existing runtime dependencies to a new location, release the lock,
sign the new copy with the repository's configured identity, and write its
snapshot manifest. It then measures the first launch of that **new copy**, followed
by a relaunch of the same copy/profile. It never compiles, synchronizes sources,
or changes the current task/everyday app pointers. It signs only its private copy.

Results and the retained runtime live in `.logs/task-startup-timing-*/`.
`results.json` separates lock wait, snapshot, signing, manifest creation, and first
launch, and reports their sum as `freshTaskSeconds` (not including probe setup,
UI bundling, or browser teardown). Startup has a five-minute deadline per launch.
`--packaged` uses the native build's bundled UI; omit it to bundle this worktree's
UI, which requires its dependencies. Both modes use an isolated profile and mock
Keychain, and default to headless. The runtime is retained for inspection and
relaunch comparisons; remove that particular artifact directory when finished.


Set `HYDRA_TIMINGS=1` on the invoking process (including `npm run factory` for
Factory's Run app action) to print `HYDRA_TIMING` JSON records to its output.
For example:

```sh
HYDRA_TIMINGS=1 npm run browser:update
HYDRA_TIMINGS=1 npm run browser -- run --dev
```

Records contain elapsed monotonic seconds, status, and process ID. Stages cover
build-lock waiting, source synchronization, native commands (including GN,
preview, compilation/linking, and individual signing commands), runtime snapshot
copying and validation, aggregate runtime signing, and legacy signature preparation
and verification. Command records include their arguments and log path. Nested
stages overlap; do not sum all records. `command.browser` measures the entire
browser process lifetime, **not startup**. Skipped stages produce no record.
Signing policy and macOS settings are unchanged.

For comparison, measure only startup of an **already-existing runtime** with:

```sh
node packages/browser/tools/measure-startup.mjs
# Use an already-built app's packaged UI, without building this worktree's UI:
HYDRA_TEST_BINARY=/absolute/path/to/Chromium.app/Contents/MacOS/Chromium \
  node packages/browser/tools/measure-startup.mjs --packaged
```

The probe launches headlessly twice in its own profile: first with a fresh profile,
then reusing that profile. It records time from process spawn to a responsive
DevTools connection and to Hydra's shell-ready signal in
`.logs/startup-timing-*/results.json`, alongside browser and CDP logs. Both times
are cumulative, sampled at roughly 150 ms intervals; they include probe overhead.
It closes only the browser it starts. `--headed` is available for explicit desktop
measurements. The default builds this worktree's UI before timing; `--packaged`
measures the selected binary's bundled UI instead.

These are fresh/reused **profile** measurements, not cold/warm macOS cache tests.
They use a mock Keychain and do not measure permission prompts or restored user
sessions. Startup includes macOS loading/validation and Chromium initialization;
these timings alone cannot attribute delay specifically to macOS validation.
