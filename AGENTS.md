# Agent instructions

Respond succinctly and explain enough context to make the answer understandable.

For `rom` (rebase or merge), or requests to update the current worktree onto latest main, read and follow [the rom skill](.agents/skills/rom/SKILL.md).

For the user's running Factory instance on macOS, use `npm run factory:service -- start|restart|stop|status` (choose one action). This manages the `dev.hydra.factory` launchd service independently of Hydra. After pulling updates, install dependencies if changed, then use `npm run factory:service -- restart`. Do not launch the shared instance through a browser-owned shell, `nohup`, or `npm run factory`; the foreground command is for explicit development or isolated testing. See [Factory service instructions](packages/factory/README.md#macos-background-service).

For browser screenshots or UI interaction, follow [Headless browser automation](packages/browser/docs/headless-automation.md). Use an isolated headless Hydra instance by default; capture through DevTools and inspect the resulting PNGs. Use `--headed` only when desktop behavior is specifically needed.
