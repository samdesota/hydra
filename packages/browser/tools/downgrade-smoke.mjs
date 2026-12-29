// A release build must not open a profile that a newer Hydra last used. Stamps
// private copies of the test browser as release builds (or, with
// HYDRA_TEST_BINARY, of a packaged release) and starts them on one profile.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {until} from './cdp.mjs';
import {repoRoot} from './paths.mjs';
import {browserBinary, displayArgs, headless, spawnBrowser} from './test-browser.mjs';
if (!headless) throw new Error('This test is headless only: a headed refusal waits for a person.');

const run = (command, args) => execFileSync(command, args, {encoding: 'utf8', stdio: 'pipe'});
await mkdir(path.join(repoRoot, '.logs'), {recursive: true});
const artifacts = await mkdtemp(path.join(repoRoot, '.logs/downgrade-'));
console.log('Downgrade-test artifacts:', artifacts);
const source = path.resolve(browserBinary, '../../../..'), profile = path.join(artifacts, 'profile'), record = path.join(profile, 'Hydra Version');
for (const name of await readdir(source)) if (name.endsWith('.dylib')) await symlink(path.join(source, name), path.join(artifacts, name));

const app = path.join(artifacts, 'Hydra.app');
run('cp', ['-cR', path.join(source, 'Hydra.app'), app]);
const identity = JSON.parse(await readFile(path.join(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(), '../.local/signing.json'), 'utf8').catch(() => '{"identity":"-"}')).identity;
const plist = path.join(app, 'Contents/Info.plist');
/** Stamp the copy as release_package.py does; undefined makes it a development build. */
function stamp(build) {
  const set = (key, value) => run('plutil', ['-replace', key, '-string', value, plist]);
  if (build) {set('HydraCommit', 'test'); set('CFBundleVersion', String(build)); set('CFBundleShortVersionString', `0.0.${build}`);}
  else try {run('plutil', ['-remove', 'HydraCommit', plist]);} catch { /* Already a development build. */ }
  // macOS validates a newly signed copy before its first launch, which can take a
  // minute; do that here so it does not count as a slow start.
  run('codesign', ['--force', '--sign', identity, '--timestamp=none', '--preserve-metadata=entitlements', app]);
  run(path.join(app, 'Contents/MacOS/Hydra'), ['--version']);
}
/** Starts the copy; resolves once it is running or has refused and exited. */
async function start(name) {
  await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
  const child = spawnBrowser([...displayArgs, `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--use-mock-keychain', '--no-first-run',
    '--no-default-browser-check', '--enable-logging=stderr', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']}, path.join(app, 'Contents/MacOS/Hydra'));
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {log += data;});
  const closed = new Promise(resolve => child.once('close', resolve));
  try {
    const opened = await until(name, async () => existsSync(path.join(profile, 'DevToolsActivePort')) ? 'opened' : child.exitCode !== null && 'refused', 45000);
    if (opened === 'refused') assert.match(log, /A newer version of Hydra last used/);
    return opened === 'opened';
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    await closed; clearTimeout(timer);
    await writeFile(path.join(artifacts, `${name}.log`), log);
  }
}
/** Every file's content, except the lock that shows which process has the profile. */
async function contents() {
  const files = {};
  for (const entry of await readdir(profile, {recursive: true, withFileTypes: true})) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(profile, file)] = createHash('sha256').update(await readFile(file)).digest('hex');
  }
  return files;
}
const recorded = async () => JSON.parse(await readFile(record, 'utf8'));
const check = async (name, expected) => {assert.equal(await start(name), expected, name); console.log('PASS:', name);};

stamp(20);
await check('a fresh profile opens', true);
assert.deepEqual(await recorded(), {build: 20, version: '0.0.20'});
await check('the same build opens it again', true);

stamp(10);
await rm(path.join(profile, 'DevToolsActivePort'), {force: true});
const before = await contents();
assert.ok(Object.keys(before).length > 10, 'the profile has data');
await check('an older build is refused', false);
assert.deepEqual(await contents(), before, 'the refused profile is byte for byte the same');

stamp(30);
await check('a newer build opens it', true);
assert.equal((await recorded()).build, 30);

// Before Hydra kept a record, only Chromium's version tells.
await rm(record);
await writeFile(path.join(profile, 'Last Version'), '9999.0.0.0');
await check('a newer Chromium profile without a record is refused', false);
assert.equal(existsSync(record), false);
await writeFile(path.join(profile, 'Last Version'), '1.0.0.0');
await check('an older Chromium profile without a record opens', true);
assert.equal((await recorded()).build, 30);

stamp(undefined);
await writeFile(record, JSON.stringify({build: 99, version: '9.9.9'}));
await check('a development build does not check', true);
assert.equal((await recorded()).build, 99, 'nor does it record');
console.log('All downgrade tests passed.');
