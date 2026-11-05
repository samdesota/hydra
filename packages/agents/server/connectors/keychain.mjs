import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';

// Pass secret material on stdin, never argv. Do not propagate command output/errors.
export function macKeychain(directory, keychainPath = '') {
  const service = 'hydra.accounts.' + createHash('sha256').update(directory).digest('hex');
  if (keychainPath && !/^\/[a-zA-Z0-9/_.-]+$/.test(keychainPath)) throw new Error('Invalid keychain path.');
  const target = keychainPath ? [keychainPath] : [];
  const account = id => {if (!/^[a-zA-Z0-9-]{1,100}$/.test(id)) throw new Error('Invalid credential reference.'); return id;};
  function command(args, input, allowMissing = false) {
    if (process.platform !== 'darwin') throw new Error('Account connections currently require macOS Keychain.');
    return new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/security', args, {stdio: ['pipe', 'pipe', 'pipe']});
      let output = '', error = '', size = 0;
      const timer = setTimeout(() => child.kill(), 30000);
      child.stdout.on('data', chunk => {size += chunk.length; if (size > 65536) child.kill(); else output += chunk;});
      child.stderr.on('data', chunk => {if (error.length < 65536) error += chunk;});
      child.on('error', () => {clearTimeout(timer); reject(new Error('macOS Keychain is unavailable.'));});
      child.on('close', code => {clearTimeout(timer); ((code === 0 && !/SecKeychain|SecItem|error:/i.test(error)) || (allowMissing && code === 44))
        ? resolve(output.trim()) : reject(new Error('Could not access macOS Keychain. Unlock your login keychain and try again.'));});
      child.stdin.on('error', () => {}); child.stdin.end(input);
    });
  }
  return {
    async get(id) {return JSON.parse(Buffer.from(await command(['find-generic-password', '-s', service, '-a', account(id), '-w', ...target]), 'hex').toString());},
    async set(id, value) {
      const secret = Buffer.from(JSON.stringify(value)).toString('hex');
      if (secret.length > 16000) throw new Error('Credential is too large.');
      await command(['-i'], `add-generic-password -U -s ${service} -a ${account(id)} -w ${secret}${keychainPath ? ' ' + keychainPath : ''}\n`);
    },
    async remove(id) {await command(['delete-generic-password', '-s', service, '-a', account(id), ...target], undefined, true);},
  };
}
