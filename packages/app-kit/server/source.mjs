import {createHash} from 'node:crypto';
import {lstat, readdir, readFile, mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';

// A bounded, self-contained source tree. Never follow links into host files.
export async function readSource(directory) {
  const files = []; let size = 0;
  async function walk(folder, prefix = '') {
    if (!(await lstat(folder)).isDirectory()) throw new Error('Source directory must not be a symlink');
    for (const name of (await readdir(folder)).sort()) {
      if (['.git', '.hydra', 'node_modules'].includes(name)) continue;
      const target = path.join(folder, name), relative = prefix + name, info = await lstat(target);
      if (info.isSymbolicLink()) throw new Error('Source symlinks are unsupported: ' + relative);
      if (info.isDirectory()) await walk(target, relative + '/');
      else {
        if (!info.isFile()) throw new Error('Unsupported source entry: ' + relative);
        if (info.size > 16 * 1024 * 1024 || files.length >= 512) throw new Error('App source exceeds limits');
        const bytes = await readFile(target); size += bytes.length;
        if (size > 32 * 1024 * 1024) throw new Error('App source exceeds 32 MiB');
        files.push({path: relative, bytes});
      }
    }
  }
  await walk(directory);
  const hash = createHash('sha256');
  for (const file of files) hash.update(JSON.stringify([file.path, file.bytes.length])).update(file.bytes);
  return {files, hash: hash.digest('hex')};
}
export async function writeSource(directory, source) {
  await mkdir(directory, {recursive: true, mode: 0o700});
  for (const file of source.files) {
    const target = path.join(directory, file.path);
    await mkdir(path.dirname(target), {recursive: true}); await writeFile(target, file.bytes);
  }
}
export async function copySource(from, to) {const source = await readSource(from); await writeSource(to, source); return source.hash;}
