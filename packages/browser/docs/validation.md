# Hydra validation

## FAC-159 Chromium 160.0.8168.0 update — November 17, 2026

Upstream moved from `1fab7d27` to `6b1c45b8` (160.0.8168.0). The series was rebased in a scratch repository and every patch regenerated so it applies strictly (no fuzz); `check-update` passes. 35 patches remain:

- Dropped 0029 (extension install window): upstream's `ExtensionsContainer::From` is null-safe and the WebUI container implements the IPH hook.
- Trimmed 0007, 0009, 0018, 0031 and 0034 where upstream landed the same fix or removed the code.
- Hand-ported 0010, 0016 and 0025 onto restructured upstream code. Ported 0017, 0022 and the external-link overlay to `ui::mojom::WindowOpenDisposition`.
- The tab-strip `Tab` gained `last_active` (`TimeTicks`, an int64 BigInt in JS). DevTools and JSON cannot serialize it, so `api.ts` now drops it from Hydra's tab objects.
- Chromium's TypeScript build resolved Hydra's root `node_modules` (`undici-types`) because the checkout sat inside the repository. The checkout now lives at `~/.hydra/chromium`, linked from `.local/chromium`; `hydra.py relocate` moves an existing one and builds refuse an in-repo checkout.
- Chromium now refuses fullscreen to an unfocused view (`SuppressFullscreenFromUnfocusedView`). Embedded pages report the shell window's focus, which a headless window never has, so the headless smoke and whiteboard-browser harnesses disable that feature.

Results:

- Full native build succeeds (about 3.5 hours from a clean output), including packaging and signing. GN, all 95 Python tests, typecheck and the template tests pass.
- All 19 smoke checks pass in development and packaged mode. Workspace: 21 pass, 1 expected skip, in both modes. A first development run hit a pill scrolled partly off-screen; the re-run passed.
- FedCM, DevTools endpoint and external-link suites pass. Favicons pass (7/7) headless; screenshots inspected.
- Whiteboard browser: 6 checks pass, then "unmodified pinch must not change the board" fails. It fails identically against the 157 binary, so it is not a regression.
- Every other browser suite was then run headless on 160, and each failure was re-run against the 157 binary:
  - Pass on 160: subtabs, split panes, tab lifecycle/reorder/names/folders/sections, sidebar divider, floating windows, agent panes/browser, epub, spelling settings, whiteboard emoji/files/pdf/selection/migration. tab-sections and whiteboard-selection each failed once and passed on re-run.
  - Regressions found and fixed:
    - **app-keepalive.** `BlockingFocusWithoutUserActivation` is now stable, so `focus()` in the cross-origin app iframe needs a user gesture. Only the test changed, to type with one; app frames were not granted focus.
    - **sidebar-layout.** Upstream's `<webui-browser-extension>` replaced `extensionId` with an `actionId` union, so the shell listed no extensions in the menu or Favorites. `ui/extensions.ts` reads `actionId.extensionId`. The suite now passes 18 checks, then stops at the same workspace-hue assertion as 157.
  - Fail identically on 157 (not regressions): permission (requires `--headed`), whiteboard, whiteboard tables/mindmap/markdown-images/conversations and spelling (test bundles cannot resolve `hydra:pdf-runtime`), navigation, address bar, startup, agent app, spelling composer, whiteboard clipboard.
  - new-tab: 157 fails at the first launcher focus; 160 gets further and fails a later launcher-selection assertion. There is no passing baseline to compare against.
- Headed runs (display awake): smoke 19/19 with Chromium's unfocused-fullscreen rule left on, favicons 7/7, sidebar layout 19/19, workspace 22/22 with no skips, permissions 2/2. The whiteboard-browser pinch check fails identically headed on 157.
- Headed shell startup over three runs each: 157 at 750–800 ms, 160 at 829–857 ms (about 60 ms slower). Earlier headed timeouts came from a sleeping display: macOS marked the window occluded about 2 s after launch, which stalls `requestAnimationFrame`.

## FAC-94 navigation crash — November 11, 2026

Patch 0028 prevents SurfaceEmbed attachment from recreating renderer or widget views for a main frame marked for replacement after renderer termination. Normal shutdown leaves `IsCrashed()` false, so the existing attachment guard does not cover it. Navigation now owns replacement of the terminated frame; Chromium's frame-token assertions remain intact.

- A test-only normal-shutdown injection, followed by shell reload and `hydra.tabs.navigate`, reproduced the reported `GetReplacementFrameToken` assertion and stack. The identical sequence passed with the patch. This establishes a reproducing lifecycle; the original user's preceding actions remain unknown. Diagnostic hooks are not included in the patch.
- Recompiled and linked the affected `libcontent` component in an isolated worktree runtime, then rebuilt it without diagnostic hooks. The added `AttachAfterNormalRendererExitThenNavigate` browser-test translation unit compiles. The full `content_browsertests` executable was not built or run; unchanged native components were reused from the pinned build.
- The recovery/navigation subset passes in development and packaged-resource modes, including surviving page state, same-site and cross-site navigation, back/forward history, and native tab identity. Recovery screenshots were inspected.
- All 28 patches apply in order to the pinned sources; all nine patch-safety tests pass.
- Full development and packaged smoke runs stop at an existing accessibility assertion: `.workspace-preview` has an accessible name on a generic container. The original binary fails at the same check. These full suites are not reported as passing.

## Headless harness defaults — October 7, 2026

Both browser harnesses now use unified Chromium headless mode by default. `--headed` opts into desktop windows; the development capture-shortcut check is explicitly skipped headlessly. Headless smoke coverage still includes extension popups, side panels, simulated IME input, keyboard commands, resizing, fullscreen, and shell crash recovery.

- All 18 development smoke checks and all 18 packaged smoke checks passed.
- All 17 development workspace checks passed, with one recorded capture-shortcut skip. Restart and multiple-window checks passed. A repeat with macOS window observation recorded zero visible windows and zero test-app activations in 252 samples across both browser processes.
- Inspected the development smoke screenshot: shell and both live split panes render together.
- Seven launch-configuration checks passed, including headed selection and rejecting headless `--pause-on-failure`. Actual headed desktop checks were not run during this task.
- The packaged workspace run failed at the sidebar-resizer check: the available binary's bundled UI lacks `.sidebar-resizer`. Development runs use this worktree's freshly bundled UI and pass that check. Packaged workspace validation needs a refreshed native build; it is not reported as passing.

Runs used the existing Hydra Chromium 157.0.8086.0 binary via `HYDRA_TEST_BINARY`; no native code changed. The first development workspace run also exposed a timing-sensitive assertion that counted unrelated tab reconciliation as a resize write. It now checks that saved sidebar preferences stay unchanged during drag/cancel, while retaining the save-on-release assertion.

## Workspace actions — October 5, 2026

The sidebar no longer repeats the workspace title. Workspace tabs reveal a caret on hover or keyboard focus, with a top-layer menu for rename and removal. Double-click also opens rename. Inactive workspace menus do not change selection. Removal moves tabs to a chosen destination before deleting the workspace; the final workspace is protected. No native patches were added.

- Typechecking and all seven repository tests pass. New tests cover concurrent tab writes during removal, stale rename rejection, invalid destinations, and atomic rollback after a disk failure.
- All 13 [development browser checks](../../../.logs/workspaces-2026-10-05T22-54-47.742Z/results.json) pass, including hover visibility, Escape focus restoration, inactive rename, double-click rename, and removal across windows without changing live native tab identity.
- The native build and all 13 [packaged browser checks](../../../.logs/workspaces-2026-10-05T22-56-14.275Z/results.json) pass with the same coverage.
- Inspected the caret menu above a live page and the removal destination dialog in native Chromium.

## Shared design system integration — October 5, 2026

The native shell now uses the shared Solid component library, slate-blue defaults, light/dark/system themes, and a customizable hue. The appearance controls sit below the tab sidebar; preferences survive shell reloads and browser restarts and propagate across windows in the same Chromium profile. Shell CSS bundles the shared tokens and components into the existing resource. The upstream patch series is unchanged.

- Native packaged build succeeds, including Chromium's CSS correctness and TypeScript checks. Generated CSS retains esbuild formatting with only quote-style and rule-spacing checks exempted.
- Typecheck, the standalone sandbox build, four repository tests, and two Trusted Types tests pass. The shared compiler runtime creates one private policy across component modules, admits only registered static templates, and rejects dynamic template input.
- Ten native workspace checks pass in [development](../../../.logs/workspaces-2026-10-05T22-36-35.516Z/results.json) and [packaged mode](../../../.logs/workspaces-2026-10-05T22-40-36.255Z/results.json), covering theme/hue controls and hit testing over live pages, persistence, cross-window preferences, and the existing workspace/identity/history behavior. The packaged run also submits the shared workspace dialog and verifies the saved record.
- All 18 [packaged browser regression checks](../../../.logs/smoke-2026-10-05T22-41-07.578Z/results.json) pass without exclusions, including native extension popups and side panels, input, resizing, fullscreen, split views, reload, and crash recovery.

Inspected the default blue shell, the workspace dialog, and custom hues in both themes. Browser page surfaces remain attached throughout presentation changes.

![The integrated browser shell](../../../.logs/workspaces-2026-10-05T22-40-36.255Z/solid-workspace.png)

## Solid workspace shell — October 5, 2026

The shell now renders a SolidJS workspace bar and vertical tab sidebar. Native browser identity is joined to HyDB records through a UUID saved in Chromium session metadata. The URL bar remains deferred.

- Native build and Chromium resource checks pass.
- `npm run typecheck` passes; four repository tests cover reopen, distinct duplicate-URL identities, concurrent writers, failed durability, and invalid references.
- All 18 existing browser regression checks pass with the new shell (the old address-bar check is replaced by checking that the minimal shell omits it). [Results](../../../.logs/smoke-2026-10-05T20-19-36.154Z/results.json).
- Nine workspace checks pass in both development and packaged mode: tab movement, independent selections with concurrent writes across two windows, workspace creation/rename, empty state, duplicate URLs, HTML dialogs, shell reload, closing a duplicate, and full browser restart. [Development](../../../.logs/workspaces-2026-10-05T20-20-15.097Z/results.json), [packaged](../../../.logs/workspaces-2026-10-05T20-20-51.862Z/results.json). The restart test addresses a restored tab by its HyDB UUID and verifies that going back reaches its own distinct history.
- Six patch-safety tests and the native bridge GN dependency check pass. All ten patches apply to the newer candidate below; it remains unbuilt. The stack changes 14 upstream files: 106 added lines and 30 removed.

Persistence is local to the Chromium profile: versioned IndexedDB snapshots, HyDB queries/transactions, HyApp commands, Web Locks for serialized writes, and BroadcastChannel notifications. This is not cross-device replication. Every write currently materializes a HyDB view; large-dataset optimization and a persistent HyDB backend are future work. Existing native view hosts remain underneath the Solid presentation layer to preserve browser services and surfaces.

![Solid workspace shell](../../../.logs/workspaces-2026-10-05T20-18-18.979Z/solid-workspace.png)

## Original shell baseline


Validated October 4, 2026 local time (artifact timestamps use October 5 UTC), on macOS arm64: Apple M5, 10 logical CPUs, 32 GB RAM, macOS 26.5.1, Xcode 26.6.

Chromium pin: `1fab7d275c821b61fb946bff998127a766b2d035`.

## Results

The native Chromium app builds successfully. All **18 smoke checks pass without exclusions** in both modes:

- [Development results](../../../.logs/smoke-2026-10-05T02-36-42.522Z/results.json)
- [Packaged results](../../../.logs/smoke-2026-10-05T02-37-30.666Z/results.json)
- [Patch safety tests](../../../.logs/patch-tests.log): all six pass.

The smoke suite verifies the JS API, real top-level tab navigation, shell isolation, extension content scripts/messaging/storage/tab identity, request blocking, native action popups, extension side panels, HTML overlays and hit testing, two live split panes, native active-tab selection, keyboard input, simulated IME composition, Command-L, extension shortcuts, resizing, tab fullscreen, shell reload, tab closure, and renderer crash recovery. Menu accessibility is checked through the accessibility tree. Shell reload reads a changed development JS file while preserving page state.

Screenshots were inspected for the menu, split panes, side panel, and recovered shell. [Split panes](../../../.logs/smoke-2026-10-05T02-36-42.522Z/split-panes.png) show two rendered pages; [menu overlay](../../../.logs/smoke-2026-10-05T02-36-42.522Z/menu-over-web-page.png) appears above website content.

## Upstream maintenance

Nine focused patches modify 10 upstream files (88 added lines, 30 removed). Hydra implementation is kept in eight separate overlay files. Patch tooling checks the whole series before applying, preserves unrelated edits, and refuses to overwrite modified overlay files.

The complete final series also applies to newer candidate `922ed53d5bd72d4cfaa047fc14fb1b83fe480a92`. [Compatibility report](../../../.logs/upstream-check-922ed53d5bd72d4cfaa047fc14fb1b83fe480a92.json). That candidate has **not** been built or promoted; this proves patch compatibility only.

## Diagnostics and remaining scope

Browser output, DevTools events, network logs, screenshots, results, and reload timing are saved in each smoke directory. Build commands and durations are recorded in `.logs/commands.jsonl`. Deliberate shell crashes produce expected renderer failure messages; recovery is checked separately.

Diagnostics identified a Keychain prompt blocking network setup, overlapping Blink generator process pools, and two native lifecycle assertions after a shell crash. Tests now use an isolated mock Keychain; normal profiles still use the real Keychain. The build wrapper serializes the outer binding actions, and patch 0009 fixes the two observed crash paths. A macOS notification dialog temporarily prevented native window activation; the final full runs passed after focus became available.

This is an engineering prototype based on experimental upstream WebUI Browser. The probe covers representative current extension APIs, not the entire extension ecosystem. Chrome Web Store installation/distribution, third-party extension compatibility, screen-reader operation, real OS IME sessions, arbitrary transformed/clipped layouts, broad permission/download UI behavior, release signing, and long-running stability remain unvalidated. Some upstream browser UI methods are still incomplete. A browser-wide crash is not recovered by the shell-renderer recovery helper.

See [measured build and development timings](macos-build-research.md#local-findings--october-4-2026).

## Empty workspace and restart regression

After rebuilding Chromium with patch 0016, run `npm run test:tab-lifecycle --workspace=@hydra/browser`. This isolated headless test checks exact tab identities across ordinary restarts (without `--restore-last-session`), explicit launch URLs, closing the last tab, repeated empty/repopulate cycles using the actual × buttons (including non-final active and background tabs), empty-session restart, cancelled beforeunload, native tab closure, explicit window Close, and Quit. PNGs and results are saved under `.logs/tab-lifecycle-*`. An older native binary cannot validate this behavior.
