import {execFileSync, spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {builtBinary, repoRoot} from './paths.mjs';

const tools = path.dirname(fileURLToPath(import.meta.url));

// Use Chromium's unified headless mode so the real Hydra shell still renders.
export const headless = !process.argv.includes('--headed');
export const displayArgs = headless ? ['--headless'] : [];

// Test browsers run from an immutable copy-on-write snapshot of the shared build, never from
// the shared out/Hydra itself: a browser running there blocks shared rebuilds. A
// HYDRA_TEST_BINARY inside the shared output is mapped into the snapshot too.
export function testBinary(requested = process.env.HYDRA_TEST_BINARY) {
  try {
    return execFileSync('python3', [path.join(tools, 'test_runtime.py'), '--worktree', repoRoot,
      ...(requested ? ['--binary', requested] : [])], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']}).trim();
  } catch {
    // No shared build (or no APFS cloning): keep the old path so launch errors name it.
    console.warn('Browser tests: no test runtime snapshot; falling back to the requested binary.');
    return requested || builtBinary();
  }
}

export const browserBinary = testBinary();
if (headless && process.argv.includes('--pause-on-failure')) {
  throw new Error('--pause-on-failure requires --headed so the test window can be inspected and closed.');
}
console.log(`Browser tests: ${headless ? 'headless' : 'headed'} (${browserBinary})`);

// Spawn a test browser that cannot outlive this process: a detached watchdog terminates it
// if this process exits or is killed without closing it.
export function spawnBrowser(args, options = {}, binary = browserBinary) {
  // Test browsers never call live models for conversation titles.
  const child = spawn(binary, args, {...options, env: {HYDRA_AGENT_TITLES: 'off', ...(options.env || process.env)}});
  child.once('spawn', () => {
    spawn(process.execPath, [path.join(tools, 'browser-watchdog.mjs'), String(process.pid), String(child.pid)],
      {detached: true, stdio: 'ignore'}).unref();
  });
  return child;
}
