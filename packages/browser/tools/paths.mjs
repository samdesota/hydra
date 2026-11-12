import {existsSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = path.resolve(root, '../..');

// Newest app in the shared output: Hydra.app, or Chromium.app from sources without
// the branding patch. Mirrors built_app() in common.py.
export function builtBinary(out = path.join(repoRoot, '.local/chromium/src/out/Hydra')) {
  const found = [['Hydra.app', 'Hydra'], ['Chromium.app', 'Chromium']]
    .map(([bundle, name]) => path.join(out, bundle, 'Contents/MacOS', name))
    .filter(binary => existsSync(binary))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return found[0] ?? path.join(out, 'Hydra.app/Contents/MacOS/Hydra');
}
