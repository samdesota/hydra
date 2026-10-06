import {fileURLToPath} from 'node:url';
import path from 'node:path';
export const packageRoot = fileURLToPath(new URL('../', import.meta.url));
export const repoRoot = path.resolve(packageRoot, '../..');
export const output = path.join(repoRoot, '.local/factory/web');
export const dataDirectory = process.env.FACTORY_DATA_DIR || path.join(repoRoot, '.local/factory/db');
