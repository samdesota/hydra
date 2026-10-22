import assert from 'node:assert/strict';
import {mkdtemp, writeFile, truncate, rm, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {validateDevResources, maxDevResourceBytes} from '../tools/dev-resource-limits.mjs';

test('development resources accept bundles above 1 MiB and reject oversized files before launch', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hydra-resource-limits-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  for (const name of ['api.js', 'layout.js', 'shell.js', 'shell.css']) await writeFile(path.join(dir, name), '');
  await truncate(path.join(dir, 'shell.js'), 1142085);
  await validateDevResources(dir);
  await truncate(path.join(dir, 'shell.js'), maxDevResourceBytes);
  await validateDevResources(dir);
  await truncate(path.join(dir, 'shell.js'), maxDevResourceBytes + 1);
  await assert.rejects(validateDevResources(dir), /Cannot launch Hydra: .*shell\.js.*rebuild the shared native browser/);
});

test('native loader and launch preflight enforce the same limit', async () => {
  const native = await readFile(new URL('../overlay/chrome/browser/ui/webui_browser/hydra/dev_resources.cc', import.meta.url), 'utf8');
  const match = native.match(/ReadFileToStringWithMaxSize\(file, &contents,\s*(\d+) \* 1024 \* 1024/);
  assert.ok(match);
  assert.equal(Number(match[1]) * 1024 * 1024, maxDevResourceBytes);
});
