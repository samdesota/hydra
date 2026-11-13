# Headless browser automation for agents

Use the real Hydra browser in headless mode for screenshots and UI interaction. It renders the shell and embedded pages without displaying windows or activating the macOS app. Keep each run in its own profile; never attach to the user's browser or reuse their normal profile.

## Existing tests and screenshots

From the repository root, run:

```sh
npm run test:smoke
npm run test:browser
```

These run headlessly and print their artifact directories: `.logs/smoke-*` and `.logs/workspaces-*`. They save PNGs, `results.json`, browser logs, and DevTools events. Inspect the PNGs with the agent's image-viewing tool before reporting visual success. Skipped checks are not passes.

The native binary is an immutable snapshot of the shared build (`.local/chromium/src/out/Hydra` in the main checkout), created or reused under `.local/test-runtimes/` on launch, so test browsers never block shared rebuilds. The first run after a shared rebuild spends about a minute creating and validating the new snapshot; later runs reuse it. This also works from task worktrees. Set `HYDRA_TEST_BINARY` to the absolute path of another Hydra executable to override it; never launch the shared `out/Hydra` binary directly. Development runs bundle this worktree's UI. An existing binary can validate UI-only changes if its native API is compatible; native changes require rebuilding the shared build first. `--packaged` uses the binary's bundled UI, which may be older than the worktree.

## Custom interaction and screenshots

Prerequisites: repository dependencies, Node matching `package.json`, and a built Hydra binary. Use the repository's Chrome DevTools Protocol (CDP) client in `packages/browser/tools/cdp.mjs`; no Playwright dependency is needed. The protocol connects to the isolated browser's ephemeral debugging port.

Save the following as `.logs/headless-example.mjs` **relative to the repository root** (create `.logs` first). This example loads a fixture in an embedded tab, types into it, opens the shell's New workspace dialog, and captures both the page and the full shell. Replace the fixture URL and selectors to exercise your change. For a Factory screen, start this worktree's Factory server and navigate to its local URL instead.

```javascript
import assert from 'node:assert/strict';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {CDP, until} from '../packages/browser/tools/cdp.mjs';
import {repoRoot} from '../packages/browser/tools/paths.mjs';
import {displayArgs, spawnBrowser} from '../packages/browser/tools/test-browser.mjs';

const logRoot = path.join(repoRoot, '.logs');
await mkdir(logRoot, {recursive: true});
const artifacts = await mkdtemp(path.join(logRoot, 'headless-'));
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
const browserLog = createWriteStream(path.join(artifacts, 'browser.log'));
const events = createWriteStream(path.join(artifacts, 'cdp.jsonl'));
// spawnBrowser terminates the browser if this script dies before closing it.
const child = spawnBrowser([
  ...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
  '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
  `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`,
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
  '--enable-logging=stderr', '--window-size=1200,850', 'about:blank',
], {stdio: ['ignore', 'pipe', 'pipe']});
child.stdout.pipe(browserLog, {end: false});
child.stderr.pipe(browserLog, {end: false});
let launchError;
child.on('error', error => { launchError = error; });
const exited = new Promise(resolve => child.once('close', resolve));
let cdp;

async function click(session, expression) {
  const point = await cdp.evaluate(session, `(() => {
    const element = ${expression};
    if (!element) throw new Error('Control not found');
    element.scrollIntoView({block: 'center'});
    const r = element.getBoundingClientRect();
    if (!r.width || !r.height) throw new Error('Control has no bounds');
    return {x: r.x + r.width / 2, y: r.y + r.height / 2};
  })()`);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point}, session);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent',
      {type, button: 'left', clickCount: 1, ...point}, session);
  }
}
async function screenshot(session, name) {
  const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'}, session);
  const file = path.join(artifacts, name + '.png');
  await writeFile(file, Buffer.from(data, 'base64'));
  console.log(file);
}

try {
  const active = await until('debugging port (see browser.log on failure)', async () => {
    if (launchError) throw launchError;
    return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');
  }, 30000);
  const [port, endpoint] = active.trim().split('\n');
  cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
  const shellTarget = await until('Hydra shell', async () =>
    (await cdp.send('Target.getTargets')).targetInfos.find(target =>
      target.type !== 'tab' && target.url.startsWith('chrome://webui-browser')));
  const shell = await cdp.attach(shellTarget.targetId);
  await until('shell ready', () => cdp.evaluate(shell,
    "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
  await cdp.send('Emulation.setEmulatedMedia',
    {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}, shell);

  const url = 'data:text/html,' + encodeURIComponent(
    '<title>Headless example</title><h1>Embedded page</h1><label>Name <input id="name"></label>');
  await cdp.evaluate(shell, `hydra.tabs.create(${JSON.stringify(url)})`);
  const pageTarget = await until('embedded page', async () =>
    (await cdp.send('Target.getTargets')).targetInfos.find(target =>
      target.type === 'page' && target.url === url));
  const page = await cdp.attach(pageTarget.targetId);
  await until('input ready', () => cdp.evaluate(page, "!!document.querySelector('#name')"));
  await click(page, "document.querySelector('#name')");
  await cdp.send('Input.insertText', {text: 'Headless input'}, page);
  assert.equal(await cdp.evaluate(page, "document.querySelector('#name').value"), 'Headless input');
  await screenshot(page, 'embedded-page');

  const root = "document.querySelector('webui-browser-app').shadowRoot";
  await click(shell, `${root}.querySelector('.workspace-selector-trigger')`);
  await click(shell, `${root}.querySelector('[aria-label="New workspace"]')`);
  await until('dialog open', () => cdp.evaluate(shell, `${root}.querySelector('#hydra-menu').open`));
  await cdp.send('Input.insertText', {text: 'Headless workspace'}, shell);
  assert.equal(await cdp.evaluate(shell, `${root}.querySelector('#hydra-menu input').value`), 'Headless workspace');
  await screenshot(shell, 'shell-dialog');
} finally {
  // Register the exit promise before closing, and bound cleanup even if CDP fails.
  const kill = setTimeout(() => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }, 5000);
  try {
    await cdp?.send('Browser.close').catch(() => {});
    await exited;
  } finally {
    clearTimeout(kill);
    cdp?.socket.close();
    browserLog.end();
    events.end();
  }
}
```

Build this worktree's UI and run the example from the repository root:

```sh
npm run ui
node .logs/headless-example.mjs
```

Use Factory's supplied verification helper when recording task checks. Inspect both printed PNG paths with the image-viewing tool. For visual changes, capture the actual affected screen and interaction states, then include the absolute PNG paths in the completion report's `screenshots` array. Keep artifacts inside the task worktree or run inbox.

## Targets and input routing

The `chrome://webui-browser/` target is Hydra's shell (its type may be `browser_ui`, not `page`). Shell controls live inside `document.querySelector('webui-browser-app').shadowRoot`. Embedded websites have separate `page` targets; attach to the specific target you created, especially when multiple tabs share a URL.

`Page.captureScreenshot` on the shell captures browser UI plus visible embedded surfaces. On an embedded page session, it captures that page alone. Use `Input.dispatchMouseEvent`, `Input.insertText`, and `Input.dispatchKeyEvent` on the relevant session. Wait for observable readiness with `until`, then assert the resulting state; avoid fixed sleeps.

Direct page input is useful for manipulating page content, but does not test shell overlays or routing between panes. For those checks, send mouse events to the shell: add the page element's coordinates to the bounds from `hydra.tabs.surface(nativeTabId).getBoundingClientRect()`. Use the `.id` field returned by `hydra.tabs.create()`, not a persisted workspace UUID. See the [smoke harness](../tools/smoke.mjs) for split-pane input and the [workspace harness](../tools/workspace-smoke.mjs) for shell clicks, keyboard events, multiple windows, and restart examples.

## Desktop-only checks and failures

Do not activate the macOS app or use the native screenshot picker for headless evidence. `--headed` explicitly enables windows when desktop behavior is needed. The native capture-shortcut check is skipped headlessly; extension popups, side panels, and fullscreen remain covered. Headless `--pause-on-failure` is rejected because there is no visible window to close.

If startup fails, inspect `browser.log`, the binary path, and `DevToolsActivePort`. Missing controls in `--packaged` mode may indicate stale bundled UI. A sandbox that prevents launching Chromium or binding localhost can block the run; use the environment's approval flow when available, never claim an unrun check passed. Close only the test process you spawned, and retain screenshots/logs for review. Always launch through `spawnBrowser`; if a harness is killed, its watchdog stops the browser within a few seconds.

Native permission popup regression: `npm run test:permissions --workspace=@hydra/browser -- --headed`. This test requires desktop mode because headless Chromium automatically denies these requests. It uses an isolated profile and localhost pages, checks automatic notification and simulated-camera requests, and closes its test browser. The saved CDP screenshots capture the shell; native popup creation is verified through Chromium’s permission-prompt histogram.
