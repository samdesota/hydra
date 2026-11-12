import {build} from 'esbuild';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {root, repoRoot} from './paths.mjs';

const outfile = path.join(repoRoot, '.logs/workspaces.test.mjs');
await build({absWorkingDir: root, entryPoints: ['tests/workspaces.test.ts'], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile});
const result = spawnSync(process.execPath, ['--test', outfile, path.join(root, 'tests/browser-api.test.mjs')], {stdio: 'inherit'});
process.exitCode = result.status ?? 1;
