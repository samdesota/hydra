// Measure an isolated launch twice: fresh profile, then the same profile reused.
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {CDP} from './cdp.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs} from './test-browser.mjs';

const timeoutSeconds = Number(process.env.HYDRA_STARTUP_TIMEOUT_SECONDS || 60);
if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 1800) {
  throw new Error('HYDRA_STARTUP_TIMEOUT_SECONDS must be between 0 and 1800 (exclusive of 0).');
}
const packaged = process.argv.includes('--packaged');
if (!packaged) await import('./ui.mjs');
await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = process.env.HYDRA_STARTUP_ARTIFACTS
  ? path.resolve(process.env.HYDRA_STARTUP_ARTIFACTS)
  : await mkdtemp(path.join(repoRoot, '.logs/startup-timing-'));
// An explicit destination must be new, so we cannot touch another browser's profile.
if (process.env.HYDRA_STARTUP_ARTIFACTS) await mkdir(artifacts);
const profile = path.join(artifacts, 'profile');
await mkdir(profile);
console.log('Startup measurements:', artifacts);
const results = [];
for (const scenario of ['fresh-profile', 'reused-profile']) {
  // Never mistake the previous run's port file for this launch's endpoint.
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  const log = createWriteStream(path.join(artifacts, `${scenario}.log`));
  const events = createWriteStream(path.join(artifacts, `${scenario}-cdp.jsonl`));
  const started = performance.now();
  const child = spawn(browserBinary, [...displayArgs, `--user-data-dir=${profile}`,
    '--remote-debugging-port=0', '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
    ...(!packaged ? ['--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
      `--hydra-ui-dir=${path.join(repoRoot, '.local/ui-dev')}`] : []),
  ], {stdio: ['ignore', 'pipe', 'pipe']});
  child.stdout.pipe(log, {end: false});
  child.stderr.pipe(log, {end: false});
  let launchError;
  child.on('error', error => { launchError = error; });
  let closed = false;
  const exited = new Promise(resolve => child.once('close', () => { closed = true; resolve(); }));
  const result = {scenario, binary: browserBinary, headless: displayArgs.length > 0, packaged, status: 'failed'};
  const elapsed = () => Math.round((performance.now() - started)) / 1000;
  let cdp;
  // Bound even a hung WebSocket connection, and kill only our own browser.
  const watchdog = setTimeout(() => child.kill('SIGKILL'), timeoutSeconds * 1000 + 5000);
  async function waitFor(description, condition) {
    const deadline = started + timeoutSeconds * 1000;
    let lastError;
    while (performance.now() < deadline) {
      if (launchError) throw launchError;
      if (closed) throw new Error('Browser exited before startup completed');
      try {
        const value = await condition();
        if (value) return value;
      } catch (error) { lastError = error; }
      await delay(150);
    }
    throw new Error(`Timed out waiting for ${description}${lastError ? ': ' + lastError.message : ''}`);
  }
  try {
    const active = await waitFor('DevToolsActivePort', () => readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'));
    const [port, endpoint] = active.trim().split('\n');
    cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, events);
    await cdp.send('Browser.getVersion');
    result.devtoolsSeconds = elapsed();
    const target = await waitFor('Hydra shell target', async () =>
      (await cdp.send('Target.getTargets')).targetInfos.find(t =>
        t.type !== 'tab' && t.url.startsWith('chrome://webui-browser')));
    const session = await cdp.attach(target.targetId);
    await waitFor('Hydra shell ready', () => cdp.evaluate(session,
      "document.documentElement.dataset.hydraReady === 'true' && !!window.hydra"));
    result.shellReadySeconds = elapsed();
    result.status = 'ok';
  } catch (error) {
    result.error = String(error);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      if (cdp) await cdp.send('Browser.close').catch(() => child.kill('SIGTERM'));
      else if (!closed) child.kill('SIGTERM');
      await exited;
    } finally {
      clearTimeout(kill);
      cdp?.socket.close();
      log.end();
      events.end();
    }
    results.push(result);
    console.log('HYDRA_STARTUP ' + JSON.stringify(result));
    await writeFile(path.join(artifacts, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  }
  if (result.status !== 'ok') break;
}
