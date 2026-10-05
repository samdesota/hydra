import {build} from 'esbuild';
import {spawnSync} from 'node:child_process';
await build({entryPoints: ['tests/workspaces.test.ts'], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: '.logs/workspaces.test.mjs'});
const result = spawnSync(process.execPath, ['--test', '.logs/workspaces.test.mjs'], {stdio: 'inherit'});
process.exitCode = result.status ?? 1;
