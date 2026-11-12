import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {repoRoot} from '../tools/paths.mjs';

test('failed launch produces a failed measurement, not a readiness time', () => {
  const result = spawnSync(process.execPath, ['packages/browser/tools/measure-startup.mjs', '--packaged'], {
    cwd: repoRoot, encoding: 'utf8', timeout: 10000,
    env: {...process.env, HYDRA_TEST_BINARY: path.join(repoRoot, 'nonexistent-timing-test-browser')},
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stderr);
  const line = result.stdout.split('\n').find(line => line.startsWith('HYDRA_STARTUP '));
  assert.ok(line, result.stdout);
  const measurement = JSON.parse(line.slice('HYDRA_STARTUP '.length));
  assert.equal(measurement.status, 'failed');
  assert.match(measurement.error, /ENOENT/);
  assert.equal(measurement.shellReadySeconds, undefined);
  const directory = result.stdout.split('\n').find(line => line.startsWith('Startup measurements: '))
    .slice('Startup measurements: '.length);
  assert.deepEqual(JSON.parse(readFileSync(path.join(directory, 'results.json'), 'utf8')), [measurement]);
});
