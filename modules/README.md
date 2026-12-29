# Hydra modules

Modules are features installed into Hydra separately from the app itself.
This folder is a module **registry**: Hydra reads `index.json` and installs
the listed modules from their source.

```json
{"format": 1, "modules": [{"id": "terminal", "path": "terminal"}]}
```

Settings › Modules shows the registry's modules with Install, Update and
Remove. By default Hydra uses the `modules` folder of the checkout its worker
was built from; release builds use this folder on the `main` branch of
`https://github.com/samdesota/hydra`. Install and Update first ask you to confirm that the module's
code runs with your user permissions. You can point Hydra at any folder in a
public Git repository or a local one.

### Git registries

Enter the repository's `https://` address, the folder and, if it is not the
default, the branch. Private and SSH repositories are not supported: clone them
and enter the path of the clone.

- Hydra downloads the newest commit only, without needing Git, and keeps the
  registry folder in `<profile apps>/modules/remote/`. Links and submodules are
  left out.
- It looks for a new commit when you open Settings › Modules or choose Refresh,
  and about once an hour while an installed module updates automatically.
  Otherwise it does not contact the repository.
- The confirmation names the commit, and that commit is installed even if the
  branch has moved. The last five commits it downloaded are kept for this.
- Offline, the last copy stays in use and Settings says when it was checked.
- `main` can hold a module that needs a newer Hydra than the user has. It then
  usually fails to build, which leaves the installed version running.

## What a module is

A module is an [app-kit](../packages/app-kit/README.md) app. It has `app.json`,
`model.ts`, `server.ts`, a Solid frontend, and its own `package.json` and
`package-lock.json`. Installing one does what an agent's `apps_validate` +
`apps_apply` do:

1. Freeze a copy of the source.
2. Run `npm ci --ignore-scripts`, then rebuild native packages.
3. Typecheck, then run `*.test.ts` files.
4. Build.
5. Install or update the bundle through the app service.

The registry checkout is never written. Failures appear on the module in
Settings and do not change what is installed. An update keeps the installation
ID, its data, and open tabs and cards. Remove calls the module's `uninstall`
hook, then deletes its code and data. Its tabs and cards then show the usual
"App is not installed" placeholder.

### Automatic updates

Each installed module has **Update automatically** in Settings › Modules. It is
off by default. Turning it on asks once for standing approval to run every future
version from the current registry; choosing another registry or branch turns it off again.
With it on, Hydra compares installed versions with the registry
5 seconds after the worker starts, then every minute (a Git registry: every hour),
and whenever the registry changes. A module whose `app.json` `version` differs is updated in the
background by the same validated install as the Update button.

- The installation, its data and open tabs and cards are kept. Open views reload
  in place on the same route. The terminal reconnects to the same shells.
- If the update fails, the installed version keeps running and the error
  appears on the module. Hydra does not retry that version on its own. It tries
  again when the version changes, when you choose Update, or when you turn the
  setting back on.
- With it off, new versions wait for the Update button.

The setting is stored per module in `<profile apps>/modules/preferences.json`.
To ship a change to users, bump the module's `version`.

### APIs a module uses

| Where | API | Purpose |
| --- | --- | --- |
| `app.json` | `description`, `contributes.launcher[]` (`{id, title, detail?, route}`) | Rows in the new-tab launcher. Choosing one opens `hydra-app://<installation><route>` as a tab. |
| `app.json` | `contributes.boardMenu[]` (`{id, title, route, width?, height?}`) | Items in a whiteboard's add-card menu. Choosing one places an app card at the menu position. |
| routes | `{uuid}` placeholder | Replaced with a fresh UUID on every use, so each tab or card addresses its own resource (e.g. `/t/{uuid}`). |
| frontend | `connectApp`, `HydraRouter`, `call`, `stream`, `@hydra/app-kit/ui` | The usual sandboxed app API. The route lives in the tab or card URL. Theme follows Hydra. |
| server | `defineApp({..., functions, uninstall})` | Server functions and streams run in Hydra's worker. `uninstall({principal})` stops anything the module owns outside Hydra. |

Contributions only open the module's own routes. Module frontends stay in the
isolated app frame, with no shell or agent access. Module **server code is
trusted local code** that runs with your user's permissions, so use only
registries you trust.

## Terminal

`terminal/` adds:

- **New terminal** to the launcher.
- **Terminal** to the whiteboard menu.

Each opens `/t/<uuid>`: an xterm view of one shell. `/` lists the running
terminals, with a button to close each one.

Shells are owned by a **terminal host**. This is a detached Node process, one
per installation, that holds every PTY (node-pty). It also keeps a headless
xterm mirror of each terminal for snapshots. The host listens on a private Unix
socket at `~/.hydra/terminals/<hash>.sock`. It is the module's own `server.mjs`,
started with `--hydra-terminal-host`.

- Hydra restarts, worker restarts and module updates only reconnect to the
  host. Views reattach from their last output offset, or get a snapshot of the
  screen and scrollback.
- The host is replaced, which ends its terminals, only when `HOST_VERSION` in
  `terminal/host.ts` changes. Bump it when the host's behaviour or protocol
  changes.
- Removing the module shuts the host down. A host with no terminals and no
  connections exits after 30 minutes.
- Keystrokes go through the existing worker request pipe, batched while a send
  is in flight. Output streams through app-kit streaming functions, which
  reattach automatically when a stream ends.
- Shells start in your home folder as login shells (`$SHELL -l`). They do not
  inherit Hydra's `HYDRA_*` worker variables.
- Closing a tab or deleting a card does not end its shell, because that looks
  the same as quitting Hydra. Close shells from the terminal list at `/`, or
  exit them.

## Checks

```sh
node --test modules/terminal/host.test.ts                     # host protocol, reattach, versioned replacement
npm test --workspace=@hydra/app-kit                           # manifest contributions, registry install/update/remove, auto-update
npm run test:modules --workspace=@hydra/app-kit               # real install, worker restart, update, uninstall (needs npm ci)
npm run test:modules-browser --workspace=@hydra/app-kit       # headless Hydra: Settings, launcher tab, board card, restart, auto-update, remove
```

`modules/terminal/node_modules` is for running its tests locally. Install it
with `npm ci` in that folder. Hydra never uses it.
