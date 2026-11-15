// The contract between Hydra's app bootstrap (src/bootstrap.ts) and a
// published app bundle (public/main.js and main.css). Hydra serves its current
// bootstrap to every installed app whose package speaks this contract, so
// host-side behavior (agent actions and snapshots, console capture, links,
// forms, theme sync) updates with Hydra instead of being frozen at publish time.
//
// Version 1, everything an app bundle may rely on:
// - `window.hydraAppConnection` (src/client.ts AppConnection) before the app's
//   code runs: manifest, installationId, call(operation, input),
//   subscribe(name, receive, onError), and optionally route {initial, report,
//   follow} and stream(name, input, receive, onError). Bundles built before
//   routing or streaming existed use only the rest.
// - `<html data-theme="light|dark">` and the `--ds-hue` custom property, kept
//   current while the app runs (ui/theme.ts).
// - The app's main.css applied and an empty `#root` element in the document.
//
// Keep changes backward compatible. A change that removes or alters any of
// these needs a new version, and Hydra must keep serving a compatible
// bootstrap to packages that record an older one (runtime.json `contract`).
// Packages published before versioning have no runtime.json; they use version
// 1 and are stamped with it when they first launch (server/service.ts).
export const APP_CONTRACT = 1;
