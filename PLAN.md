# Hydra Chromium fork plan

Build a desktop Chromium fork whose browser interface is HTML, CSS, and JavaScript. Preserve Chromium’s browser services and extension implementation, and keep upstream changes concentrated in a small native integration layer. Start on macOS arm64.

## Browser architecture

- **WebUI shell:** build on Chromium’s experimental WebUI Browser. One trusted shell fills each browser window and renders the toolbar, tabs, sidebars, and window background. Retain native window management and existing secondary dialogs where useful. [Upstream UI architecture](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/ui)
- **Embedded tabs:** reuse upstream’s `cr-tab-webview` component backed by SurfaceEmbed. It embeds an existing tab’s `WebContents` through a DOM `<embed>` element; Chromium continues to own the tab, its profile, and its lifetime. Multiple components provide split panes. Embedding is restricted to the trusted shell. [SurfaceEmbed](https://chromium.googlesource.com/chromium/src/+/main/components/surface_embed/)
- **Menus and composition:** use shell HTML overlays above embedded tab surfaces. The compositor integration makes this the preferred design; validate stacking, clipping, hit testing, and zoom before treating arbitrary CSS effects as supported. Retain native popup hosts for extensions and OS-level UI where necessary. [Implementation](https://raw.githubusercontent.com/chromium/chromium/main/components/surface_embed/renderer/surface_embed_web_plugin.cc)
- **Browser API:** reuse upstream WebUI APIs where possible and expose a narrow typed Mojo interface for tabs, navigation, windows, extension actions, and state events. C++ owns authoritative browser state; JavaScript controls presentation. Website content and extensions cannot access the shell’s privileged API.
- **Extension compatibility:** preserve the normal tab/window model and upstream extension runtime. Integrate actions, badges, popups, side panels, menus, shortcuts, permissions, installation, and updates. Target parity with the tracked Chromium version; verify Chrome Web Store distribution separately. SurfaceEmbed alone does not prove compatibility.

## Keeping upstream updates manageable

Keep our UI and adapter in dedicated directories and maintain a small, explicit patch set against a pinned Chromium revision. Follow upstream WebUI Browser and SurfaceEmbed development instead of maintaining independent embedding machinery. Continuously test candidate updates from `main`; promote revisions after browser and extension checks pass. Experimental upstream interfaces may still require adapter changes.

## Fast development and builds

Make JS/CSS iteration independent of C++ compilation: add a development-only resource loader under the trusted WebUI origin, with shell reload and tab reattachment. Distribute a prebuilt native development app tied to a compatible JS API version. Production bundles resources normally.

Build locally on the current Mac using GN/autoninja with Siso and remote execution disabled. Preserve the checkout, incremental outputs, and reusable local cache on SSD. Use a fast component build with reduced symbols, plus a separate configuration for native debugging. Pin toolchains and build settings so the same setup can later run on a dedicated Mac mini. Remote hosting is deferred. See [macOS build research](docs/macos-build-research.md).

## First iteration acceptance

The JS shell can create, navigate, arrange, and close real tabs; HTML menus work above them; shell reload preserves open tabs; representative extensions work throughout installation and use. Validate keyboard/IME input, focus, accessibility, fullscreen, popups, and crash recovery. Demonstrate an upstream revision update and measure UI-only, small native, incremental, and cold local builds.
