import {createRequire} from 'node:module';
import {chmod, stat} from 'node:fs/promises';
import path from 'node:path';
// node-pty 1.1.0's macOS prebuilt spawn-helper can ship without its executable bit.
if (process.platform === 'darwin') {
  const root = path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
  for (const directory of ['build/Release', 'build/Debug', `prebuilds/darwin-${process.arch}`]) {
    const file = path.join(root, directory, 'spawn-helper');
    const info = await stat(file).catch(() => null);
    if (info && !(info.mode & 0o100)) await chmod(file, info.mode | 0o111);
  }
}
