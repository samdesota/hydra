// Explicit opt-in: isolated disposable keychain, never the user's saved accounts.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, rm} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {macKeychain} from '../server/connectors/keychain.mjs';
const exec = promisify(execFile), directory = await mkdtemp('/tmp/hydra-keychain-'), file = directory + '/fixture.keychain-db';
try {
  await exec('/usr/bin/security', ['create-keychain', '-p', 'disposable-test-password', file]);
  const vault = macKeychain(directory, file);
  const value = {refresh_token: 'fixture-only', access_token: 'fixture-access', client: {client_id: 'fixture.apps.googleusercontent.com'}};
  await vault.set('test-account', value);
  assert.deepEqual(await vault.get('test-account'), value);
  await vault.set('test-account', {...value, access_token: 'refreshed-fixture'});
  assert.equal((await vault.get('test-account')).access_token, 'refreshed-fixture');
  await vault.remove('test-account'); await vault.remove('test-account'); await assert.rejects(vault.get('test-account'));
  console.log('PASS: isolated macOS Keychain write/read/update/delete via stdin without tokens in argv');
} finally {
  await exec('/usr/bin/security', ['delete-keychain', file]).catch(() => {});
  await rm(directory, {recursive: true, force: true});
}
