# Hydra macOS app icon

The selected identity is the original three slanted bars formerly displayed
beside “hydra” in the browser header (`f0896d6^`, `ui/main.tsx` and `ui/shell.css`).
The motif is also retained in the design-system sidebar. `final/mark.svg`
preserves its proportions; `final/app.svg` adds a simple ivory macOS tile.
`final/app.png` is the 1024px render. Open `preview.html` for the final study.

## Regenerate

On macOS, with an existing Hydra binary:

```sh
HYDRA_TEST_BINARY=/absolute/path/to/Hydra.app/Contents/MacOS/Hydra \
  node packages/browser/tools/app-icon.mjs
```

Run from the repository root. The tool renders the SVG through an isolated
headless Hydra at all ten standard iconset representations (16, 32, 128, 256,
512 points, each at 1x and 2x), preserving transparency, then uses `iconutil`
to generate `overlay/chrome/app/theme/hydra/mac/app.icns`. No image libraries
or build-time icon generation are required. The checked-in ICNS is consumed
directly by Chromium's build.

Patch `0032-hydra-app-icon.patch` points `chrome_app_icon` at this owned asset,
retaining the bundle resource name `app.icns`. It removes `CFBundleIconName`
from the main and notification-helper plists so macOS uses `CFBundleIconFile`
instead of the upstream Chromium `AppIcon` asset catalog entry. The existing
catalog remains available for other resources. Both notification-helper
variants share the patched plist and icon target.

Build the task through Factory's normal native build workflow. UI reload alone
cannot update a native app icon. Earlier rejected concept studies are not part
of the shipped assets.
