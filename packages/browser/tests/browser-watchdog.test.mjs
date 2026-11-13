import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import {root} from '../tools/paths.mjs';

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function launch() {
  // The owner launches a stand-in "browser" through the shared harness helper.
  const script = `import {spawnBrowser} from ${JSON.stringify(path.join(root, 'tools/test-browser.mjs'))};
    const child = spawnBrowser(['600'], {stdio: 'ignore'}, '/bin/sleep');
    child.once('spawn', () => setTimeout(() => console.log('PID ' + child.pid), 200));
    setInterval(() => {}, 1000);`;
  const owner = spawn(process.execPath, ['--input-type=module', '-e', script],
    {env: {...process.env, HYDRA_TEST_BINARY: '/bin/sleep'}, stdio: ['ignore', 'pipe', 'inherit']});
  const pid = await new Promise((resolve, reject) => {
    let output = '';
    owner.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/PID (\d+)/);
      if (match) resolve(Number(match[1]));
    });
    owner.once('exit', () => reject(new Error('owner exited early: ' + output)));
  });
  return {owner, pid};
}

async function waitFor(condition, timeout) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return true;
}

test('browser is terminated when its owning process is killed', async () => {
  const {owner, pid} = await launch();
  try {
    assert.ok(alive(pid));
    owner.kill('SIGKILL');
    assert.ok(await waitFor(() => !alive(pid), 5000), 'orphaned browser survived its owner');
  } finally {
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  }
});

test('browser keeps running while its owner is alive', async () => {
  const {owner, pid} = await launch();
  try {
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.ok(alive(pid));
  } finally {
    owner.kill('SIGKILL');
    await waitFor(() => !alive(pid), 5000);
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  }
});
