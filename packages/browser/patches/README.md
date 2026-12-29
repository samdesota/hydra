# Upstream integration patches

Keep each patch limited to one purpose. Implement Hydra behavior in `overlay/` whenever possible.

| Patch | Purpose |
| --- | --- |
| 0028 | Keep terminated main frames dead during SurfaceEmbed reattachment so navigation can replace them safely. |
| 0027 | Forward shell file inputs to Chromium’s native file chooser (including EPUB imports). |
| 0001 | Register Hydra JS/CSS and select its shell entry point. |
| 0002 | Register the development resource loader and call it during WebUI setup. Its disk loading compiles only with the `hydra_dev_ui` GN flag (`hydra/BUILD.gn`). |
| 0011 | Let the shell reach the local Factory service when `--hydra-ui-dir` is set. Compiles only with `hydra_dev_ui`. |
| 0003 | Support the WebView structure and action title of extension side panels. |
| 0004 | Register bounded shell-renderer recovery without recreating tabs. |
| 0005 | Let SurfaceEmbed control visibility of attached tabs, including inactive split panes. |
| 0006 | Initialize extension side-panel services for WebUI windows and route registered keyboard commands through the existing FocusManager. |
| 0007 | Report WebUI toolbar visibility. (Upstream now routes extension popup API calls itself.) |
| 0008 | Start extension side-panel renderers when SurfaceEmbed hosts their detached views. |
| 0009 | Avoid viewport notifications against a crashed parent renderer. (Upstream now tolerates the already-cleared performance-manager embedder relationship.) |
| 0010 | Persist Hydra UUIDs in Chromium session metadata, expose a profile-scoped native bridge, and allow Solid’s static-template Trusted Types policy. |
| 0014 | Route external macOS web links through a frameless workspace chooser, sharing the profile repository and reusing Hydra windows. |
| 0015 | Anchor FedCM sign-in bubbles to the native shell when WebUI windows have no native tab WebView. |
| 0016 | Restore Hydra sessions by default and keep empty workspace windows alive without automatic New Tab pages. |
| 0017 | Route the New Tab command (File menu) to the Hydra launcher and add profile-local bookmark/history/search dependencies. |
| 0019 | Size embedded pages from the untransformed plugin content box so canvas zoom is applied once by the compositor. |
| 0020 | Keep touchpad pinch and double-tap zoom within the embedded page viewport instead of forwarding it to the browser shell. |
| 0021 | Send synthetic pinch begin/end at the requested anchor so browser-pane zoom regressions target the embedded page. |
| 0023 | Notify the shell when Command is pressed/released so its existing input shield can capture canvas gestures. |
| 0024 | Forward raw trackpad geometry and timing (including embedded panes) to the trusted shell for Command or two-finger double-tap navigation. |
| 0030 | Expose extension action context menus to the WebUI as data (`GetContextMenu` / `ExecuteContextMenuCommand`) so the shell draws them in its own menus; the menu serializer (`hydra_menu_model`) works for any `ui::MenuModel`. |
| 0026 | Expose existing spelling markers for DOM ranges and textarea points only to the trusted Hydra shell and agent pages (`chrome://hydra-agent`), enabling reusable spelling menus without checking correct words. The methods are not installed on any other page, so websites cannot detect them. |
| 0031 | Brand the app as Hydra: bundle `Hydra.app`, executable, bundle ID `dev.hydra.Hydra`, macOS app menu (About/Hide/Quit), and helper names. The Keychain "Chromium Safe Storage" item name is unaffected, so existing profiles keep their cookies. |
| 0033 | Build Hydra’s hidden app preview renderer and give windowless shell pages its bridge (agent worker requests and surface capture limited to the preview host’s own WebContents). |
| 0034 | Tell the WebUI extensions bar when the full action list has arrived (`ActionsInitialized`, reflected as the bar's `initialized` attribute), so the shell can tell loading from no extensions. Upstream now resends the list when the active tab changes. |
| 0036 | Consume keyboard shortcuts the shell registers at runtime (`hydraSetShortcuts`, `hydra/shortcut_registry.cc`) before pages, apps or the shell see them, and report each as a `hydra-shortcut` event. New or rebound shortcuts need no native rebuild; see `ui/shortcuts.ts`. |
| 0037 | Build `hydra/window_controls`, which lets the shell show or hide (and fade) the macOS traffic lights with `hydraSetWindowControls`; the collapsed sidebar hides them. |
| 0038 | With `--hydra-debug-drag-regions`, log each window-drag region list the shell sends (`HYDRA_DRAG_REGIONS`, in combination order; later rectangles win). This is what macOS window dragging hit-tests against; the sidebar smoke test asserts on it. |
| 0039 | Show permission requests as bubbles in WebUI browser windows. Requests made from a click otherwise use the location-bar chip, which only the upstream WebUI toolbar draws; Hydra's shell replaces that toolbar, so the request stayed pending with no prompt. Quiet-UI requests that may only appear as a chip are dropped there, as in fullscreen. `npm run test:permissions -- --headed` covers both gesture paths. |
| 0040 | Register `chrome://hydra-agent`, the native page that shows one agent conversation per tab, floating window or whiteboard card (`hydra/agent_page.cc`), and package its resources. It runs in its own renderer, apart from the shell, and reaches only the conversation routes of the agent worker. It also registers `chrome://image` (`SanitizedImageSource`) so responses can show web images. |
| 0041 | Let the shell make a tab start media only from a user gesture (`hydraBlockAutoplay`, `chrome/browser/media/hydra_autoplay.h`), which whiteboard browser cards use so videos do not autoplay when a board reopens. The tab gets the existing `kUserGestureRequired` policy, which also skips the media-engagement exception. Blink applies that policy to muted video too; upstream exempts muted video under every gesture policy. `npm run test:whiteboard-autoplay` covers sound and muted video. |
| 0042 | Refuse renderer-initiated navigations into Hydra's `chrome-untrusted://hydra-*` hosts unless the shell starts them or the frame stays on its own host (`hydra/untrusted_navigation_throttle.cc`). CSP does not limit navigation, so an offline code card could otherwise load itself as a networked `hydra-app` document. Registered before the Top Chrome profile early return. `node tools/whiteboard-files-smoke.mjs` covers it. |
| 0043 | Send service worker `clients.openWindow()` (web notification clicks) through the external-link workspace chooser (patch 0014). It has no source window, and Chromium's `FindTabbedBrowser` never matches a Hydra window, so it otherwise opened a new window. A cancelled choice fails the `openWindow()` call, as a blocked window would. `npm run test:external-links` covers it with a real `notificationclick`. |
| 0044 | Enable `kWebium` and `kExtensionsMenuAccessControl` by default, so Hydra opened from Finder shows its shell. Launchers and tests still pass `--enable-features`; `node tools/smoke.mjs --release` omits it and fails if this default is lost. |
| 0045 | Start the Sparkle updater when the app has finished launching. `hydra/updater_mac.mm` loads the framework, adds **Check for Updates…** to the app menu and serves Settings › Updates; it does nothing in a bundle without update keys, such as a development build. `npm run test:update` installs a real update. |
| 0046 | Refuse a profile that a newer Hydra last used. Chromium does not support downgrades on macOS: it opens the profile and overwrites it. `ChromeMainDelegate` asks `hydra/profile_guard_mac.mm` as soon as it owns the user data folder, before anything reads it; no shell API can run that early. Only bundles stamped as releases check. `npm run test:downgrade` covers it. |
| 0047 | Quarantine web content explicitly instead of through `LSFileQuarantineEnabled`, which every child process inherits: agents, terminals and their tools were writing quarantined files, so Gatekeeper blocked compiled packages they installed. The flag is off for the main app; the helpers keep it. Chromium's `QuarantineFile` marks files that the OS has not, so downloads, Save Page and File System Access writes stay marked. Two paths relied on the flag and now call it (images dragged out of a page, new files saved from DevTools), and downloads redirected by a DevTools client keep the callback. Print to PDF output is generated locally and is no longer marked. During updates, check for new code that writes web content to disk without `QuarantineFile`. `npm run test:quarantine` covers agents, terminals and downloads. |

Patch 0003 addresses a specific upstream gap: built-in panels wrap a named WebView, whereas extension panels are WebViews themselves. Patch 0005 preserves upstream's explicit visibility handling for tabs that have not attached a surface yet.

During updates, check whether upstream has implemented an equivalent fix and remove the corresponding patch when possible. Do not keep a duplicate embedding stack or replace Chromium's extension runtime.

The original nine-patch baseline changed 10 existing files. Patch 0010 adds small session save/restore hooks; identity and bridge implementations remain in owned overlay files. Candidate compatibility is recorded in `docs/validation.md`.

Run `npm run test:fedcm --workspace=@hydra/browser` after rebuilding to exercise the native sign-in bubble with an isolated profile and a local identity provider. The test selects an account and verifies token delivery without navigating to a real account.
