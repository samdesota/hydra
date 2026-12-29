import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {claudeRuntime, codexRuntime, createRuntime, parseVersion, signInCommand} from '../server/runtimes.mjs';

const bundled = {version: [2, 1, 300], command: 'bundled', args: []};
async function fixture(t, options = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'hydra-runtimes-')));
  t.after(() => rm(root, {recursive: true, force: true}));
  const folders = ['a', 'b'].map(name => path.join(root, name));
  for (const folder of folders) await mkdir(folder);
  const install = async (folder, output, code = 0) => {
    const file = path.join(folders[folder], 'cli');
    await writeFile(file, `#!/bin/sh\necho '${output}'\nexit ${code}\n`); await chmod(file, 0o755); return file;
  };
  return {root, folders, install, resolve: createRuntime({name: 'cli', override: 'CLI_BIN', bundled: async () => bundled, env: {}, folders: async () => folders, ...options})};
}

test('versions come from plain releases only', () => {
  assert.deepEqual(parseVersion('2.1.355 (Claude Code)'), [2, 1, 355]);
  assert.deepEqual(parseVersion('codex-cli 0.179.0\n'), [0, 179, 0]);
  assert.equal(parseVersion('codex-cli 0.180.0-alpha.2'), undefined);
  assert.equal(parseVersion('unknown'), undefined);
});
test('the newest installed CLI wins only when newer than the bundled one', async t => {
  const f = await fixture(t);
  assert.equal(await f.resolve(), bundled);
  await f.install(0, '2.1.299'); assert.equal(await f.resolve(), bundled);
  await f.install(0, '2.1.300'); assert.equal(await f.resolve(), bundled);
  await f.install(0, '2.1.1000');
  const newest = await f.install(1, '2.2.0 (CLI)');
  assert.deepEqual(await f.resolve(), {command: newest, args: [], version: [2, 2, 0]});
});
test('a different major version is never used, even beside a usable one', async t => {
  const f = await fixture(t);
  await f.install(0, '3.0.0'); assert.equal(await f.resolve(), bundled);
  const usable = await f.install(1, '2.1.301');
  assert.equal((await f.resolve()).command, usable);
});
test('broken, prerelease and non-executable CLIs fall back to the bundled one', async t => {
  const f = await fixture(t);
  await f.install(0, '2.9.0', 1); await f.install(1, '2.9.0-beta.1');
  assert.equal(await f.resolve(), bundled);
  await chmod(await f.install(1, '2.9.0'), 0o644);
  assert.equal(await f.resolve(), bundled);
});
test('an updated CLI is noticed without a restart, and unchanged ones are not run again', async t => {
  const runs = [], versions = {one: [2, 1, 400], two: [2, 1, 401]};
  const f = await fixture(t, {readVersion: async ({command}) => {runs.push(path.basename(command)); return versions[path.basename(command)];}});
  const link = path.join(f.folders[0], 'cli');
  for (const name of ['one', 'two']) await writeFile(path.join(f.root, name), name);
  await symlink(path.join(f.root, 'one'), link);
  assert.deepEqual((await f.resolve()).version, [2, 1, 400]); await f.resolve();
  assert.deepEqual(runs, ['one']);
  await rm(link); await symlink(path.join(f.root, 'two'), link);
  assert.deepEqual((await f.resolve()).version, [2, 1, 401]);
  await writeFile(path.join(f.root, 'two'), 'replaced in place'); versions.two = [2, 1, 402];
  assert.deepEqual((await f.resolve()).version, [2, 1, 402]);
  assert.deepEqual(runs, ['one', 'two', 'two']);
});
test('a failed version check is retried later', async t => {
  let time = 0, version;
  const f = await fixture(t, {now: () => time, readVersion: async () => version});
  await f.install(0, '');
  assert.equal(await f.resolve(), bundled);
  version = [2, 2, 0]; assert.equal(await f.resolve(), bundled);
  time = 60000; assert.deepEqual((await f.resolve()).version, version);
});
test('Node script CLIs run with Hydra\'s Node', async t => {
  const f = await fixture(t), script = path.join(f.root, 'cli.js');
  await writeFile(script, 'console.log("2.5.0")'); await symlink(script, path.join(f.folders[0], 'cli'));
  assert.deepEqual(await f.resolve(), {command: process.execPath, args: [script], version: [2, 5, 0]});
});
test('an override always wins', async t => {
  const f = await fixture(t, {env: {CLI_BIN: '/pinned/cli'}});
  await f.install(0, '2.9.0');
  assert.deepEqual(await f.resolve(), {command: '/pinned/cli', args: []});
});
test('the bundled Codex and Claude Code versions can be read', async () => {
  for (const runtime of [codexRuntime, claudeRuntime]) assert.ok(await runtime());
});
test('sign-in uses the installed CLI, or else the bundled one', async t => {
  const f = await fixture(t), runtimes = {codex: f.resolve, anthropic: f.resolve};
  const bundledCommands = [await signInCommand('codex', runtimes), await signInCommand('anthropic', runtimes)];
  assert.match(bundledCommands[0], /codex\.js'? login$/); assert.match(bundledCommands[1], /claude'? auth login$/);
  // The commands are pasted into a shell, so they must run as written there.
  for (const command of bundledCommands) execFileSync('/bin/sh', ['-c', `${command} --help`], {stdio: 'pipe'});
  await f.install(0, '1.0.0');
  assert.equal(await signInCommand('codex', runtimes), 'codex login');
  assert.equal(await signInCommand('anthropic', runtimes), 'claude auth login');
  assert.equal(await signInCommand('open', runtimes), undefined);
});
